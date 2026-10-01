import { and, eq, isNull } from "drizzle-orm";
import { db, tables } from "@/lib/db";

/**
 * Live member list for a room, in join order. Shared by the REST detail
 * route and the server-rendered room page so both return the exact same
 * shape (and the same column whitelist — no email, no password hash).
 */
export async function roomMemberList(roomId: string) {
  return db
    .select({
      userId: tables.roomMembers.userId,
      role: tables.roomMembers.role,
      joinedAt: tables.roomMembers.joinedAt,
      handle: tables.users.handle,
      name: tables.users.name,
    })
    .from(tables.roomMembers)
    .innerJoin(tables.users, eq(tables.users.id, tables.roomMembers.userId))
    .where(and(eq(tables.roomMembers.roomId, roomId), isNull(tables.roomMembers.leftAt)))
    .orderBy(tables.roomMembers.joinedAt);
}
