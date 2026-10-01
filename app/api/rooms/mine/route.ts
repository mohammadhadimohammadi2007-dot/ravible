import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { db, tables } from "@/lib/db";
import { currentUser } from "@/lib/auth/user";
import { err, json } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Rooms the current user has any relationship with — split into "hosted" (they
 * own it) and "joined" (they're a member but not owner). Used to render
 * /library/rooms without any mock data.
 */

export async function GET() {
  const user = await currentUser();
  if (!user) return err(401, "unauthenticated");

  const memberCount = sql<number>`(
    SELECT COUNT(*)::int FROM ${tables.roomMembers}
    WHERE ${tables.roomMembers.roomId} = ${tables.rooms.id}
      AND ${tables.roomMembers.leftAt} IS NULL
  )`;

  const hosted = await db
    .select({
      id: tables.rooms.id,
      slug: tables.rooms.slug,
      name: tables.rooms.name,
      description: tables.rooms.description,
      genre: tables.rooms.genre,
      coverSeed: tables.rooms.coverSeed,
      visibility: tables.rooms.visibility,
      updatedAt: tables.rooms.updatedAt,
      // Safe here and only here: the WHERE clause restricts this select to
      // rooms the caller owns. It is never selected for `joined`.
      inviteCode: tables.rooms.inviteCode,
      memberCount,
    })
    .from(tables.rooms)
    .where(eq(tables.rooms.ownerId, user.id))
    .orderBy(desc(tables.rooms.updatedAt));

  const joined = await db
    .select({
      id: tables.rooms.id,
      slug: tables.rooms.slug,
      name: tables.rooms.name,
      description: tables.rooms.description,
      genre: tables.rooms.genre,
      coverSeed: tables.rooms.coverSeed,
      visibility: tables.rooms.visibility,
      joinedAt: tables.roomMembers.joinedAt,
      memberCount,
    })
    .from(tables.roomMembers)
    .innerJoin(tables.rooms, eq(tables.rooms.id, tables.roomMembers.roomId))
    .where(
      and(
        eq(tables.roomMembers.userId, user.id),
        isNull(tables.roomMembers.leftAt),
        // Exclude rooms the user owns — those are in `hosted`.
        sql`${tables.rooms.ownerId} != ${user.id}`,
      ),
    )
    .orderBy(desc(tables.roomMembers.joinedAt));

  return json({ hosted, joined });
}
