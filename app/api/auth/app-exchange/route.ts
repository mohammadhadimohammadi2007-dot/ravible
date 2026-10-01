import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { env } from "@/lib/env";
import { getSession } from "@/lib/auth/session";
import { consumeAppHandoff } from "@/lib/auth/app-handoff";
import { safeNextPath } from "@/lib/utils";
import { rateLimit, rateLimits } from "@/lib/auth/rate-limit";
import { clientIp } from "@/lib/http";

/**
 * Final leg of Google sign-in in the Android app (see lib/auth/app-handoff.ts).
 * Opened by the app inside its WebView with the one-time token from the
 * Custom Tab plus the nonce only the app knows; sets the session cookie here,
 * in the WebView's cookie jar, and continues to the original destination.
 */
export async function GET(req: NextRequest) {
  const failUrl = (code: string) =>
    NextResponse.redirect(new URL(`/sign-in?error=${encodeURIComponent(code)}`, env.APP_URL));

  const ip = clientIp(req);
  const rl = await rateLimit(`app_exchange:${ip}`, rateLimits.login.max, rateLimits.login.windowMs);
  if (!rl.ok) return failUrl("rate_limited");

  const params = new URL(req.url).searchParams;
  const handoff = await consumeAppHandoff(params.get("t"), params.get("n"));
  if (!handoff) return failUrl("bad_oauth_state");

  const session = await getSession();
  session.userId = handoff.userId;
  session.sessionId = handoff.sessionId;
  session.createdAt = Date.now();
  await session.save();

  const res = NextResponse.redirect(new URL(safeNextPath(handoff.next) || "/", env.APP_URL));
  res.headers.set("cache-control", "no-store");
  return res;
}
