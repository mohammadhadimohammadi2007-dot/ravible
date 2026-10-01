import { and, eq, isNull } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { db, tables } from "@/lib/db";
import { currentUser } from "@/lib/auth/user";
import { verifyCsrf } from "@/lib/auth/csrf";
import { err, json } from "@/lib/http";
import { audit } from "@/lib/audit";
import { authorizeRoomJoin, joinRoomAtomically, resolveRoom } from "@/lib/rooms/access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/rooms/[id]/join    → become a member of the room.
 * DELETE /api/rooms/[id]/join  → leave the room (host cannot leave — they
 *                                delete the room instead).
 *
 * A private room requires the invite code (`?invite=` or `{ invite }` in the
 * body); the room id alone is not an authorization token. Capacity is checked
 * inside the same transaction that inserts the membership row, so concurrent
 * joins cannot both pass a stale count.
 */

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!(await verifyCsrf(req.headers.get("x-csrf-token")))) return err(403, "bad_csrf");
  const user = await currentUser();
  if (!user) return err(401, "unauthenticated");

  const { id } = await params;
  const body = await req.json().catch(() => null);
  const invite = req.nextUrl.searchParams.get("invite") ?? (typeof body?.invite === "string" ? body.invite : null);

  const access = await authorizeRoomJoin(decodeURIComponent(id), user.id, invite);
  if (!access.ok) return err(404, "not_found");

  const result = await joinRoomAtomically(access.room.id, user.id, access.room.maxMembers);
  if (result === "room_full") return err(409, "room_full");
  if (result === "already_member") return json({ ok: true, alreadyMember: true });

  await audit("room.joined", { userId: user.id, metadata: { roomId: access.room.id } });
  return json({ ok: true });
}

export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!(await verifyCsrf(req.headers.get("x-csrf-token")))) return err(403, "bad_csrf");
  const user = await currentUser();
  if (!user) return err(401, "unauthenticated");

  const { id } = await params;
  const room = await resolveRoom(decodeURIComponent(id));
  if (!room) return err(404, "not_found");
  if (room.ownerId === user.id) return err(400, "host_cannot_leave");

  await db
    .update(tables.roomMembers)
    .set({ leftAt: new Date(), inVoice: false })
    .where(
      and(
        eq(tables.roomMembers.roomId, room.id),
        eq(tables.roomMembers.userId, user.id),
        isNull(tables.roomMembers.leftAt),
      ),
    );
  await audit("room.left", { userId: user.id, metadata: { roomId: room.id } });
  return json({ ok: true });
}
