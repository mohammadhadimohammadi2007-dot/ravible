import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import {
  buildAuthUrl,
  challengeFor,
  isGoogleEnabled,
  newState,
  newVerifier,
} from "@/lib/auth/oauth-google";
import { getSession } from "@/lib/auth/session";
import { safeNextPath } from "@/lib/utils";
import { rateLimit, rateLimits } from "@/lib/auth/rate-limit";
import { clientIp, err } from "@/lib/http";
import { appNonceHash } from "@/lib/auth/app-handoff";

// Kick off the Google OAuth flow. Reached by a plain browser navigation
// from a "Continue with Google" link — deliberately NOT a form POST so we
// don't need a CSRF token (there is nothing to forge yet: the endpoint
// only writes ephemeral state to the caller's own cookie and redirects
// them off-site, and the return leg is authenticated by our own `state`).
export async function GET(req: NextRequest) {
  if (!isGoogleEnabled()) {
    return err(501, "google_disabled", "Google sign-in isn't configured on this server.");
  }
  const ip = clientIp(req);
  const rl = await rateLimit(`google_start:${ip}`, rateLimits.login.max, rateLimits.login.windowMs);
  if (!rl.ok) return err(429, "rate_limited");

  const state = newState();
  const verifier = newVerifier();
  const challenge = challengeFor(verifier);

  const session = await getSession();
  session.oauthState = state;
  session.oauthVerifier = verifier;
  // Preserve the post-login destination the same way the password flow does.
  const params = new URL(req.url).searchParams;
  session.oauthNext = safeNextPath(params.get("next"));
  // Set when the Android app opened this in a Custom Tab — the callback then
  // hands the session back to the app instead of keeping it in this browser.
  session.oauthAppNonce = appNonceHash(params.get("app"));
  await session.save();

  return NextResponse.redirect(buildAuthUrl({ state, challenge }));
}
