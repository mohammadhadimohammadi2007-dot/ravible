import { NextRequest } from "next/server";
import { and, eq, isNull } from "drizzle-orm";
import { db, tables } from "@/lib/db";
import { currentUser } from "@/lib/auth/user";
import { verifyCsrf } from "@/lib/auth/csrf";
import { err, json } from "@/lib/http";

/**
 * POST /api/dm/read-all — mark every unread inbound DM as read in one shot.
 *
 * Backs the "Mark all as read" control in the notification center: the bell
 * counts unread DMs alongside activity, so clearing the bell has to clear
 * these too or the badge would never reach zero. Per-thread read receipts
 * still happen the usual way (`dm:read` on opening a conversation) — this is
 * the bulk escape hatch, not a replacement.
 *
 * Anonymous → 401.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  if (!(await verifyCsrf(req.headers.get("x-csrf-token")))) return err(403, "bad_csrf");
  const me = await currentUser();
  if (!me) return err(401, "unauthorized");
  try {
    await db
      .update(tables.dmMessages)
      .set({ readAt: new Date() })
      .where(and(eq(tables.dmMessages.toUserId, me.id), isNull(tables.dmMessages.readAt)));
    return json({ ok: true });
  } catch (e) {
    console.warn("[/api/dm/read-all] update failed", (e as Error).message);
    return err(500, "db_error");
  }
}
