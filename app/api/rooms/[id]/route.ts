import { eq } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { db, tables } from "@/lib/db";
import { currentUser } from "@/lib/auth/user";
import { verifyCsrf } from "@/lib/auth/csrf";
import { err, json } from "@/lib/http";
import { audit } from "@/lib/audit";
import { authorizeRoomView, publicRoom, resolveRoom } from "@/lib/rooms/access";
import { roomMemberList } from "@/lib/rooms/members";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Room detail. Accepts either the room's cuid `id` or its `slug`.
 *
 * Authorization is delegated to `authorizeRoomView`, the same helper the room
 * page and the socket layer use — a private room is only readable by its
 * owner, an existing member, or a caller presenting the invite code. Callers
 * without a claim get 404, not 403, so the endpoint never confirms that a
 * private room exists.
 */

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const decoded = decodeURIComponent(id);
  const user = await currentUser();
  const invite = req.nextUrl.searchParams.get("invite");

  const access = await authorizeRoomView(decoded, user?.id ?? null, invite);
  if (!access.ok) return err(404, "not_found");

  const { room, role } = access;
  const [owner, members] = await Promise.all([
    db.query.users.findFirst({
      where: eq(tables.users.id, room.ownerId),
      columns: { id: true, name: true, handle: true },
    }),
    roomMemberList(room.id),
  ]);
  const nowPlaying = room.nowPlayingTrackId
    ? await db.query.tracks.findFirst({ where: eq(tables.tracks.id, room.nowPlayingTrackId) })
    : null;

  return json({
    room: { ...publicRoom(room, role === "host"), owner, nowPlaying },
    members,
    memberCount: members.length,
  });
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!(await verifyCsrf(req.headers.get("x-csrf-token")))) return err(403, "bad_csrf");
  const user = await currentUser();
  if (!user) return err(401, "unauthenticated");

  const { id } = await params;
  const room = await resolveRoom(decodeURIComponent(id));
  if (!room) return err(404, "not_found");
  if (room.ownerId !== user.id) return err(403, "not_owner");

  await db.delete(tables.rooms).where(eq(tables.rooms.id, room.id));
  await audit("room.deleted", { userId: user.id, metadata: { roomId: room.id } });
  return json({ ok: true });
}
