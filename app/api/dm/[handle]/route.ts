import { NextRequest } from "next/server";
import { and, asc, eq, or } from "drizzle-orm";
import { db, tables } from "@/lib/db";
import { currentUser } from "@/lib/auth/user";
import { err, json } from "@/lib/http";

/**
 * GET /api/dm/:handle
 *
 * Full message history between the caller and the account at `:handle`,
 * oldest → newest. Realtime delivery of new messages happens through
 * Socket.IO (`dm:message`); this endpoint just rehydrates the window
 * whenever the chat panel first opens for a new pair.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ handle: string }> },
) {
  const me = await currentUser();
  if (!me) return err(401, "unauthorized");

  const { handle: raw } = await params;
  const handle = decodeURIComponent(raw).replace(/^@/, "").toLowerCase().trim();
  if (!handle) return err(400, "bad_handle");

  const [target] = await db
    .select({
      id: tables.users.id,
      handle: tables.users.handle,
      name: tables.users.name,
      avatarData: tables.users.avatarData,
    })
    .from(tables.users)
    .where(eq(tables.users.handle, handle))
    .limit(1);
  if (!target) return err(404, "not_found");
  if (target.id === me.id) return err(400, "self");

  // Symmetric filter — both directions of the thread. `readAt` comes back
  // so the recipient's client can render "seen" state without a second
  // query. A separate call marks the whole thread read on open.
  const rows = await db
    .select({
      id: tables.dmMessages.id,
      fromUserId: tables.dmMessages.fromUserId,
      toUserId: tables.dmMessages.toUserId,
      body: tables.dmMessages.body,
      createdAt: tables.dmMessages.createdAt,
      readAt: tables.dmMessages.readAt,
      editedAt: tables.dmMessages.editedAt,
      pinnedAt: tables.dmMessages.pinnedAt,
    })
    .from(tables.dmMessages)
    .where(
      or(
        and(
          eq(tables.dmMessages.fromUserId, me.id),
          eq(tables.dmMessages.toUserId, target.id),
        ),
        and(
          eq(tables.dmMessages.fromUserId, target.id),
          eq(tables.dmMessages.toUserId, me.id),
        ),
      ),
    )
    .orderBy(asc(tables.dmMessages.createdAt))
    .limit(200);

  return json({
    peer: target,
    messages: rows.map((r) => ({
      id: r.id,
      fromUserId: r.fromUserId,
      toUserId: r.toUserId,
      body: r.body,
      createdAt: r.createdAt.getTime(),
      readAt: r.readAt ? r.readAt.getTime() : null,
      editedAt: r.editedAt ? r.editedAt.getTime() : null,
      pinnedAt: r.pinnedAt ? r.pinnedAt.getTime() : null,
    })),
  });
}
