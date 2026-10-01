import { and, eq, isNull, sql } from "drizzle-orm";
import { timingSafeEqual } from "node:crypto";
import { db, tables } from "@/lib/db";

/**
 * Single source of truth for room authorization.
 *
 * Every entry point into a room — the REST detail route, the join route, the
 * server-rendered page, and every Socket.IO event — resolves the room through
 * this module. Before it existed, REST and the socket layer each carried their
 * own (different, and both incomplete) idea of who may see or touch a room,
 * which is what let a private room leak to anyone holding its id.
 *
 * Rules:
 *   - `public`             → anyone may view and join.
 *   - `private` / `friends`→ only the owner, an existing (non-left) member, or
 *                            a caller presenting the room's invite code.
 *
 * The invite code is unguessable (256 bits of cuid2) and lives only in the
 * link the host shares. Knowing the room's id or slug proves nothing.
 */

export type RoomRow = typeof tables.rooms.$inferSelect;

export type RoomAccess =
  | { ok: true; room: RoomRow; role: "host" | "member" | "guest" }
  | { ok: false; reason: "not_found" | "forbidden" };

/**
 * Resolve whatever the client passed — cuid `id` or human-friendly `slug` — to
 * a canonical row. Callers must always use the returned `room.id` for
 * subsequent writes so a slug can never be aimed at a different room.
 */
export async function resolveRoom(idOrSlug: string): Promise<RoomRow | null> {
  const key = (idOrSlug ?? "").trim();
  if (!key || key.length > 64) return null;
  const row = await db.query.rooms.findFirst({
    where: sql`${tables.rooms.id} = ${key} OR ${tables.rooms.slug} = ${key}`,
  });
  return row ?? null;
}

/** True when the user currently holds a non-left membership row. */
export async function isActiveMember(roomId: string, userId: string | null): Promise<boolean> {
  if (!userId) return false;
  const row = await db.query.roomMembers.findFirst({
    where: and(
      eq(tables.roomMembers.roomId, roomId),
      eq(tables.roomMembers.userId, userId),
      isNull(tables.roomMembers.leftAt),
    ),
    columns: { userId: true },
  });
  return !!row;
}

/** Owner check. Hosting is defined by `rooms.ownerId`, not by the member role. */
export async function isHost(roomId: string, userId: string | null): Promise<boolean> {
  if (!userId) return false;
  const room = await db.query.rooms.findFirst({
    where: eq(tables.rooms.id, roomId),
    columns: { ownerId: true },
  });
  return !!room && room.ownerId === userId;
}

/** Constant-time invite-code comparison — never leak the code through timing. */
export function inviteCodeMatches(expected: string, provided: string | null | undefined): boolean {
  if (!provided) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(provided);
  if (a.length !== b.length) return false;
  try {
    return timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

/**
 * Can this caller *see* the room (detail payload, member list, chat history)?
 *
 * Returns `not_found` rather than `forbidden` for non-public rooms the caller
 * has no claim on, so the endpoint doesn't confirm that a given slug exists.
 */
export async function authorizeRoomView(
  idOrSlug: string,
  userId: string | null,
  inviteCode?: string | null,
): Promise<RoomAccess> {
  const room = await resolveRoom(idOrSlug);
  if (!room) return { ok: false, reason: "not_found" };

  if (room.ownerId === userId) return { ok: true, room, role: "host" };
  if (await isActiveMember(room.id, userId)) return { ok: true, room, role: "member" };

  if (room.visibility === "public") return { ok: true, room, role: "guest" };
  if (inviteCodeMatches(room.inviteCode, inviteCode)) return { ok: true, room, role: "guest" };

  // Deliberately indistinguishable from a room that doesn't exist.
  return { ok: false, reason: "not_found" };
}

/**
 * Can this caller *join*? Same rule set as viewing, but anonymous callers are
 * rejected outright — membership requires an account.
 */
export async function authorizeRoomJoin(
  idOrSlug: string,
  userId: string,
  inviteCode?: string | null,
): Promise<RoomAccess> {
  return authorizeRoomView(idOrSlug, userId, inviteCode);
}

/**
 * Gate for every state-changing room action (chat, queue, voice, playback).
 *
 * Membership — not merely "authenticated and knows a room id" — is the bar.
 * This is what stops a signed-in user from posting into, or reordering the
 * queue of, a room they were never in.
 */
export async function authorizeRoomAction(
  idOrSlug: string,
  userId: string | null,
): Promise<RoomAccess> {
  const room = await resolveRoom(idOrSlug);
  if (!room) return { ok: false, reason: "not_found" };
  if (!userId) return { ok: false, reason: "forbidden" };
  if (room.ownerId === userId) return { ok: true, room, role: "host" };
  if (await isActiveMember(room.id, userId)) return { ok: true, room, role: "member" };
  return { ok: false, reason: "forbidden" };
}

/**
 * Count of live members. Used by capacity checks; callers that must be race-
 * free should use `joinRoomAtomically` instead of calling this then inserting.
 */
export async function activeMemberCount(roomId: string): Promise<number> {
  const [{ count }] = await db
    .select({ count: sql<number>`COUNT(*)::int` })
    .from(tables.roomMembers)
    .where(and(eq(tables.roomMembers.roomId, roomId), isNull(tables.roomMembers.leftAt)));
  return count;
}

export type JoinResult = "joined" | "already_member" | "room_full";

/**
 * Insert (or revive) a membership row with the capacity check inside the same
 * transaction, locking the room row first.
 *
 * The old COUNT-then-INSERT could be raced by N simultaneous joins, all of
 * which read the same pre-insert count and passed the check. Taking a row lock
 * on `rooms` serialises every join for that room, so the count a joiner reads
 * is the count no other joiner can change until it commits.
 */
export async function joinRoomAtomically(
  roomId: string,
  userId: string,
  maxMembers: number,
): Promise<JoinResult> {
  return db.transaction(async (tx) => {
    // Serialisation point: every concurrent join for this room queues here.
    await tx.execute(sql`SELECT id FROM ${tables.rooms} WHERE id = ${roomId} FOR UPDATE`);

    const existing = await tx.query.roomMembers.findFirst({
      where: and(eq(tables.roomMembers.roomId, roomId), eq(tables.roomMembers.userId, userId)),
    });
    if (existing && !existing.leftAt) return "already_member";

    const [{ count }] = await tx
      .select({ count: sql<number>`COUNT(*)::int` })
      .from(tables.roomMembers)
      .where(and(eq(tables.roomMembers.roomId, roomId), isNull(tables.roomMembers.leftAt)));
    if (count >= maxMembers) return "room_full";

    await tx
      .insert(tables.roomMembers)
      .values({ roomId, userId, role: "member" })
      .onConflictDoUpdate({
        target: [tables.roomMembers.roomId, tables.roomMembers.userId],
        set: { leftAt: null, joinedAt: new Date() },
      });
    return "joined";
  });
}

/**
 * Public shape of a room. Never spread the raw row into a response — it
 * carries `inviteCode`, which must only ever reach the host.
 */
export function publicRoom(room: RoomRow, viewerIsHost: boolean) {
  const {
    inviteCode,
    ...rest
  } = room;
  return viewerIsHost ? { ...rest, inviteCode } : rest;
}
