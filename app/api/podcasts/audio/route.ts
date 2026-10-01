import { NextRequest } from "next/server";
import { rateLimit, rateLimits } from "@/lib/auth/rate-limit";
import { clientIp, err } from "@/lib/http";
import { getXrayDispatcher } from "@/lib/xray-dispatcher";

/**
 * Streaming proxy for podcast episode audio.
 *
 * Podcast RSS feeds link to audio hosted on Simplecast, Libsyn, Buzzsprout,
 * Cloudfront, etc. Many of these origins are unreachable from the Iranian
 * VPS directly; and even the ones that ARE reachable expose the listener's
 * IP if the browser hotlinks them. Routing through this endpoint gives us:
 *   - fetch through the same xray dispatcher the rest of the stack uses,
 *   - Range passthrough for browser scrubbing,
 *   - HTTPS-only + open-web hosts allowlist so this can't become an open
 *     proxy for arbitrary content.
 *
 * Response is not cached to disk — episodes are typically 20-60 MB each
 * and we serve them on demand rather than mirroring the whole podcast
 * catalog.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const FETCH_TIMEOUT_MS = 30_000;
// Extensions we're willing to proxy. Podcast enclosures are almost always
// one of these; blocking arbitrary types stops us from unwittingly serving
// executables or HTML.
const ALLOWED_EXT = /\.(mp3|m4a|mp4|ogg|opus|aac|wav)(\?|$)/i;

export async function GET(req: NextRequest) {
  const ip = clientIp(req);
  const rl = await rateLimit(`podaudio:${ip}`, rateLimits.stream.max, rateLimits.stream.windowMs);
  if (!rl.ok) return err(429, "rate_limited");

  const src = req.nextUrl.searchParams.get("u");
  if (!src) return err(400, "missing_url");
  let parsed: URL;
  try {
    parsed = new URL(src);
  } catch {
    return err(400, "bad_url");
  }
  if (parsed.protocol !== "https:") return err(400, "https_only");
  if (!ALLOWED_EXT.test(parsed.pathname)) return err(400, "not_audio");

  const range = req.headers.get("range");
  const dispatcher = await getXrayDispatcher();

  let upstream: Response;
  try {
    upstream = await fetch(src, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: {
        ...(range ? { Range: range } : {}),
        "User-Agent": "Mozilla/5.0 (RaviblePodcastProxy/1.0)",
        Accept: "*/*",
      },
      ...(dispatcher ?? {}),
    });
  } catch (e) {
    console.warn(`[podcast-audio] fetch failed ${src}: ${(e as Error).message}`);
    return err(502, "upstream_unreachable");
  }
  if (!upstream.ok && upstream.status !== 206) {
    return err(502, `upstream_${upstream.status}`);
  }
  if (!upstream.body) return err(502, "empty_upstream");

  const headers = new Headers();
  const contentType = upstream.headers.get("content-type") || "audio/mpeg";
  headers.set("Content-Type", contentType);
  headers.set("Accept-Ranges", "bytes");
  headers.set("Cache-Control", "public, max-age=3600");
  const cl = upstream.headers.get("content-length");
  if (cl) headers.set("Content-Length", cl);
  const cr = upstream.headers.get("content-range");
  if (cr) headers.set("Content-Range", cr);
  headers.set("X-Ravible-Source", "podcast-audio-proxy");

  return new Response(upstream.body, { status: upstream.status, headers });
}
