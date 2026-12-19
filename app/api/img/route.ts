import type { NextRequest } from "next/server";
import { err } from "@/lib/http";
import { getXrayDispatcher } from "@/lib/xray-dispatcher";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Cache in the CDN / browser for a day — cover art rarely changes, and every
// proxy hit that avoids re-fetching upstream is bandwidth we don't pay for.
export const revalidate = 86400;

/**
 * Server-side image proxy for third-party artwork.
 *
 * Why this exists:
 *   • Our CSP `img-src` used to enumerate every upstream host we accept
 *     artwork from (iTunes shards, Spotify CDN, YouTube thumbnails, Wikipedia,
 *     Deezer, Google avatar, …) and every new source required a middleware
 *     edit + deploy. Routing images through /api/img means the CSP can drop
 *     to `img-src 'self' data: blob:` — the browser only ever loads pictures
 *     from our own origin.
 *   • Same-origin images inherit our HTTPS, our HSTS, and our
 *     Referrer-Policy — the third party never sees which user requested the
 *     image or from what page.
 *   • Third-party hosts that block hotlinking (some CDNs do) work again
 *     because the fetch comes from us with our own user-agent.
 *
 * SSRF-safety rules (see `isProxyableUrl` below):
 *   1. Only https:// URLs (never http, file, data, gopher).
 *   2. Only hosts in the ALLOWED_IMG_HOSTS list — an operator has to opt in
 *      before we'll speak to any given origin.
 *   3. Hostnames that resolve to a bare IP literal in the URL are refused
 *      (blocks the classic `http://169.254.169.254/…` metadata-service
 *      SSRF trick, even though we require https and would require an
 *      allowlist match anyway).
 *   4. Redirects are followed by hand, and every hop is re-checked against
 *      rules 1-3. `redirect: "follow"` validated only the URL the caller
 *      supplied: an allowlisted host with an open redirect could then bounce
 *      us anywhere, which is the whole allowlist defeated in one hop. The
 *      list includes `*.wikipedia.org`, and wikis have a long history of
 *      redirect endpoints, so this is not theoretical.
 *
 * Response rules:
 *   1. Only image/* content types are forwarded — anything else 415s so
 *      the proxy can't be turned into a general-purpose file relay.
 *   2. Response body is capped at IMG_MAX_BYTES so a hostile upstream
 *      can't stream gigabytes at us.
 */

const IMG_MAX_BYTES = 4 * 1024 * 1024; // 4 MB
/** CDNs shard and rewrite; a couple of hops is normal, a chain is not. */
const MAX_REDIRECTS = 3;
const FETCH_TIMEOUT_MS = 8_000;

const ALLOWED_IMG_HOSTS: readonly RegExp[] = [
  /^i\.ytimg\.com$/,
  /^i\.scdn\.co$/,
  /^upload\.wikimedia\.org$/,
  /^cdn-images\.dzcdn\.net$/,
  // Google avatars
  /^lh[0-9]+\.googleusercontent\.com$/,
  // iTunes / Apple: multiple regional shards
  /^is[0-9]+-ssl\.mzstatic\.com$/,
  /^a[0-9]+\.mzstatic\.com$/,
  /\.wikipedia\.org$/,
];

export async function GET(req: NextRequest) {
  const raw = req.nextUrl.searchParams.get("url");
  if (!raw) return err(400, "missing_url");

  const parsed = safeParseUrl(raw);
  if (!parsed) return err(400, "bad_url");

  if (!isProxyableUrl(parsed)) return err(403, "host_not_allowed");

  const ac = new AbortController();
  const timeout = setTimeout(() => ac.abort(), FETCH_TIMEOUT_MS);

  try {
    let target = parsed;
    let upstream: Response | null = null;
    const proxy = await getXrayDispatcher();

    // At most MAX_REDIRECTS hops, each one validated before we follow it.
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      upstream = await fetch(target.toString(), {
        ...proxy,
        signal: ac.signal,
        // Never forward cookies to the third party. `credentials` on the
        // server fetch is a no-op but stated for future-me.
        credentials: "omit",
        redirect: "manual",
        headers: {
          // Some CDNs block requests without a UA; identify honestly.
          "user-agent": "Ravible-Image-Proxy/1.0 (+ravible.app)",
          accept: "image/*",
        },
      });

      if (upstream.status < 300 || upstream.status >= 400) break;

      const location = upstream.headers.get("location");
      if (!location) return err(502, "upstream_error");
      // Relative Locations are legal and common; resolve against the hop we
      // are on, then hold the result to the same bar as the original URL.
      const next = safeParseUrl(new URL(location, target).toString());
      if (!next || !isProxyableUrl(next)) return err(403, "redirect_not_allowed");
      target = next;
      await upstream.body?.cancel();
      upstream = null;
    }

    if (!upstream) return err(502, "too_many_redirects");
    if (!upstream.ok) return err(upstream.status === 404 ? 404 : 502, "upstream_error");

    const type = upstream.headers.get("content-type") ?? "";
    if (!type.toLowerCase().startsWith("image/")) return err(415, "non_image_response");

    // Size guard — trust the header when present, then double-check on the
    // stream. A lying / missing `content-length` would still bypass this
    // header check, so the read loop below is the real backstop.
    const declared = Number(upstream.headers.get("content-length") ?? 0);
    if (Number.isFinite(declared) && declared > IMG_MAX_BYTES) {
      return err(413, "image_too_large");
    }

    const chunks: Uint8Array[] = [];
    let received = 0;
    const reader = upstream.body?.getReader();
    if (!reader) return err(502, "empty_body");
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      received += value.byteLength;
      if (received > IMG_MAX_BYTES) {
        try {
          await reader.cancel();
        } catch {
          /* already gone */
        }
        return err(413, "image_too_large");
      }
      chunks.push(value);
    }

    // Wrap the raw bytes in a Blob so the Response constructor accepts
    // them regardless of the runtime's typing of Uint8Array — Node 22's
    // stricter `Uint8Array<ArrayBufferLike>` shape isn't assignable to
    // BodyInit directly.
    const body = new Blob([concat(chunks)], { type });
    return new Response(body, {
      status: 200,
      headers: {
        "content-type": type,
        // 1 day in the CDN, 1 hour in the browser. Balances staleness
        // against reducing origin hits when the same cover appears many
        // times across the app.
        "cache-control": "public, max-age=3600, s-maxage=86400, immutable",
        // Never let the browser sniff a proxied response into a script.
        "x-content-type-options": "nosniff",
      },
    });
  } catch (e) {
    if ((e as { name?: string }).name === "AbortError") {
      return err(504, "upstream_timeout");
    }
    return err(502, "upstream_error");
  } finally {
    clearTimeout(timeout);
  }
}

function safeParseUrl(raw: string): URL | null {
  try {
    return new URL(raw);
  } catch {
    return null;
  }
}

function isProxyableUrl(u: URL): boolean {
  if (u.protocol !== "https:") return false;
  const host = u.hostname.toLowerCase();
  // Reject numeric IPs outright — the allowlist should already do this,
  // but a defence-in-depth check keeps the SSRF surface small even if
  // someone accidentally lists a range.
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return false;
  if (host.startsWith("[")) return false; // IPv6 literal
  return ALLOWED_IMG_HOSTS.some((re) => re.test(host));
}

function concat(chunks: Uint8Array[]): ArrayBuffer {
  const total = chunks.reduce((n, c) => n + c.byteLength, 0);
  // Allocate on a real `ArrayBuffer` (not SharedArrayBuffer) so the Blob /
  // Response constructors accept it under Node 22's stricter typings.
  const out = new Uint8Array(new ArrayBuffer(total));
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out.buffer;
}
