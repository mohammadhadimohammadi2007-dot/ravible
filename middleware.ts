import { NextResponse, type NextRequest } from "next/server";

const IS_PROD = process.env.NODE_ENV === "production";
const APP_URL = process.env.APP_URL;
const EXPECTED_HOST = APP_URL ? new URL(APP_URL).host.toLowerCase() : null;
const SOCKET_ORIGINS = [APP_URL, process.env.NEXT_PUBLIC_SOCKET_URL].flatMap((value) => {
  if (!value) return [];
  try {
    const url = new URL(value);
    return [`${url.protocol === "https:" ? "wss:" : "ws:"}//${url.host}`];
  } catch {
    return [];
  }
}).join(" ");

export function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (pathname.includes("..") || pathname.includes("\0")) {
    return new NextResponse("Bad Request", { status: 400 });
  }

  const host = req.headers.get("host")?.toLowerCase();
  if (IS_PROD && EXPECTED_HOST && host && host !== EXPECTED_HOST && pathname !== "/api/health") {
    return new NextResponse("Bad Host", { status: 421 });
  }

  // This distinguishes the installed shells from the public website.
  // API and socket authorization continue to use authenticated sessions.
  const isApp = /(?:^|\s)RavibleApp\/[\d.]+(?:\s|$)/.test(req.headers.get("user-agent") ?? "");
  const isApi = pathname.startsWith("/api/");
  const isDownload = pathname === "/download";
  const isPublicAsset = /^\/(?:downloads|brand|home|radio)\/[^/]+\.[a-z0-9]+$/i.test(pathname) || pathname === "/icon.png" || pathname === "/apple-icon.png";
  if (!isApp && !isApi && !isDownload && !isPublicAsset) {
    const response = NextResponse.redirect(new URL("/download", req.url));
    response.headers.set("Cache-Control", "private, no-store");
    response.headers.set("Vary", "User-Agent");
    return response;
  }

  if (/^\/api\/(?:tracks\/preview-fast|podcasts\/audio|audio\/stream|tg-stream)(?:\/|$)/.test(pathname)) {
    return new NextResponse(null, { status: 410 });
  }

  const sessionCookie = req.cookies.get("ravible_session")?.value;
  if (!sessionCookie && (pathname === "/settings" || pathname.startsWith("/settings/"))) {
    const url = new URL("/sign-in", req.url);
    url.searchParams.set("next", pathname);
    return NextResponse.redirect(url);
  }

  const res = NextResponse.next();
  if (!isApi && !isDownload && !isPublicAsset) {
    res.headers.append("Vary", "User-Agent");
    res.headers.set("Cache-Control", "private, no-store");
  }
  applySecurityHeaders(res);
  return res;
}

function applySecurityHeaders(res: NextResponse) {
  const csp = [
    "default-src 'self'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
    "form-action 'self'",
    "object-src 'none'",
    `script-src 'self' 'unsafe-inline' ${IS_PROD ? "" : "'unsafe-eval'"} https://www.youtube.com https://s.ytimg.com https://telegram.org`,
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self' data:",
    "img-src 'self' data: blob: https://i.ytimg.com https://*.googleusercontent.com https://i.scdn.co https://*.mzstatic.com https://upload.wikimedia.org https://*.wikipedia.org https://cdn-images.dzcdn.net",
    // Providers and podcast enclosures may redirect to their own HTTPS CDNs.
    "media-src 'self' blob: https:",
    "frame-src 'self' https://www.youtube.com https://www.youtube-nocookie.com",
    `connect-src 'self' ${SOCKET_ORIGINS} ${IS_PROD ? "" : "ws://localhost:* http://localhost:*"} https://*.youtube.com`,
    "worker-src 'self' blob:",
    IS_PROD ? "upgrade-insecure-requests" : "",
  ].filter(Boolean).join("; ");

  res.headers.set("Content-Security-Policy", csp);
  res.headers.set("X-Content-Type-Options", "nosniff");
  res.headers.set("X-Frame-Options", "DENY");
  res.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  res.headers.set("Permissions-Policy", "camera=(), microphone=(self), geolocation=(), interest-cohort=(), payment=(), usb=()");
  res.headers.set("Cross-Origin-Opener-Policy", "same-origin");
  res.headers.set("Cross-Origin-Resource-Policy", "same-origin");
  if (IS_PROD) {
    res.headers.set("Strict-Transport-Security", "max-age=63072000; includeSubDomains; preload");
  }
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|api/socket).*)"],
};
