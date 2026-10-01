import type { NextRequest } from "next/server";
import { currentUser } from "@/lib/auth/user";
import { verifyCsrf } from "@/lib/auth/csrf";
import { err, json } from "@/lib/http";
import { rateLimit, rateLimits } from "@/lib/auth/rate-limit";
import { issueLinkToken } from "@/lib/telegram-link";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/user/telegram/link-token — issue a one-time token the client
 * can pass into `t.me/<botusername>?start=<token>` to bind this site user
 * to a Telegram account. Token TTL is 10 min; the bot's /start handler
 * atomically consumes it.
 */
export async function POST(req: NextRequest) {
  if (!(await verifyCsrf(req.headers.get("x-csrf-token")))) return err(403, "bad_csrf");
  const me = await currentUser();
  if (!me) return err(401, "unauthenticated");

  const rl = await rateLimit(`tg-link:${me.id}`, rateLimits.api.max, rateLimits.api.windowMs);
  if (!rl.ok) return err(429, "rate_limited");

  try {
    const token = await issueLinkToken(me.id);
    const botUsername = process.env.TELEGRAM_BOT_USERNAME ?? "";
    return json({ token, botUsername, url: botUsername ? `https://t.me/${botUsername}?start=${token}` : null });
  } catch {
    return err(503, "unavailable");
  }
}
