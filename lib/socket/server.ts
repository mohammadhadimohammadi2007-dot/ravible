import type { Server as HttpServer } from "node:http";
import { Server as SocketServer, type Socket } from "socket.io";
import { createAdapter } from "@socket.io/redis-adapter";
import { unsealData } from "iron-session";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db, tables } from "@/lib/db";
import { redis } from "@/lib/redis";
import { env } from "@/lib/env";
import { sessionOptions } from "@/lib/auth/session";
import { rateLimit, rateLimits } from "@/lib/auth/rate-limit";
import { cleanupStaleRooms } from "@/lib/room-janitor";
import {
  authorizeRoomAction,
  authorizeRoomJoin,
  joinRoomAtomically,
} from "@/lib/rooms/access";
import type {
  ChatEvent,
  ClientToServer,
  InterServerEvents,
  PublicMember,
  PlaybackState,
  QueueAddPayload,
  QueueEntry,
  ServerToClient,
  SocketData,
  TrackMeta,
} from "./events";

type IO = SocketServer<ClientToServer, ServerToClient, InterServerEvents, SocketData>;
type Sock = Socket<ClientToServer, ServerToClient, InterServerEvents, SocketData>;

let ioSingleton: IO | null = null;

/**
 * How often we re-check every connected socket's session against the DB.
 * A session revoked by logout or a password reset must not keep its realtime
 * privileges until the client happens to disconnect.
 */
const SESSION_SWEEP_MS = 60_000;

export function ioInstance(): IO {
  if (!ioSingleton) throw new Error("Socket.IO not initialised — call attachSocketServer first");
  return ioSingleton;
}

/**
 * Attach Socket.IO to the same HTTP server that Next serves from. Wires up
 * Redis pub/sub adapter so horizontal scaling works when REDIS_URL is set.
 *
 * Authorization model — every handler below obeys the same two rules:
 *
 *   1. The room is resolved server-side from the id/slug the client sent, and
 *      only the resolved `room.id` is used for writes. A client-supplied id is
 *      never trusted to name the room a row belongs to.
 *   2. `authorizeRoomAction` must pass before anything mutates. Being
 *      authenticated and knowing a room id is not authorization; an active
 *      membership row is. Host-only actions check ownership on top.
 */
export async function attachSocketServer(httpServer: HttpServer): Promise<IO> {
  const io: IO = new SocketServer(httpServer, {
    path: "/api/socket",
    serveClient: false,
    cors: { origin: env.APP_URL, credentials: true },
    transports: ["websocket", "polling"],
    // Cap inbound frames. Queue payloads are a few hundred bytes; anything
    // larger is either a bug or someone trying to exhaust server memory.
    maxHttpBufferSize: 64 * 1024,
  });

  if (redis) {
    const pub = redis.duplicate();
    const sub = redis.duplicate();
    io.adapter(createAdapter(pub, sub));
    console.log("[socket] redis adapter attached");
  } else {
    console.warn("[socket] running WITHOUT redis adapter — single-instance only");
  }

  // Session-cookie auth handshake. Every reject reason gets a warn log so
  // the "socket connects then instantly closes" symptom actually leaves a
  // trace we can grep — the previous silent rejections looked identical
  // to a healthy connect from a `logs` tail.
  io.use(async (socket, next) => {
    const rid = socket.id.slice(0, 6);
    const rawCookie = socket.handshake.headers.cookie ?? "";
    const cookieNames = rawCookie ? rawCookie.split(";").map((c) => c.split("=")[0]?.trim()).join(",") : "(none)";

    // Handshake rate-limit — before any DB query. Every accepted OR rejected
    // connection attempt from the same address counts against a sliding
    // window; over the cap and we short-circuit with a synthetic error so
    // an attacker connect-spamming can't burn Postgres round-trips for us.
    // Keyed on the transport address (IP) because a repeat abuser hasn't
    // authenticated yet — there's no userId to key on.
    const remoteAddr =
      (socket.handshake.headers["x-real-ip"] as string | undefined) ||
      (socket.handshake.headers["x-forwarded-for"] as string | undefined)?.split(",")[0]?.trim() ||
      socket.handshake.address ||
      "0.0.0.0";
    const rl = await rateLimit(`socket:handshake:${remoteAddr}`, 30, 60_000);
    if (!rl.ok) {
      console.warn(`[socket] reject ${rid} — handshake rate limit from ${remoteAddr}`);
      return next(new Error("rate_limited"));
    }

    try {
      const parsed = parseCookie(rawCookie, sessionOptions.cookieName);
      if (!parsed) {
        console.warn(`[socket] reject ${rid} — no_session cookie (looked for '${sessionOptions.cookieName}', got: ${cookieNames})`);
        return next(new Error("no_session"));
      }
      const data = await unsealData<{ userId?: string; sessionId?: string }>(parsed, {
        password: sessionOptions.password as string,
      });
      if (!data.userId || !data.sessionId) {
        console.warn(`[socket] reject ${rid} — sealed cookie missing userId/sessionId`);
        return next(new Error("no_session"));
      }
      const row = await db.query.sessions.findFirst({
        where: eq(tables.sessions.id, data.sessionId),
      });
      if (!row) {
        console.warn(`[socket] reject ${rid} — session ${data.sessionId.slice(0, 8)} not in DB`);
        return next(new Error("expired"));
      }
      if (row.revokedAt || row.expiresAt < new Date()) {
        console.warn(`[socket] reject ${rid} — session revoked/expired`);
        return next(new Error("expired"));
      }
      if (row.userId !== data.userId) {
        console.warn(`[socket] reject ${rid} — session_mismatch (cookie ${data.userId.slice(0, 8)} vs row ${row.userId.slice(0, 8)})`);
        return next(new Error("session_mismatch"));
      }
      const user = await db.query.users.findFirst({
        where: eq(tables.users.id, data.userId),
        columns: { id: true, handle: true, name: true },
      });
      if (!user) {
        console.warn(`[socket] reject ${rid} — user ${data.userId.slice(0, 8)} not found`);
        return next(new Error("no_user"));
      }
      socket.data.userId = user.id;
      socket.data.handle = user.handle;
      socket.data.name = user.name;
      socket.data.sessionId = row.id;
      return next();
    } catch (err) {
      console.warn(`[socket] reject ${rid} — handshake threw:`, (err as Error).message);
      return next(new Error("handshake_failed"));
    }
  });

  io.on("connection", (socket) => {
    console.log(`[socket] ${socket.data.handle} connected (${socket.id})`);

    // Every socket auto-joins a personal room so DMs and notifications
    // land on every device the user is signed into. Presence is tracked
    // in a small Map — first socket "on" fires an online event, last
    // "off" fires offline. Redis would be the right home in a multi-node
    // deploy but the in-memory version is fine for a single-process VPS.
    const personalRoom = `user:${socket.data.userId}`;
    socket.join(personalRoom);
    trackPresence(io, socket.data.userId, socket.data.handle, +1);
    sendUnreadCounts(io, socket.data.userId).catch(() => {});

    socket.on("dm:send", async (toHandle, body, ack) => {
      if (typeof ack !== "function") return;
      const text = String(body ?? "").trim().slice(0, 2000);
      const handle = String(toHandle ?? "").replace(/^@/, "").toLowerCase().trim();
      if (!text || !handle) return ack(false, undefined, "empty");
      const rl = await rateLimit(
        `dm:${socket.data.userId}`,
        rateLimits.chat.max,
        rateLimits.chat.windowMs,
      );
      if (!rl.ok) return ack(false, undefined, "rate_limited");

      try {
        const [target] = await db
          .select({ id: tables.users.id })
          .from(tables.users)
          .where(eq(tables.users.handle, handle))
          .limit(1);
        if (!target) return ack(false, undefined, "not_found");
        if (target.id === socket.data.userId) return ack(false, undefined, "self");

        // If the RECIPIENT has blocked the sender, drop silently — the
        // sender's UI shows the local optimistic bubble but nothing hits
        // the recipient's inbox.
        const [blocked] = await db
          .select({ b: tables.userBlocks.blockerId })
          .from(tables.userBlocks)
          .where(
            and(
              eq(tables.userBlocks.blockerId, target.id),
              eq(tables.userBlocks.blockedId, socket.data.userId),
            ),
          )
          .limit(1);
        if (blocked) return ack(false, undefined, "blocked");

        const [row] = await db
          .insert(tables.dmMessages)
          .values({
            fromUserId: socket.data.userId,
            toUserId: target.id,
            body: text,
          })
          .returning();

        const msg = {
          id: row.id,
          fromUserId: row.fromUserId,
          fromHandle: socket.data.handle,
          fromName: socket.data.name,
          toUserId: row.toUserId,
          body: row.body,
          createdAt: row.createdAt.getTime(),
          readAt: null,
        };

        // Deliver to both parties (self-echo lets other tabs of the sender
        // stay in sync). Also drop a notification row for the recipient.
        io.to(`user:${target.id}`).emit("dm:message", msg);
        io.to(personalRoom).emit("dm:message", msg);
        await db.insert(tables.notifications).values({
          userId: target.id,
          kind: "dm",
          actorId: socket.data.userId,
          entityId: row.id,
        });
        sendUnreadCounts(io, target.id).catch(() => {});
        ack(true, msg);
      } catch (e) {
        console.warn("[socket] dm:send failed", (e as Error).message);
        ack(false, undefined, "db_error");
      }
    });

    socket.on("dm:delete", async (messageId, ack) => {
      if (typeof ack !== "function") return;
      const id = String(messageId ?? "").trim();
      if (!id) return ack(false, "empty");
      try {
        const [row] = await db
          .select({
            id: tables.dmMessages.id,
            fromUserId: tables.dmMessages.fromUserId,
            toUserId: tables.dmMessages.toUserId,
          })
          .from(tables.dmMessages)
          .where(eq(tables.dmMessages.id, id))
          .limit(1);
        if (!row) return ack(false, "not_found");
        // Only the sender can delete their own DMs. A recipient hitting
        // this endpoint gets a clean "forbidden" instead of a silent
        // partial success — no side channels.
        if (row.fromUserId !== socket.data.userId) return ack(false, "forbidden");
        await db.delete(tables.dmMessages).where(eq(tables.dmMessages.id, id));
        io.to(`user:${row.fromUserId}`).emit("dm:deleted", { id });
        io.to(`user:${row.toUserId}`).emit("dm:deleted", { id });
        // Recompute unread for the (former) recipient — if the deleted
        // row was still unread it no longer counts.
        sendUnreadCounts(io, row.toUserId).catch(() => {});
        ack(true);
      } catch (e) {
        console.warn("[socket] dm:delete failed", (e as Error).message);
        ack(false, "db_error");
      }
    });

    socket.on("dm:edit", async (messageId, newBody, ack) => {
      if (typeof ack !== "function") return;
      const id = String(messageId ?? "").trim();
      const body = String(newBody ?? "").trim().slice(0, 2000);
      if (!id) return ack(false, "empty");
      if (!body) return ack(false, "empty_body");
      const rl = await rateLimit(
        `dm-edit:${socket.data.userId}`,
        rateLimits.chat.max,
        rateLimits.chat.windowMs,
      );
      if (!rl.ok) return ack(false, "rate_limited");
      try {
        const [row] = await db
          .select({
            id: tables.dmMessages.id,
            fromUserId: tables.dmMessages.fromUserId,
            toUserId: tables.dmMessages.toUserId,
          })
          .from(tables.dmMessages)
          .where(eq(tables.dmMessages.id, id))
          .limit(1);
        if (!row) return ack(false, "not_found");
        // Only the sender can rewrite their own message. Editing
        // someone else's words in place would be a wild gap.
        if (row.fromUserId !== socket.data.userId) return ack(false, "forbidden");
        const editedAt = new Date();
        await db
          .update(tables.dmMessages)
          .set({ body, editedAt })
          .where(eq(tables.dmMessages.id, id));
        const payload = { id, body, editedAt: editedAt.getTime() };
        io.to(`user:${row.fromUserId}`).emit("dm:edited", payload);
        io.to(`user:${row.toUserId}`).emit("dm:edited", payload);
        ack(true);
      } catch (e) {
        console.warn("[socket] dm:edit failed", (e as Error).message);
        ack(false, "db_error");
      }
    });

    socket.on("dm:pin", async (messageId, pinned, ack) => {
      if (typeof ack !== "function") return;
      const id = String(messageId ?? "").trim();
      if (!id) return ack(false, "empty");
      try {
        const [row] = await db
          .select({
            id: tables.dmMessages.id,
            fromUserId: tables.dmMessages.fromUserId,
            toUserId: tables.dmMessages.toUserId,
          })
          .from(tables.dmMessages)
          .where(eq(tables.dmMessages.id, id))
          .limit(1);
        if (!row) return ack(false, "not_found");
        // Pin is a bookmark on the thread, so both parties can toggle it —
        // but a stranger who happens to know the id must not be able to
        // pin a message they were not party to.
        if (
          row.fromUserId !== socket.data.userId &&
          row.toUserId !== socket.data.userId
        ) {
          return ack(false, "forbidden");
        }
        const pinnedAt = pinned ? new Date() : null;
        await db
          .update(tables.dmMessages)
          .set({ pinnedAt })
          .where(eq(tables.dmMessages.id, id));
        const payload = {
          id,
          pinnedAt: pinnedAt ? pinnedAt.getTime() : null,
        };
        io.to(`user:${row.fromUserId}`).emit("dm:pinned", payload);
        io.to(`user:${row.toUserId}`).emit("dm:pinned", payload);
        ack(true);
      } catch (e) {
        console.warn("[socket] dm:pin failed", (e as Error).message);
        ack(false, "db_error");
      }
    });

    socket.on("dm:read", async (fromHandle) => {
      const handle = String(fromHandle ?? "").replace(/^@/, "").toLowerCase().trim();
      if (!handle) return;
      // A user lookup, an UPDATE across a conversation and an unread recount
      // on every call — marking a thread read is idempotent, so a client
      // firing it in a loop is pure cost.
      const rlRead = await rateLimit(
        `dmread:${socket.data.userId}`,
        rateLimits.playbackControl.max,
        rateLimits.playbackControl.windowMs,
      );
      if (!rlRead.ok) return;
      try {
        const [target] = await db
          .select({ id: tables.users.id })
          .from(tables.users)
          .where(eq(tables.users.handle, handle))
          .limit(1);
        if (!target) return;
        await db
          .update(tables.dmMessages)
          .set({ readAt: new Date() })
          .where(
            and(
              eq(tables.dmMessages.fromUserId, target.id),
              eq(tables.dmMessages.toUserId, socket.data.userId),
              sql`${tables.dmMessages.readAt} IS NULL`,
            ),
          );
        sendUnreadCounts(io, socket.data.userId).catch(() => {});
      } catch (e) {
        console.warn("[socket] dm:read failed", (e as Error).message);
      }
    });

    socket.on("room:join", async (roomId, inviteCode, ack) => {
      // Older clients may still send (roomId, ack). Tolerate both shapes so a
      // stale tab doesn't hard-fail, but treat the missing code as "no code".
      if (typeof inviteCode === "function") {
        ack = inviteCode as unknown as typeof ack;
        inviteCode = null;
      }
      if (typeof ack !== "function") return;
      try {
        const rl = await rateLimit(
          `room-join:${socket.data.userId}`,
          rateLimits.roomJoin.max,
          rateLimits.roomJoin.windowMs,
        );
        if (!rl.ok) return ack(false, "rate_limited");

        // Same gate as POST /api/rooms/[id]/join — private rooms need the
        // invite code unless the caller is already a member or the owner.
        const access = await authorizeRoomJoin(
          String(roomId ?? ""),
          socket.data.userId,
          typeof inviteCode === "string" ? inviteCode : null,
        );
        if (!access.ok) return ack(false, "room_not_found");
        const { room } = access;

        // Capacity is enforced here too, in the same transaction that writes
        // the membership row. Previously only REST checked maxMembers, so a
        // socket join walked straight past a full room.
        const result = await joinRoomAtomically(room.id, socket.data.userId, room.maxMembers);
        if (result === "room_full") return ack(false, "room_full");

        socket.join(room.id);
        ack(true);

        const snapshot = await buildRoomSnapshot(room.id);
        socket.emit("room:snapshot", snapshot);
        io.to(room.id).emit("room:presence", { roomId: room.id, members: snapshot.members });
        if (result === "joined") {
          io.to(room.id).emit("chat:message", systemMsg(room.id, `${socket.data.name} joined.`));
        }
      } catch (e) {
        console.warn("[socket] room:join failed", e);
        ack(false, "server_error");
      }
    });

    socket.on("room:leave", async (roomId) => {
      const access = await authorizeRoomAction(String(roomId ?? ""), socket.data.userId);
      if (access.ok) await leaveRoom(io, socket, access.room.id);
    });

    socket.on("chat:send", async (roomId, body, kind) => {
      const access = await authorizeRoomAction(String(roomId ?? ""), socket.data.userId);
      if (!access.ok) return socket.emit("error", { code: "forbidden" });
      const room = access.room;
      const rl = await rateLimit(`chat:${socket.data.userId}`, rateLimits.chat.max, rateLimits.chat.windowMs);
      if (!rl.ok) return socket.emit("error", { code: "rate_limited" });
      const text = String(body ?? "").trim().slice(0, 1000);
      if (!text) return;
      const [row] = await db
        .insert(tables.messages)
        .values({
          roomId: room.id,
          userId: socket.data.userId,
          kind: kind === "emoji" ? "emoji" : "text",
          body: text,
        })
        .returning();
      const evt: ChatEvent = {
        id: row.id,
        roomId: room.id,
        userId: socket.data.userId,
        handle: socket.data.handle,
        name: socket.data.name,
        kind: row.kind as "text" | "emoji",
        body: row.body,
        createdAt: row.createdAt.getTime(),
      };
      io.to(room.id).emit("chat:message", evt);
    });

    socket.on("voice:toggle", async (roomId, inVoice, micMuted) => {
      const access = await authorizeRoomAction(String(roomId ?? ""), socket.data.userId);
      if (!access.ok) return socket.emit("error", { code: "forbidden" });
      // A write, a full member read and a room-wide broadcast per call — a
      // mute button held down should not be able to drive that in a loop.
      const rlVoice = await rateLimit(
        `voice:${socket.data.userId}`,
        rateLimits.playbackControl.max,
        rateLimits.playbackControl.windowMs,
      );
      if (!rlVoice.ok) return socket.emit("error", { code: "rate_limited" });
      const room = access.room;
      await db
        .update(tables.roomMembers)
        .set({ inVoice: !!inVoice, micMuted: !!micMuted })
        .where(
          and(
            eq(tables.roomMembers.roomId, room.id),
            eq(tables.roomMembers.userId, socket.data.userId),
          ),
        );
      const members = await getMembers(room.id);
      io.to(room.id).emit("room:presence", { roomId: room.id, members });
    });

    socket.on("playback:seek", async (roomId, positionMs) => {
      const room = await requireHost(socket, roomId);
      if (!room) return;
      await db
        .update(tables.rooms)
        .set({
          playbackPositionMs: Math.floor(Math.max(0, Math.min(Number(positionMs) || 0, 24 * 60 * 60 * 1000))),
          playbackStartedAt: new Date(),
        })
        .where(eq(tables.rooms.id, room.id));
      const playback = await getPlayback(room.id);
      io.to(room.id).emit("playback:tick", { roomId: room.id, playback });
    });

    socket.on("playback:toggle", async (roomId, isPlaying) => {
      const room = await requireHost(socket, roomId);
      if (!room || typeof isPlaying !== "boolean" || room.isPlaying === isPlaying
          || !room.nowPlayingTrackId) return;
      const now = new Date();
      await db
        .update(tables.rooms)
        .set({ isPlaying, playbackPositionMs: roomPosition(room, now.getTime()), playbackStartedAt: now })
        .where(and(eq(tables.rooms.id, room.id), eq(tables.rooms.isPlaying, room.isPlaying),
          eq(tables.rooms.nowPlayingTrackId, room.nowPlayingTrackId),
          sql`date_trunc('milliseconds', ${tables.rooms.playbackStartedAt})
            IS NOT DISTINCT FROM ${room.playbackStartedAt?.toISOString() ?? null}::timestamptz`));
      const playback = await getPlayback(room.id);
      io.to(room.id).emit("playback:tick", { roomId: room.id, playback });
    });

    socket.on("playback:next", async (roomId, expectedKey) => {
      const room = await requireHost(socket, roomId);
      if (!room || typeof expectedKey !== "string") return;
      await advanceAndBroadcast(io, room.id, expectedKey, false);
    });

    socket.on("playback:loop", async (roomId, loop) => {
      const room = await requireHost(socket, roomId);
      if (!room) return;
      if (typeof loop !== "boolean") return;
      await db.update(tables.rooms).set({ playbackLoop: loop }).where(eq(tables.rooms.id, room.id));
      io.to(room.id).emit("playback:tick", { roomId: room.id, playback: await getPlayback(room.id) });
    });

    socket.on("queue:add", async (roomId, payload: QueueAddPayload, suggest) => {
      const access = await authorizeRoomAction(String(roomId ?? ""), socket.data.userId);
      if (!access.ok) return socket.emit("error", { code: "forbidden" });
      const room = access.room;

      const rl = await rateLimit(
        `queue-add:${socket.data.userId}`,
        rateLimits.queueAdd.max,
        rateLimits.queueAdd.windowMs,
      );
      if (!rl.ok) return socket.emit("error", { code: "rate_limited" });

      const track = sanitizeQueuePayload(payload);
      if (!track) return socket.emit("error", { code: "invalid_track" });

      const approved = !suggest || access.role === "host";

      // Upsert track metadata so it's available to any client that later
      // renders the queue or now-playing state.
      await db
        .insert(tables.tracks)
        .values({
          id: track.id,
          title: track.title,
          artist: track.artist,
          album: track.album,
          durationMs: track.durationSec * 1000,
          artworkUrl: track.artworkUrl,
          source: track.previewUrl ? "itunes" : "search",
          sourceUri: track.previewUrl,
        })
        .onConflictDoUpdate({
          target: tables.tracks.id,
          set: {
            title: track.title,
            artist: track.artist,
            album: track.album,
            durationMs: track.durationSec * 1000,
            artworkUrl: track.artworkUrl,
            sourceUri: track.previewUrl,
          },
        });

      // Append + (maybe) promote to now-playing, all under the room row lock.
      // The old code did SELECT MAX(position) → INSERT and a separate
      // read-then-promote, so two simultaneous adds could claim the same
      // position or both promote themselves to now-playing.
      const outcome = await db.transaction(async (tx) => {
        await tx.execute(sql`SELECT id FROM ${tables.rooms} WHERE id = ${room.id} FOR UPDATE`);

        const [{ n }] = await tx
          .select({ n: sql<number>`COUNT(*)::int` })
          .from(tables.roomQueue)
          .where(eq(tables.roomQueue.roomId, room.id));
        if (n >= MAX_QUEUE_LENGTH) return "queue_full" as const;

        const last = await tx
          .select({ position: tables.roomQueue.position })
          .from(tables.roomQueue)
          .where(eq(tables.roomQueue.roomId, room.id))
          .orderBy(desc(tables.roomQueue.position))
          .limit(1);

        await tx.insert(tables.roomQueue).values({
          roomId: room.id,
          trackId: track.id,
          addedByUserId: socket.data.userId,
          approved,
          position: (last[0]?.position ?? -1) + 1,
        });

        // If nothing is currently playing and this add was approved, promote
        // the head of the queue so hosts don't have to click "next" for the
        // first track.
        const roomRow = await tx.query.rooms.findFirst({
          where: eq(tables.rooms.id, room.id),
          columns: { nowPlayingTrackId: true },
        });
        if (approved && !roomRow?.nowPlayingTrackId) {
          const [head] = await tx
            .select()
            .from(tables.roomQueue)
            .where(and(eq(tables.roomQueue.roomId, room.id), eq(tables.roomQueue.approved, true)))
            .orderBy(tables.roomQueue.position)
            .limit(1);
          if (head) {
            await tx.delete(tables.roomQueue).where(eq(tables.roomQueue.id, head.id));
            await tx
              .update(tables.rooms)
              .set({
                nowPlayingTrackId: head.trackId,
                playbackPositionMs: 0,
                playbackStartedAt: new Date(),
                isPlaying: true,
              })
              .where(eq(tables.rooms.id, room.id));
          }
        }
        return "ok" as const;
      });

      if (outcome === "queue_full") return socket.emit("error", { code: "queue_full" });

      io.to(room.id).emit("queue:updated", { roomId: room.id, queue: await getQueue(room.id) });
      io.to(room.id).emit("playback:tick", { roomId: room.id, playback: await getPlayback(room.id) });
    });

    socket.on("queue:approve", async (roomId, queueRowId) => {
      const room = await requireHost(socket, roomId);
      if (!room) return;
      // The roomId filter is the important half: without it, a host of room A
      // could approve (or, below, delete) a queue row belonging to room B just
      // by knowing its id.
      await db
        .update(tables.roomQueue)
        .set({ approved: true })
        .where(
          and(
            eq(tables.roomQueue.id, String(queueRowId ?? "")),
            eq(tables.roomQueue.roomId, room.id),
          ),
        );
      io.to(room.id).emit("queue:updated", { roomId: room.id, queue: await getQueue(room.id) });
    });

    socket.on("queue:remove", async (roomId, queueRowId) => {
      const access = await authorizeRoomAction(String(roomId ?? ""), socket.data.userId);
      if (!access.ok) return socket.emit("error", { code: "forbidden" });
      // Removal broadcasts the whole queue to the room, so it needs the same
      // ceiling the other room mutations have.
      const rlRemove = await rateLimit(
        `queueremove:${socket.data.userId}`,
        rateLimits.playbackControl.max,
        rateLimits.playbackControl.windowMs,
      );
      if (!rlRemove.ok) return socket.emit("error", { code: "rate_limited" });
      const room = access.room;

      // Scope the lookup to this room, then check the caller may remove it.
      const row = await db.query.roomQueue.findFirst({
        where: and(
          eq(tables.roomQueue.id, String(queueRowId ?? "")),
          eq(tables.roomQueue.roomId, room.id),
        ),
      });
      if (!row) return;
      const canRemove = row.addedByUserId === socket.data.userId || access.role === "host";
      if (!canRemove) return socket.emit("error", { code: "forbidden" });

      await db
        .delete(tables.roomQueue)
        .where(and(eq(tables.roomQueue.id, row.id), eq(tables.roomQueue.roomId, room.id)));
      io.to(room.id).emit("queue:updated", { roomId: room.id, queue: await getQueue(room.id) });
    });

    socket.on("disconnect", async () => {
      const rooms = [...socket.rooms].filter((r) => r !== socket.id && !r.startsWith("user:"));
      for (const roomId of rooms) {
        await leaveRoom(io, socket, roomId, /* silent */ true);
      }
      trackPresence(io, socket.data.userId, socket.data.handle, -1);
    });
  });

  // Periodic sweep for stale rooms (empty > 20 minutes). Runs every 5 min
  // so the deletion latency is at most 5 min after the 20-min idle window.
  const janitorInterval = setInterval(() => {
    cleanupStaleRooms(true).catch(() => {});
  }, 5 * 60 * 1000);
  janitorInterval.unref?.();

  let sweepingPlayback = false;
  const playbackInterval = setInterval(async () => {
    if (sweepingPlayback) return;
    sweepingPlayback = true;
    try {
      const due = await db.select({
        id: tables.rooms.id,
        nowPlayingTrackId: tables.rooms.nowPlayingTrackId,
        playbackStartedAt: tables.rooms.playbackStartedAt,
      }).from(tables.rooms)
        .innerJoin(tables.tracks, eq(tables.rooms.nowPlayingTrackId, tables.tracks.id))
        .where(sql`${tables.rooms.isPlaying} AND ${tables.tracks.durationMs} > 0
          AND ${tables.rooms.playbackStartedAt} <= now() -
          (${tables.tracks.durationMs} - ${tables.rooms.playbackPositionMs}) * interval '1 millisecond'`)
        .limit(100);
      for (const room of due) {
        const key = roomPlaybackKey(room);
        if (key) await advanceAndBroadcast(io, room.id, key, true);
      }
    } catch (error) {
      console.warn("[socket] playback sweep failed:", (error as Error).message);
    } finally {
      sweepingPlayback = false;
    }
  }, 1000);
  playbackInterval.unref?.();

  // Session-revocation sweep. Handshake auth is a point-in-time check; without
  // this, a socket opened before a logout / password reset keeps full realtime
  // access for as long as it stays connected.
  const sessionInterval = setInterval(() => {
    disconnectRevokedSockets(io).catch((e) =>
      console.warn("[socket] session sweep failed:", (e as Error).message),
    );
  }, SESSION_SWEEP_MS);
  sessionInterval.unref?.();

  ioSingleton = io;
  return io;
}

/* ─── Helpers ─── */

/** Hard ceiling on queue length — an unbounded queue is a free DB filler. */
const MAX_QUEUE_LENGTH = 500;

/**
 * Per-user socket count. The first `+1` fires an "online" broadcast; the
 * matching final `-1` fires "offline". A user with two tabs open stays
 * online while one tab closes. Kept in-memory — a multi-process deploy
 * would migrate this to a Redis SET keyed by userId.
 */
const presenceCounts = new Map<string, number>();

export function isUserOnline(userId: string): boolean {
  return (presenceCounts.get(userId) ?? 0) > 0;
}

function trackPresence(io: IO, userId: string, handle: string, delta: 1 | -1) {
  const prev = presenceCounts.get(userId) ?? 0;
  const next = Math.max(0, prev + delta);
  if (next === 0) presenceCounts.delete(userId);
  else presenceCounts.set(userId, next);
  const online = next > 0;
  const wasOnline = prev > 0;
  if (online !== wasOnline) {
    io.emit("presence:update", { userId, handle, online });
  }
}

/**
 * Compute unread DM + notification counts for `userId` and push them to
 * every socket that user has open. Called on connect, after new DMs, and
 * after a `dm:read`.
 */
async function sendUnreadCounts(io: IO, userId: string) {
  try {
    const [dmRows, notifRows] = await Promise.all([
      db
        .select({ n: sql<number>`count(*)::int` })
        .from(tables.dmMessages)
        .where(
          and(
            eq(tables.dmMessages.toUserId, userId),
            sql`${tables.dmMessages.readAt} IS NULL`,
          ),
        ),
      db
        .select({ n: sql<number>`count(*)::int` })
        .from(tables.notifications)
        .where(
          and(
            eq(tables.notifications.userId, userId),
            sql`${tables.notifications.readAt} IS NULL`,
          ),
        ),
    ]);
    const dm = dmRows[0]?.n ?? 0;
    const notifications = notifRows[0]?.n ?? 0;
    io.to(`user:${userId}`).emit("notify:unread", { dm, notifications });
  } catch (e) {
    console.warn("[socket] unread counts failed", (e as Error).message);
  }
}

/**
 * Resolve + authorize in one step for host-only actions. Returns the room row
 * on success, null (silently) otherwise.
 */
/**
 * Host-only gate for the transport controls, with the rate limit attached.
 *
 * Every playback handler already funnelled through here, so this is the one
 * place that has to hold the ceiling — seek / toggle / next / loop / approve
 * previously had none at all. Being the host authorises the action; it does
 * not entitle anyone to an unbounded number of them.
 */
async function requireHost(socket: Sock, roomId: unknown) {
  const access = await authorizeRoomAction(String(roomId ?? ""), socket.data.userId);
  if (!access.ok || access.role !== "host") {
    socket.emit("error", { code: "forbidden" });
    return null;
  }
  const rl = await rateLimit(
    `playback:${socket.data.userId}`,
    rateLimits.playbackControl.max,
    rateLimits.playbackControl.windowMs,
  );
  if (!rl.ok) {
    socket.emit("error", { code: "rate_limited" });
    return null;
  }
  return access.room;
}

/**
 * Clamp and validate a client-supplied queue payload. Everything that reaches
 * the DB from a socket goes through here — the wire types are a compile-time
 * contract, not a runtime guarantee.
 */
function sanitizeQueuePayload(p: QueueAddPayload | undefined | null) {
  if (!p || typeof p !== "object") return null;
  const id = typeof p.id === "string" ? p.id.slice(0, 200) : "";
  const title = typeof p.title === "string" ? p.title.slice(0, 200) : "";
  const artist = typeof p.artist === "string" ? p.artist.slice(0, 160) : "";
  if (!id || !title || !artist) return null;
  const durationSec = Number.isFinite(p.durationSec)
    ? Math.max(0, Math.min(Math.floor(p.durationSec), 24 * 60 * 60))
    : 0;
  const httpsOnly = (v: unknown) =>
    typeof v === "string" && /^https:\/\//.test(v) && v.length <= 1024 ? v : undefined;
  return {
    id,
    title,
    artist,
    album: typeof p.album === "string" ? p.album.slice(0, 160) : "",
    durationSec,
    // Both of these end up in `img src` / `audio src` on every client in the
    // room, so reject anything that isn't a plain https URL — no `javascript:`,
    // no `data:`.
    artworkUrl: httpsOnly(p.artworkUrl),
    previewUrl: httpsOnly(p.previewUrl),
  };
}

/**
 * Pop the next approved track and make it now-playing, atomically. Two hosts'
 * clients firing end-of-track at the same moment must not consume two entries.
 */
type RoomClock = Pick<typeof tables.rooms.$inferSelect, "nowPlayingTrackId" | "playbackStartedAt">;

function roomPlaybackKey(room: RoomClock): string | null {
  return room.nowPlayingTrackId ? `${room.nowPlayingTrackId}:${room.playbackStartedAt?.getTime() ?? 0}` : null;
}

function roomPosition(room: RoomClock & { playbackPositionMs: number; isPlaying: boolean }, now: number) {
  const elapsed = room.isPlaying && room.playbackStartedAt ? now - room.playbackStartedAt.getTime() : 0;
  return room.playbackPositionMs + Math.max(0, elapsed);
}

async function advanceAndBroadcast(io: IO, roomId: string, expectedKey: string, onlyIfEnded: boolean) {
  const advanced = await advanceQueue(roomId, expectedKey, onlyIfEnded);
  if (!advanced) return;
  io.to(roomId).emit("playback:tick", { roomId, playback: await getPlayback(roomId) });
  if (advanced === "queue") {
    io.to(roomId).emit("queue:updated", { roomId, queue: await getQueue(roomId) });
  }
}

async function advanceQueue(roomId: string, expectedKey: string, onlyIfEnded: boolean) {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT id FROM ${tables.rooms} WHERE id = ${roomId} FOR UPDATE`);
    const room = await tx.query.rooms.findFirst({
      where: eq(tables.rooms.id, roomId),
      with: { nowPlaying: true },
    });
    if (!room || roomPlaybackKey(room) !== expectedKey) return null;
    const now = Date.now();
    if (onlyIfEnded && (!room.isPlaying || !room.nowPlaying?.durationMs
        || roomPosition(room, now) < room.nowPlaying.durationMs)) return null;
    const started = new Date(Math.max(now, (room.playbackStartedAt?.getTime() ?? 0) + 1));
    if (room.playbackLoop) {
      await tx.update(tables.rooms)
        .set({ playbackPositionMs: 0, playbackStartedAt: started, isPlaying: true })
        .where(eq(tables.rooms.id, roomId));
      return "loop";
    }
    const [next] = await tx
      .select()
      .from(tables.roomQueue)
      .where(and(eq(tables.roomQueue.roomId, roomId), eq(tables.roomQueue.approved, true)))
      .orderBy(tables.roomQueue.position)
      .limit(1);

    if (!next) {
      await tx
        .update(tables.rooms)
        .set({ nowPlayingTrackId: null, isPlaying: false, playbackPositionMs: 0, playbackStartedAt: null })
        .where(eq(tables.rooms.id, roomId));
      return "queue";
    }

    await tx
      .delete(tables.roomQueue)
      .where(and(eq(tables.roomQueue.id, next.id), eq(tables.roomQueue.roomId, roomId)));
    await tx
      .update(tables.rooms)
      .set({
        nowPlayingTrackId: next.trackId,
        playbackPositionMs: 0,
        playbackStartedAt: started,
        isPlaying: true,
      })
      .where(eq(tables.rooms.id, roomId));
    return "queue";
  });
}

/**
 * Drop every connected socket whose DB session has since been revoked or
 * expired. One query per sweep regardless of how many sockets are open.
 */
async function disconnectRevokedSockets(io: IO) {
  const sockets = await io.fetchSockets();
  if (sockets.length === 0) return;

  const ids = [...new Set(sockets.map((s) => s.data.sessionId).filter(Boolean))] as string[];
  if (ids.length === 0) return;

  const live = await db
    .select({ id: tables.sessions.id })
    .from(tables.sessions)
    .where(
      and(
        inArray(tables.sessions.id, ids),
        sql`${tables.sessions.revokedAt} IS NULL`,
        sql`${tables.sessions.expiresAt} > NOW()`,
      ),
    );
  const liveSet = new Set(live.map((r) => r.id));

  for (const s of sockets) {
    if (!s.data.sessionId || !liveSet.has(s.data.sessionId)) {
      s.emit("error", { code: "session_revoked" });
      s.disconnect(true);
    }
  }
}

function systemMsg(roomId: string, body: string): ChatEvent {
  return {
    id: `sys-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    roomId,
    userId: null,
    kind: "system",
    body,
    createdAt: Date.now(),
  };
}

async function leaveRoom(io: IO, socket: Sock, roomId: string, silent = false) {
  await db
    .update(tables.roomMembers)
    .set({ leftAt: new Date(), inVoice: false })
    .where(
      and(eq(tables.roomMembers.roomId, roomId), eq(tables.roomMembers.userId, socket.data.userId)),
    );
  socket.leave(roomId);
  const members = await getMembers(roomId);
  io.to(roomId).emit("room:presence", { roomId, members });
  if (!silent) {
    io.to(roomId).emit("chat:message", systemMsg(roomId, `${socket.data.name} left.`));
  }
}

async function buildRoomSnapshot(roomId: string) {
  const [members, queue, playback, recentChat] = await Promise.all([
    getMembers(roomId),
    getQueue(roomId),
    getPlayback(roomId),
    getRecentChat(roomId, 40),
  ]);
  return { roomId, members, queue, playback, recentChat };
}

async function getMembers(roomId: string): Promise<PublicMember[]> {
  const rows = await db.query.roomMembers.findMany({
    where: and(eq(tables.roomMembers.roomId, roomId)),
    with: { user: { columns: { id: true, handle: true, name: true } } },
  });
  return rows
    .filter((r) => !r.leftAt)
    .map((r) => ({
      userId: r.user.id,
      handle: r.user.handle,
      name: r.user.name,
      role: r.role,
      micMuted: r.micMuted,
      inVoice: r.inVoice,
      isSpeaking: false,
    }));
}

async function getQueue(roomId: string): Promise<QueueEntry[]> {
  const rows = await db.query.roomQueue.findMany({
    where: eq(tables.roomQueue.roomId, roomId),
    orderBy: (q, { asc }) => [asc(q.position)],
    with: { track: true },
  });
  return rows.map((r) => ({
    id: r.id,
    trackId: r.trackId,
    approved: r.approved,
    addedByUserId: r.addedByUserId,
    position: r.position,
    track: trackMetaFromRow(r.track),
  }));
}

function trackMetaFromRow(t: typeof tables.tracks.$inferSelect): TrackMeta {
  return {
    id: t.id,
    title: t.title,
    artist: t.artist,
    album: t.album ?? "",
    durationSec: Math.round(t.durationMs / 1000),
    artworkUrl: t.artworkUrl ?? undefined,
    streamQuery: `${t.title} ${t.artist}`,
    previewUrl: t.source === "itunes" ? (t.sourceUri ?? undefined) : undefined,
  };
}

async function getPlayback(roomId: string): Promise<PlaybackState> {
  const room = await db.query.rooms.findFirst({
    where: eq(tables.rooms.id, roomId),
    with: { nowPlaying: true },
  });
  const now = Date.now();
  return {
    track: room?.nowPlaying ? trackMetaFromRow(room.nowPlaying) : null,
    positionMs: room ? roomPosition(room, now) : 0,
    serverTime: now,
    playbackKey: room ? roomPlaybackKey(room) : null,
    isPlaying: room?.isPlaying ?? false,
    loop: room?.playbackLoop ?? false,
  };
}

async function getRecentChat(roomId: string, limit: number): Promise<ChatEvent[]> {
  const rows = await db.query.messages.findMany({
    where: eq(tables.messages.roomId, roomId),
    orderBy: (m, { desc }) => [desc(m.createdAt)],
    limit,
    with: { user: { columns: { id: true, handle: true, name: true } } },
  });
  return rows.reverse().map((r) => ({
    id: r.id,
    roomId,
    userId: r.userId,
    handle: r.user?.handle,
    name: r.user?.name,
    kind: r.kind as ChatEvent["kind"],
    body: r.body,
    createdAt: r.createdAt.getTime(),
  }));
}

/* ─── Cookie helper (Edge doesn't expose one; roll our own) ─── */

function parseCookie(header: string, name: string): string | null {
  const parts = header.split(";");
  for (const p of parts) {
    const [k, ...rest] = p.trim().split("=");
    if (k === name) return decodeURIComponent(rest.join("="));
  }
  return null;
}
