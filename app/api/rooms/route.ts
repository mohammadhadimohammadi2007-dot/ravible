import type { NextRequest } from "next/server";
import { and, desc, eq, sql } from "drizzle-orm";
import { db, tables } from "@/lib/db";
import { currentUser } from "@/lib/auth/user";
import { verifyCsrf } from "@/lib/auth/csrf";
import { createRoomSchema } from "@/lib/validation";
import { err, json, clientIp } from "@/lib/http";
import { createId } from "@paralleldrive/cuid2";
import { audit } from "@/lib/audit";
import { cleanupStaleRooms } from "@/lib/room-janitor";
import { rateLimit } from "@/lib/auth/rate-limit";
import { slugify as unicodeSlugify } from "@/lib/utils";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET  /api/rooms  →  public rooms, newest first, enriched with owner handle
 *                     + live member count + now-playing track metadata.
 * POST /api/rooms  →  create a room and auto-join the creator as host.
 */

export async function GET(req: NextRequest) {
  const kindParam = new URL(req.url).searchParams.get("kind");
  // Legacy callers used to hit /api/rooms with no filter and expect only
  // rooms back (cafés didn't exist). Keep that contract: default to "room";
  // /cafes and the "all" case have to ask for it.
  const kindFilter =
    kindParam === "cafe" ? "cafe" : kindParam === "all" ? null : "room";

  // Fire-and-forget: sweep stale rooms before returning the list so the user
  // never sees a dead room that nobody's touched in 20+ minutes.
  await cleanupStaleRooms().catch(() => {});

  const rows = await db
    .select({
      id: tables.rooms.id,
      slug: tables.rooms.slug,
      name: tables.rooms.name,
      description: tables.rooms.description,
      genre: tables.rooms.genre,
      coverSeed: tables.rooms.coverSeed,
      visibility: tables.rooms.visibility,
      kind: tables.rooms.kind,
      location: tables.rooms.location,
      maxMembers: tables.rooms.maxMembers,
      isPlaying: tables.rooms.isPlaying,
      ownerId: tables.rooms.ownerId,
      ownerHandle: tables.users.handle,
      ownerName: tables.users.name,
      nowPlayingTitle: tables.tracks.title,
      nowPlayingArtist: tables.tracks.artist,
      nowPlayingArtwork: tables.tracks.artworkUrl,
      memberCount: sql<number>`(
        SELECT COUNT(*)::int FROM ${tables.roomMembers}
        WHERE ${tables.roomMembers.roomId} = ${tables.rooms.id}
          AND ${tables.roomMembers.leftAt} IS NULL
      )`,
      updatedAt: tables.rooms.updatedAt,
    })
    .from(tables.rooms)
    .innerJoin(tables.users, eq(tables.users.id, tables.rooms.ownerId))
    .leftJoin(tables.tracks, eq(tables.tracks.id, tables.rooms.nowPlayingTrackId))
    .where(
      kindFilter
        ? and(
            eq(tables.rooms.visibility, "public"),
            eq(tables.rooms.kind, kindFilter),
          )
        : eq(tables.rooms.visibility, "public"),
    )
    .orderBy(desc(tables.rooms.updatedAt))
    .limit(50);
  return json({ rooms: rows });
}

export async function POST(req: NextRequest) {
  if (!(await verifyCsrf(req.headers.get("x-csrf-token")))) return err(403, "bad_csrf");
  const user = await currentUser();
  if (!user) return err(401, "unauthenticated");

  // Rate-limit room creation per user AND per IP — the auth check gates the
  // per-user side; the IP side stops the same attacker from grinding through
  // many accounts.
  const ip = clientIp(req);
  const rlUser = await rateLimit(`room-create:u:${user.id}`, 5, 60 * 60 * 1000);
  if (!rlUser.ok) return err(429, "rate_limited");
  const rlIp = await rateLimit(`room-create:ip:${ip}`, 10, 60 * 60 * 1000);
  if (!rlIp.ok) return err(429, "rate_limited");

  const body = await req.json().catch(() => null);
  const parsed = createRoomSchema.safeParse(body);
  if (!parsed.success) return err(400, "invalid_input");

  // One active hosted room per user. Users can delete their room to free the
  // slot, or wait for the janitor to clean it up after 20 min of inactivity.
  //
  // The check and the insert share one transaction, with the user row locked
  // for the duration. Two simultaneous POSTs used to both read "no room yet"
  // and both insert; now the second one blocks until the first commits and
  // then sees the room it created.
  const slug = roomSlug(parsed.data.name) + "-" + createId().slice(0, 5);

  const outcome = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT id FROM ${tables.users} WHERE id = ${user.id} FOR UPDATE`);

    const existing = await tx
      .select({ id: tables.rooms.id, slug: tables.rooms.slug })
      .from(tables.rooms)
      .where(eq(tables.rooms.ownerId, user.id))
      .limit(1);
    if (existing.length > 0) return { kind: "limit" as const, existing: existing[0] };

    const [room] = await tx
      .insert(tables.rooms)
      .values({
        slug,
        name: parsed.data.name,
        description: parsed.data.description,
        genre: parsed.data.genre,
        visibility: parsed.data.visibility,
        maxMembers: parsed.data.maxMembers,
        coverSeed: parsed.data.coverSeed ?? parsed.data.name,
        kind: parsed.data.kind,
        location: parsed.data.kind === "cafe" ? parsed.data.location || null : null,
        ownerId: user.id,
      })
      .returning();

    await tx.insert(tables.roomMembers).values({
      roomId: room.id,
      userId: user.id,
      role: "host",
    });
    return { kind: "created" as const, room };
  });

  if (outcome.kind === "limit") {
    return json(
      {
        error: "room_limit",
        detail: "You already host a room. Delete it before creating a new one.",
        existing: outcome.existing,
      },
      { status: 409 },
    );
  }

  await audit("room.created", { userId: user.id, metadata: { roomId: outcome.room.id } });

  // The creator is the host, so they're the one party allowed to see the
  // invite code — it's how they share a private room.
  return json({ room: outcome.room }, { status: 201 });
}

/**
 * Room slug builder. Uses the shared unicode-aware slugify from lib/utils so
 * a room named "شب موسیقی" or "Café Noir" gets a real slug (percent-encoded
 * in the URL), not a naked "room" fallback. The trailing createId shard from
 * the caller keeps every slug unique regardless of what the source text was.
 */
function roomSlug(s: string) {
  const base = unicodeSlugify(s).slice(0, 40);
  return base || "room";
}
