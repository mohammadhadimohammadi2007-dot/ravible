import { NextRequest } from "next/server";
import { createHash } from "node:crypto";
import { existsSync, statSync, createReadStream } from "node:fs";
import { promises as fs } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { rateLimit, rateLimits } from "@/lib/auth/rate-limit";
import { clientIp, err } from "@/lib/http";
import { getXrayDispatcher } from "@/lib/xray-dispatcher";

/**
 * Image proxy with disk cache.
 *
 * Vibe covers pull from Unsplash. When the browser hotlinks Unsplash's
 * CDN directly from an Iranian ISP the request often hangs or gets
 * outright blocked, so tiles render as gradient-only. This route fetches
 * the source URL through the same xray dispatcher the audio path uses,
 * writes the bytes to disk once, and streams from local on every
 * subsequent request. First hit ~500-2000 ms; every hit after that is
 * a plain file read at ~5 ms.
 *
 * Only whitelisted upstream hosts are allowed so this can't be used as
 * an open proxy. Add more hosts to `ALLOWED_HOSTS` when new image
 * sources come in.
 */

export const runtime = "nodejs";

const CACHE_DIR = process.env.TANDEM_IMAGE_CACHE || "/data/audio-cache/images";
const ALLOWED_HOSTS = new Set([
  "images.unsplash.com",
  "images.pexels.com",
  "upload.wikimedia.org",
  "i.pinimg.com",
  "picsum.photos",
]);
const MAX_BYTES = 5 * 1024 * 1024; // 5 MB
const FETCH_TIMEOUT_MS = 15_000;

function hashUrl(url: string): string {
  return createHash("sha256").update(url).digest("hex").slice(0, 32);
}

function extFromContentType(ct: string): string {
  const c = ct.toLowerCase();
  if (c.includes("jpeg") || c.includes("jpg")) return "jpg";
  if (c.includes("png")) return "png";
  if (c.includes("webp")) return "webp";
  if (c.includes("gif")) return "gif";
  return "bin";
}

async function ensureDir() {
  await fs.mkdir(CACHE_DIR, { recursive: true }).catch(() => {});
}

function findCachedFile(hash: string): string | null {
  // The extension is decided at write time from Content-Type. To read back
  // we probe the small set of extensions we ever write.
  for (const ext of ["jpg", "png", "webp", "gif", "bin"]) {
    const p = path.join(CACHE_DIR, `${hash}.${ext}`);
    if (existsSync(p)) {
      const st = statSync(p);
      if (st.size > 0) return p;
    }
  }
  return null;
}

function contentTypeFor(p: string): string {
  const ext = p.split(".").pop();
  if (ext === "jpg") return "image/jpeg";
  if (ext === "png") return "image/png";
  if (ext === "webp") return "image/webp";
  if (ext === "gif") return "image/gif";
  return "application/octet-stream";
}

export async function GET(req: NextRequest) {
  const ip = clientIp(req);
  const rl = await rateLimit(`imgproxy:${ip}`, rateLimits.cover.max, rateLimits.cover.windowMs);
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
  if (!ALLOWED_HOSTS.has(parsed.host)) return err(403, "host_not_allowed");

  await ensureDir();
  const hash = hashUrl(src);

  // Cache hit — stream from disk.
  const cached = findCachedFile(hash);
  if (cached) {
    const stat = statSync(cached);
    const stream = createReadStream(cached);
    return new Response(Readable.toWeb(stream) as ReadableStream, {
      status: 200,
      headers: {
        "Content-Type": contentTypeFor(cached),
        "Content-Length": String(stat.size),
        "Cache-Control": "public, max-age=2592000, immutable",
        "X-Ravible-Source": "image-proxy:disk",
      },
    });
  }

  // Cold — fetch upstream through xray, write to disk, then serve.
  const dispatcher = await getXrayDispatcher();
  let res: Response;
  try {
    res = await fetch(src, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; RavibleImageProxy/1.0)",
        Accept: "image/*",
      },
      ...(dispatcher ?? {}),
    });
  } catch (e) {
    console.warn(`[image-proxy] fetch failed ${src}: ${(e as Error).message}`);
    return err(502, "upstream_unreachable");
  }
  if (!res.ok) {
    return err(502, `upstream_${res.status}`);
  }
  const ct = res.headers.get("content-type") ?? "image/jpeg";
  const ext = extFromContentType(ct);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length === 0) return err(502, "empty_body");
  if (buf.length > MAX_BYTES) return err(502, "too_large");
  const out = path.join(CACHE_DIR, `${hash}.${ext}`);
  try {
    await fs.writeFile(out, buf);
  } catch (e) {
    console.warn(`[image-proxy] disk write failed for ${src}: ${(e as Error).message}`);
    // Serve anyway — no cache next time but the user gets the image now.
  }
  return new Response(buf, {
    status: 200,
    headers: {
      "Content-Type": ct,
      "Content-Length": String(buf.length),
      "Cache-Control": "public, max-age=2592000, immutable",
      "X-Ravible-Source": "image-proxy:fresh",
    },
  });
}
