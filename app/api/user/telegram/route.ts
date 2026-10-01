import type { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { db, tables } from "@/lib/db";
import { currentUser } from "@/lib/auth/user";
import { verifyCsrf } from "@/lib/auth/csrf";
import { err, json } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET  /api/user/telegram — is this account bound to a Telegram, and to whom?
 * DELETE /api/user/telegram — drop the binding.
 *
 * The bot itself has to check the binding on every event; that path goes
 * straight through the DB with the tg_id lookup.
 */

export async function GET() {
  const me = await currentUser();
  if (!me) return err(401, "unauthenticated");
  const [row] = await db
    .select({
      tgId: tables.telegramLinks.tgId,
      tgUsername: tables.telegramLinks.tgUsername,
      tgFirstName: tables.telegramLinks.tgFirstName,
      linkedAt: tables.telegramLinks.linkedAt,
    })
    .from(tables.telegramLinks)
    .where(eq(tables.telegramLinks.userId, me.id))
    .limit(1);

  const botUsername = process.env.TELEGRAM_BOT_USERNAME ?? null;
  if (!row) return json({ linked: false, botUsername });
  return json({
    linked: true,
    botUsername,
    tgUsername: row.tgUsername,
    tgFirstName: row.tgFirstName,
    linkedAt: row.linkedAt.toISOString(),
  });
}

export async function DELETE(req: NextRequest) {
  if (!(await verifyCsrf(req.headers.get("x-csrf-token")))) return err(403, "bad_csrf");
  const me = await currentUser();
  if (!me) return err(401, "unauthenticated");
  await db.delete(tables.telegramLinks).where(eq(tables.telegramLinks.userId, me.id));
  return json({ ok: true });
}
