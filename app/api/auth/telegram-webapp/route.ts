import type { NextRequest } from "next/server";
import { createHmac, timingSafeEqual } from "crypto";
import { eq } from "drizzle-orm";
import { db, tables } from "@/lib/db";
import { getSession } from "@/lib/auth/session";
import { err, json, clientIp } from "@/lib/http";
import { rateLimit, rateLimits } from "@/lib/auth/rate-limit";
import { audit } from "@/lib/audit";

/**
 * Telegram Mini App sign-in.
 *
 * When the user opens our site from inside Telegram (via the bot's menu
 * button), Telegram hands the page an `initData` string that carries the
 * Telegram user_id + first-name + username + auth_date, all signed with
 * an HMAC keyed off the bot token. If we can reproduce the signature we
 * can trust the `user.id` field and sign the caller in as whichever site
 * account has that Telegram bound.
 *
 * The client POSTs the raw initData string; we do NOT trust anything the
 * client parses on our behalf.
 *
 * Reference: https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_AGE_SECONDS = 60 * 60; // reject signed data older than an hour

function verifyInitData(initData: string, botToken: string): {
  ok: true;
  tgId: string;
  tgUsername?: string;
  tgFirstName?: string;
  authDate: number;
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

  // Constant-time compare — the hash is user-supplied, so leaking timing
  // would let an attacker learn valid prefixes.
  const a = Buffer.from(hash, "hex");
  const b = Buffer.from(computed, "hex");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false, reason: "bad_signature" };

  const authDate = Number(params.get("auth_date") ?? 0);
  if (!authDate || Number.isNaN(authDate)) return { ok: false, reason: "bad_auth_date" };
  const ageSec = Math.floor(Date.now() / 1000) - authDate;
  if (ageSec > MAX_AGE_SECONDS) return { ok: false, reason: "stale" };

  let user: { id?: number; username?: string; first_name?: string } | null = null;
  try {
    user = JSON.parse(params.get("user") ?? "null");
  } catch {
    return { ok: false, reason: "bad_user_json" };
  }
  if (!user || typeof user.id !== "number") return { ok: false, reason: "missing_user_id" };

  return {
    ok: true,
    tgId: String(user.id),
    tgUsername: user.username,
    tgFirstName: user.first_name,
    authDate,
  };
}

export async function POST(req: NextRequest) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return err(503, "bot_not_configured");

  const ip = clientIp(req);
  const rl = await rateLimit(`tg-webapp:${ip}`, rateLimits.api.max, rateLimits.api.windowMs);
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

  // Do we know this Telegram? If yes, sign in as the linked site user.
  // We deliberately DO NOT auto-provision a new site account here — the
  // caller may already own an existing email/password account and
  // silently minting a second one would leave them with two identities
  // for the same person. The client handles the not-linked case by
  // forwarding to /sign-in, where the user gets a real choice between
  // "Continue with Telegram" (creates a new account) and signing in to
  // whichever account they already have (which auto-links afterwards).
  const [link] = await db
    .select({ userId: tables.telegramLinks.userId })
    .from(tables.telegramLinks)
    .where(eq(tables.telegramLinks.tgId, check.tgId))
    .limit(1);

  if (!link) {
    return json(
      { ok: false, code: "not_linked", tgFirstName: check.tgFirstName ?? null },
      { status: 404 },
    );
  }

  const userAgent = req.headers.get("user-agent") || undefined;
  const [dbSession] = await db
    .insert(tables.sessions)
    .values({
      userId: link.userId,
      userAgent,
      ip,
      expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60_000),
    })
    .returning();

  const s = await getSession();
  s.userId = link.userId;
  s.sessionId = dbSession.id;
  s.createdAt = Date.now();
  await s.save();

  await audit("auth.telegram.webapp", { userId: link.userId, ip, userAgent, metadata: { tgId: check.tgId } });
  return json({ ok: true });
}
