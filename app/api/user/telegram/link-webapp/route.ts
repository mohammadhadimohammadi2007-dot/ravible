import type { NextRequest } from "next/server";
import { createHmac, timingSafeEqual } from "crypto";
import { eq } from "drizzle-orm";
import { db, tables } from "@/lib/db";
import { currentUser } from "@/lib/auth/user";
import { err, json, clientIp } from "@/lib/http";
import { rateLimit, rateLimits } from "@/lib/auth/rate-limit";
import { audit } from "@/lib/audit";

/**
 * Link the caller's current Ravible session to a Telegram identity from
 * a validated Mini-App initData string.
 *
 *   POST /api/user/telegram/link-webapp
 *   body: { initData: "<raw querystring Telegram handed the mini app>" }
 *
 * Trust model: the initData is signed with the bot token; if the HMAC
 * verifies AND auth_date is fresh, we treat the `user.id` inside as
 * ground truth for a Telegram identity. The caller MUST already own an
 * authenticated Ravible session — this endpoint attaches Telegram to
 * that session, never the other way round. This is what the Mini App
 * calls right after the user signs in through the normal form, so that
 * the next visit skips /sign-in and lands them straight in the app.
 *
 * Conflict handling:
 *   • If this tg_id is already bound to a DIFFERENT site user, we
 *     refuse with `tg_taken` — merging accounts is a manual op, not
 *     something to do silently from a linking hop.
 *   • If the current caller already has a different tg_id linked, we
 *     replace it; a user swapping their Telegram account is normal.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_AGE_SECONDS = 60 * 60;

function verifyInitData(initData: string, botToken: string): {
  ok: true;
  tgId: string;
  tgUsername?: string;
  tgFirstName?: string;
} | { ok: false; reason: string } {
  if (!initData || initData.length > 8192) return { ok: false, reason: "invalid_length" };
  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash) return { ok: false, reason: "missing_hash" };
  params.delete("hash");
  const keys = [...params.keys()].sort();
  const checkString = keys.map((k) => `${k}=${params.get(k)}`).join("\n");
  const secretKey = createHmac("sha256", "WebAppData").update(botToken).digest();
  const computed = createHmac("sha256", secretKey).update(checkString).digest("hex");
  const a = Buffer.from(hash, "hex");
  const b = Buffer.from(computed, "hex");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false, reason: "bad_signature" };
  const authDate = Number(params.get("auth_date") ?? 0);
  if (!authDate) return { ok: false, reason: "bad_auth_date" };
  if (Math.floor(Date.now() / 1000) - authDate > MAX_AGE_SECONDS) return { ok: false, reason: "stale" };
  let user: { id?: number; username?: string; first_name?: string } | null = null;
  try {
    user = JSON.parse(params.get("user") ?? "null");
  } catch {
    return { ok: false, reason: "bad_user_json" };
  }
  if (!user || typeof user.id !== "number") return { ok: false, reason: "missing_user_id" };
  return { ok: true, tgId: String(user.id), tgUsername: user.username, tgFirstName: user.first_name };
}

export async function POST(req: NextRequest) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return err(503, "bot_not_configured");

  const me = await currentUser();
  if (!me) return err(401, "unauthenticated");

  const ip = clientIp(req);
  const rl = await rateLimit(`tg-link-webapp:${me.id}:${ip}`, rateLimits.api.max, rateLimits.api.windowMs);
  if (!rl.ok) return err(429, "rate_limited");

  let body: { initData?: string } = {};
  try {
    body = await req.json();
  } catch {
    return err(400, "invalid_json");
  }
  const initData = body.initData;
  if (!initData) return err(400, "missing_init_data");

  const check = verifyInitData(initData, token);
  if (!check.ok) return err(401, "invalid_signature", check.reason);

  // Already linked to someone else? Don't quietly steal the binding —
  // refuse and let the user resolve it (they might have logged into the
  // wrong Ravible account).
  const [existing] = await db
    .select({ userId: tables.telegramLinks.userId })
    .from(tables.telegramLinks)
    .where(eq(tables.telegramLinks.tgId, check.tgId))
    .limit(1);
  if (existing && existing.userId !== me.id) {
    return err(409, "tg_taken", "This Telegram account is already linked to a different Ravible account.");
  }

  // Upsert: `telegram_links.userId` is a PK, so one Ravible user has one
  // Telegram at a time. A caller changing their Telegram overwrites the
  // row instead of leaving stale bindings around.
  await db
    .insert(tables.telegramLinks)
    .values({
      userId: me.id,
      tgId: check.tgId,
      tgUsername: check.tgUsername ?? null,
      tgFirstName: check.tgFirstName ?? null,
    })
    .onConflictDoUpdate({
      target: tables.telegramLinks.userId,
      set: {
        tgId: check.tgId,
        tgUsername: check.tgUsername ?? null,
        tgFirstName: check.tgFirstName ?? null,
        linkedAt: new Date(),
      },
    });

  await audit("auth.telegram.linked", { userId: me.id, ip, metadata: { tgId: check.tgId } });
  return json({ ok: true });
}
