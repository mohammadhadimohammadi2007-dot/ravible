import { NextRequest } from "next/server";
import { and, desc, eq, sql } from "drizzle-orm";
import { db, tables } from "@/lib/db";
import { currentUser } from "@/lib/auth/user";
import { verifyCsrf } from "@/lib/auth/csrf";
import { err, json } from "@/lib/http";

/**
 *   GET  /api/notifications        — recent items + { unreadCount }
 *   POST /api/notifications/read   — mark all as read
 *
 * Anonymous → 401.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const me = await currentUser();
  if (!me) return err(401, "unauthorized");

  // Both reads are best-effort — a missing `notifications` table in a
  // partly-migrated deploy shouldn't take the sidebar badge fetch down
  // with it. Empty payload is the correct fallback.
  try {
    const unreadRows = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(tables.notifications)
      .where(
        and(
          eq(tables.notifications.userId, me.id),
          sql`${tables.notifications.readAt} IS NULL`,
        ),
      );
    const unreadCount = unreadRows[0]?.n ?? 0;

    // Newest 30, joined against users so the client can render "X followed
    // you" without a second lookup.
    const rows = await db
      .select({
        id: tables.notifications.id,
        kind: tables.notifications.kind,
        entityId: tables.notifications.entityId,
        createdAt: tables.notifications.createdAt,
        readAt: tables.notifications.readAt,
        actorId: tables.users.id,
        actorHandle: tables.users.handle,
        actorName: tables.users.name,
        actorAvatar: tables.users.avatarData,
      })
      .from(tables.notifications)
      .leftJoin(tables.users, eq(tables.notifications.actorId, tables.users.id))
      .where(eq(tables.notifications.userId, me.id))
      .orderBy(desc(tables.notifications.createdAt))
      .limit(30);

    return json({
      unreadCount,
      notifications: rows.map((r) => ({
        id: r.id,
        kind: r.kind,
        entityId: r.entityId,
        createdAt: r.createdAt.getTime(),
        readAt: r.readAt ? r.readAt.getTime() : null,
        actor: r.actorId
          ? {
              id: r.actorId,
              handle: r.actorHandle,
              name: r.actorName,
              avatarData: r.actorAvatar ?? null,
            }
          : null,
      })),
    });
  } catch (e) {
    console.warn("[/api/notifications] read failed", (e as Error).message);
    return json({ unreadCount: 0, notifications: [] });
  }
}

export async function POST(req: NextRequest) {
  if (!(await verifyCsrf(req.headers.get("x-csrf-token")))) return err(403, "bad_csrf");
  const me = await currentUser();
  if (!me) return err(401, "unauthorized");
  await db
    .update(tables.notifications)
    .set({ readAt: new Date() })
    .where(
      and(
        eq(tables.notifications.userId, me.id),
        sql`${tables.notifications.readAt} IS NULL`,
      ),
    );
  return json({ ok: true });
}
