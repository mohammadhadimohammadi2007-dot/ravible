import { randomBytes } from "crypto";
import { redis } from "@/lib/redis";

/**
 * One-time binding tokens for the Telegram-account link flow.
 *
 * The site issues a token via POST /api/user/telegram/link-token, opens
 * `t.me/<botusername>?start=<token>` in a new tab, and the bot's /start
 * handler consumes the token to write the (userId, tgId) row.
 *
 * Redis-backed so the token survives across worker processes and expires
 * automatically. Ten minutes is plenty for the redirect + first message.
 */

const KEY = (t: string) => `ravible:tg-link:${t}`;
const TTL_SECONDS = 10 * 60;

/** URL-safe token, 24 chars — 144 bits of entropy is more than enough. */
export function newToken(): string {
  return randomBytes(18).toString("base64url");
}

export async function issueLinkToken(userId: string): Promise<string> {
  if (!redis) throw new Error("redis_unavailable");
  const token = newToken();
  await redis.set(KEY(token), userId, "EX", TTL_SECONDS);
  return token;
}

/** Consume a token; returns the site user_id it was issued for, or null. */
export async function consumeLinkToken(token: string): Promise<string | null> {
  if (!redis) return null;
  if (typeof token !== "string" || token.length < 8 || token.length > 64) return null;
  // GETDEL is atomic — two racing /start callbacks can't both use the token.
  const uid = await redis.getdel(KEY(token));
  return uid ?? null;
}
