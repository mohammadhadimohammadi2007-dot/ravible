import { NextResponse, type NextRequest } from "next/server";

/**
 * Global middleware. Runs on the Edge runtime BEFORE any route handler.
 *
 * Responsibilities:
 *   1. Add strict security headers to every HTML response.
 *   2. Block requests with obvious path traversal or oversized headers.
 *   3. In production, reject requests whose Host header doesn't match the
 *      configured APP_URL host (defends against Host-header cache poisoning
 *      and blind SSRF of the reset-email origin).
 *   4. Redirect authenticated users away from /sign-in and /sign-up.
 *
 * NOTE: we intentionally do NOT hit the DB from middleware — Edge runtime
 *       + postgres.js is fragile. Auth checks that need the DB happen in
 *       route handlers.
 */

// Anonymous visitors should be able to browse public rooms and profiles —
// that's how sharing works. Joining a room, chatting, or writing anywhere is
// gated deeper in (API + socket handshake), not here. Middleware only walls
// off surfaces that literally cannot render without a session:
//   • `/settings`   reads / writes the current user
// Everything else stays open to guests, with per-action sign-in prompts.
// `/library/*` used to be here too, but each library page renders its own
// sign-in card (SignInGate) — the redirect meant guests never saw it and got
// a different treatment than Chat, which shows the card in place.
const PROTECTED_PATHS = ["/settings"];
// Intentionally empty. Bouncing "signed-in" users off /sign-in from the Edge
// only works if we can tell a real session from a stale cookie — but iron
// -session cookies are opaque here, so any leftover cookie (e.g. the empty
// one register used to write) locks the user out of the sign-in form. The
// sign-in page itself handles the already-logged-in case gracefully.
const AUTH_ONLY: string[] = [];

// APP_URL is validated at boot; reading process.env directly here keeps the
// middleware Edge-runtime friendly (no dependency on the node-only zod module).
const EXPECTED_HOST = (() => {
  try {
    return new URL(process.env.APP_URL ?? "").host || null;
  } catch {
    return null;
  }
})();
const IS_PROD = process.env.NODE_ENV === "production";

/**
 * Explicit WebSocket origins for `connect-src`. Derived from APP_URL (the
 * socket server shares the public host in production) plus an optional
 * NEXT_PUBLIC_SOCKET_URL override for split deployments. Listing them beats
 * the old bare `wss:`, which permitted a connection to any host on the
 * internet.
 */
const SOCKET_ORIGINS = (() => {
  const origins = new Set<string>();
  for (const raw of [process.env.APP_URL, process.env.NEXT_PUBLIC_SOCKET_URL]) {
    if (!raw) continue;
    try {
      const u = new URL(raw);
      const wsScheme = u.protocol === "https:" ? "wss:" : "ws:";
      origins.add(`${wsScheme}//${u.host}`);
    } catch {
      // Malformed env value — skip it rather than widening the policy.
    }
  }
  return [...origins].join(" ");
})();

export function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;

  // Cheap path-traversal guard.
  if (pathname.includes("..") || pathname.includes("\0")) {
    return new NextResponse("Bad Request", { status: 400 });
  }

  // Host-header guard (prod only). We compare host-only (no port), because
  // Cloudflare + nginx normalise to the public host name.
  //
  // `/api/health` is exempt: docker HEALTHCHECK, nginx upstream probes and
  // uptime monitors all hit it via `localhost` (or the container's own IP),
  // never through the public host. Rejecting those would flap the container
  // even though the app is up.
  if (IS_PROD && EXPECTED_HOST && pathname !== "/api/health") {
    const host = req.headers.get("host")?.toLowerCase();
    if (host && host !== EXPECTED_HOST.toLowerCase()) {
      return new NextResponse("Bad Host", { status: 421 });
    }
  }

  // An empty cookie value (e.g. `ravible_session=`) satisfied the old `!!`
  // check and made the middleware treat the visitor as signed in, so any
  // stale/cleared cookie kept bouncing them back to protected pages instead
  // of the sign-in flow. Require actual content to count as a session.
  const sessionCookie = req.cookies.get("ravible_session")?.value ?? "";
  const hasSessionCookie = sessionCookie.length > 0;

  // Bounce signed-in users off auth pages.
  if (hasSessionCookie && AUTH_ONLY.some((p) => pathname === p || pathname.startsWith(p + "/"))) {
    return NextResponse.redirect(new URL("/", req.url));
  }

  // Bounce anonymous users off protected pages.
  if (!hasSessionCookie && PROTECTED_PATHS.some((p) => pathname === p || pathname.startsWith(p + "/"))) {
    const url = new URL("/sign-in", req.url);
    url.searchParams.set("next", pathname);
    return NextResponse.redirect(url);
  }

  const res = NextResponse.next();
  applySecurityHeaders(req, res);
  return res;
}

function applySecurityHeaders(req: NextRequest, res: NextResponse) {
  const isProd = process.env.NODE_ENV === "production";
  const isMiniApp = req.nextUrl.pathname.startsWith("/miniapp");

  // Content-Security-Policy — restrictive but allows Google Fonts + YouTube
  // IFrame (needed as an audio fallback) + Socket.IO on same origin.
  const csp = [
    "default-src 'self'",
    "base-uri 'self'",
    // /miniapp is loaded by Telegram inside its own web-view / iframe; every
    // other route stays 'none' so it can't be clickjacked.
    isMiniApp
      ? "frame-ancestors 'self' https://web.telegram.org https://*.telegram.org"
      : "frame-ancestors 'none'",
    "form-action 'self'",
    "object-src 'none'",
    // Next dev needs 'unsafe-eval' for HMR; drop it in prod.
    `script-src 'self' 'unsafe-inline' ${isProd ? "" : "'unsafe-eval'"} https://www.youtube.com https://s.ytimg.com https://telegram.org`,
    // Fonts self-hosted via next/font (build-time download). No external
    // font CDN allowed — fonts.googleapis.com is throttled/blocked on many
    // Iranian ISPs and used to be the first-paint bottleneck on mobile.
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self' data:",
    // Artwork sources: YouTube thumbnails, Google avatars, Spotify covers, and
    // Apple/iTunes (multiple `is*-ssl.mzstatic.com` shards + `a*.mzstatic.com`
    // for country-specific CDNs). If a new source is added, list it here or
    // the browser silently blocks the request with a CSP violation.
    "img-src 'self' data: blob: https://i.ytimg.com https://*.googleusercontent.com https://i.scdn.co https://*.mzstatic.com https://upload.wikimedia.org https://*.wikipedia.org https://cdn-images.dzcdn.net",
    // Audio is proxied through /api/tracks/stream, plus iTunes' own preview
    // CDN as the 30-second fallback. The old `https:` wildcard let any host on
    // the internet be an audio source — a stored XSS or a poisoned track row
    // could point the player anywhere.
    "media-src 'self' blob: https://audio-ssl.itunes.apple.com https://*.mzstatic.com",
    "frame-src 'self' https://www.youtube.com https://www.youtube-nocookie.com",
    // Socket.IO connects to our own origin. `wss:` used to be an open wildcard
    // — any WebSocket endpoint on the internet was a legal exfiltration
    // target. Pin it to the configured app/socket origins instead.
    `connect-src 'self' ${SOCKET_ORIGINS} ${isProd ? "" : "ws://localhost:* http://localhost:*"} https://*.youtube.com`,
    "worker-src 'self' blob:",
    isProd ? "upgrade-insecure-requests" : "",
  ]
    .filter(Boolean)
    .join("; ");

  res.headers.set("Content-Security-Policy", csp);
  res.headers.set("X-Content-Type-Options", "nosniff");
  // /miniapp is intentionally embeddable — Telegram loads it in its own
  // web-view / iframe when the user taps the bot's menu button. Every
  // other route stays DENY-framed to prevent clickjacking.
  if (!isMiniApp) {
    res.headers.set("X-Frame-Options", "DENY");
  }
  res.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  res.headers.set(
    "Permissions-Policy",
    "camera=(), microphone=(self), geolocation=(), interest-cohort=(), payment=(), usb=()",
  );
  res.headers.set("Cross-Origin-Opener-Policy", "same-origin");
  res.headers.set("Cross-Origin-Resource-Policy", "same-origin");
  if (isProd) {
    res.headers.set(
      "Strict-Transport-Security",
      "max-age=63072000; includeSubDomains; preload",
    );
  }
}

export const config = {
  matcher: [
    // Run on every request except static assets. This mirrors Next's own
    // default for middleware but excludes the socket.io HTTP polling path
    // so we don't add HTML CSP headers to WS upgrade responses.
    "/((?!_next/static|_next/image|favicon.ico|api/socket|.*\\..*).*)",
  ],
};
