import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { env, isProd } from "@/lib/env";

export function json<T>(data: T, init?: ResponseInit) {
  return NextResponse.json(data, init);
}

/**
 * Error response.
 *
 * `detail` is for text we wrote on purpose and are happy for a user to read
 * ("You already host a room"). It is dropped in production for 5xx responses,
 * because those are the ones that tend to carry raw `error.message` strings —
 * Postgres errors naming columns, filesystem paths, upstream URLs, library
 * internals. Callers should log the exception and pass only a code.
 */
export function err(status: number, code: string, detail?: string) {
  const safeDetail = isProd && status >= 500 ? undefined : detail;
  return NextResponse.json({ error: code, detail: safeDetail }, { status });
}

/**
 * Default ceiling for JSON request bodies, in bytes.
 *
 * App-Router route handlers have no built-in body limit — `await req.json()`
 * will happily buffer whatever the client sends. The largest legitimate body
 * we accept is a base64 cover image (300KB) plus its JSON envelope, so 512KB
 * leaves room without letting a single request balloon server memory.
 */
export const MAX_JSON_BODY_BYTES = 512 * 1024;

/**
 * Returns a 413 response when the declared body is too large, or null to
 * continue. Call this before `req.json()`.
 *
 * A missing or lying Content-Length isn't caught here — that's the reverse
 * proxy's job (nginx `client_max_body_size`), and DEPLOY.md documents it. This
 * check stops the ordinary case cheaply and in the app itself.
 */
export function rejectOversizedBody(
  req: NextRequest | Request,
  limit = MAX_JSON_BODY_BYTES,
) {
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (Number.isFinite(declared) && declared > limit) {
    return err(413, "payload_too_large");
  }
  return null;
}

/**
 * Extract the client IP, resistant to header spoofing.
 *
 * Next 15 dropped `NextRequest#ip`, so the only IPs available to a route
 * handler are the ones a reverse proxy puts in headers. In our deployment
 * topology the Node process only accepts connections from the docker-network
 * nginx (and, transitively, from Cloudflare) — anything reaching the app is
 * already proxied, so we can trust the proxy-set headers.
 *
 * Trust order:
 *   1. `CF-Connecting-IP`  — only when TRUST_CLOUDFLARE=true.
 *   2. `X-Real-IP`         — set by our own nginx.
 *   3. `X-Forwarded-For`   — first entry; trusted only when a proxy is
 *                            configured (prod OR TRUSTED_PROXY_IPS set).
 *   4. `"0.0.0.0"`         — last resort so audit rows always have a value.
 *
 * In dev with no proxy, we return `"0.0.0.0"`. That's fine — rate limits
 * still key on it uniformly, and audit rows aren't lied to.
 */
export function clientIp(req: NextRequest | Request): string {
  const headers = req.headers;

  if (env.TRUST_CLOUDFLARE) {
    const cf = headers.get("cf-connecting-ip");
    if (cf) return cf.trim();
  }

  const proxyPresent = isProd || env.TRUSTED_PROXY_IPS.length > 0;

  if (proxyPresent) {
    const real = headers.get("x-real-ip");
    if (real) return real.trim();
    const xff = headers.get("x-forwarded-for");
    if (xff) return xff.split(",")[0].trim();
  }

  return "0.0.0.0";
}
