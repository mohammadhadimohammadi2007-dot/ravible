import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { env } from "@/lib/env";
import { exchangeCode, isGoogleEnabled } from "@/lib/auth/oauth-google";
import { findOrCreateGoogleUser } from "@/lib/auth/user";
import { getSession } from "@/lib/auth/session";
import { safeNextPath } from "@/lib/utils";
import { clientIp } from "@/lib/http";
import { audit } from "@/lib/audit";
import { appReturnPage, issueAppHandoff } from "@/lib/auth/app-handoff";

/**
 * Return leg of the Google OAuth flow. Google redirects the browser here
 * with `?code=...&state=...` (happy path) or `?error=access_denied`
 * (user hit "Cancel"). We resolve the identity, mint a session, and send
 * the user on to their `next` URL.
 *
 * Everything user-facing that goes wrong here lands on
 * `/sign-in?error=<code>` — the sign-in page reads that param and shows
 * the matching AuthCallout, so failures look and feel like every other
 * auth error, not like a raw stack.
 */
export async function GET(req: NextRequest) {
  const failUrl = (code: string) =>
    NextResponse.redirect(new URL(`/sign-in?error=${encodeURIComponent(code)}`, env.APP_URL));

  if (!isGoogleEnabled()) return failUrl("google_disabled");

  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const gerror = url.searchParams.get("error");

  const session = await getSession();
  // Consume the one-shot OAuth state whether or not this call succeeds, so
  // a stale entry can't be replayed against a later legitimate flow.
  const expectedState = session.oauthState;
  const verifier = session.oauthVerifier;
  const next = safeNextPath(session.oauthNext);
  const appNonceHash = session.oauthAppNonce;
  session.oauthState = undefined;
  session.oauthVerifier = undefined;
  session.oauthNext = undefined;
  session.oauthAppNonce = undefined;
  await session.save();

  if (gerror) {
    // `access_denied` is the "user hit Cancel" case — quietly return them
    // to sign-in with no error banner.
    if (gerror === "access_denied") return NextResponse.redirect(new URL("/sign-in", env.APP_URL));
    return failUrl("google_error");
  }
  if (!code || !state) return failUrl("google_missing_params");
  if (!expectedState || state !== expectedState) return failUrl("bad_oauth_state");
  if (!verifier) return failUrl("bad_oauth_state");

  let claims;
  try {
    claims = await exchangeCode(code, verifier);
  } catch (e) {
    console.error("[google-oauth] token exchange failed:", e);
    return failUrl("google_exchange_failed");
  }

  const ip = clientIp(req);
  const userAgent = req.headers.get("user-agent") || undefined;
  const result = await findOrCreateGoogleUser({ claims, ip, userAgent });

  if (!result.ok) {
    await audit("auth.google.failed", { ip, metadata: { code: result.code, email: claims.email } });
    return failUrl(result.code);
  }

  // Android app: the session belongs in the app's WebView, not in this
  // Custom Tab — park it under a one-time token and bounce back to the app.
  if (appNonceHash) {
    const token = await issueAppHandoff({
      userId: result.user.id,
      sessionId: result.sessionId,
      next: next || "/",
      nonceHash: appNonceHash,
    });
    if (!token) return failUrl("google_exchange_failed");
    return appReturnPage(token);
  }

  // Hand out the same session shape the password flow uses.
  session.userId = result.user.id;
  session.sessionId = result.sessionId;
  session.createdAt = Date.now();
  await session.save();

  return NextResponse.redirect(new URL(next || "/", env.APP_URL));
}
