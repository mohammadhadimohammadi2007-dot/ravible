import { NextRequest } from "next/server";
import { PassThrough, Readable } from "node:stream";
import { createReadStream, existsSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import os from "node:os";
import { redis } from "@/lib/redis";
import { getPersistedMatch } from "@/lib/track-match-store";
import { resolveInnertubePlayer } from "@/lib/yt-innertube-player";
import { getXrayDispatcher } from "@/lib/xray-dispatcher";
import { err } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

/**
 * Innertube-backed instant-play preview.
 *
 * The audio engine's preview-first playback wants a source that starts
 * within a few hundred ms so the listener never hears silence between
 * clicking play and the first note. iTunes' `previewUrl` gives us that
 * latency but has two problems:
 *   1. Some tracks' iTunes previews start mid-song (labels curate the
 *      preview to open on the chorus), so the swap at 30 s misaligns.
 *   2. Imported tracks (Spotify) don't have an iTunes preview at all.
 *
 * This endpoint solves both by streaming the FIRST ~512 KB of the same
 * YouTube upload the real stream uses — via Innertube's IOS `player`
 * endpoint, which returns a pre-signed URL that first-bytes in 200-500 ms
 * (~5× faster than the yt-dlp cold-spawn path the classic route runs).
 * The client gets audio-from-second-0 in under a second, and when it
 * swaps to `/api/tracks/stream` at second 30 the two are frame-aligned
 * because they're the same source.
 *
 * IOS Innertube URLs are byte-window-capped at ~512 KB per URL, which is
 * exactly enough for ~30 s of audio at 96 kbps — a hard match to what the
 * client needs. Anything past that is served by the classic stream endpoint
 * after the swap. If Innertube fails (rate limit, playability, network),
 * we 503 and the client falls back to its existing preview options.
 *
 * The route intentionally does NO caching of the Innertube URL. IOS URLs
 * are short-lived and per-request; the whole point is that ~500 ms of
 * "resolve fresh, stream through" beats every alternative.
 */

const CHUNK_SIZE = 524_288; // 512 KB — the observed IOS per-URL cap.
const REDIS_MATCH_PREFIX = "ravible:match:";
const FETCH_TIMEOUT_MS = 10_000;

// Must match constants in app/api/tracks/stream/route.ts.
const CACHE_DIR = process.env.TANDEM_TRACK_CACHE || path.join(os.tmpdir(), "ravible-tracks");
type Quality = "low" | "high" | "auto";
function hashKey(query: string, q: Quality): string {
  return createHash("sha256").update(`${q}|${query.toLowerCase().trim()}`).digest("hex").slice(0, 32);
}
function diskCachePathFor(query: string, q: Quality): string {
  return path.join(CACHE_DIR, `${hashKey(query, q)}.m4a`);
}

// Short-lived cache of Innertube-resolved URLs. IOS URLs are short-lived so
// the TTL stays well under their signature validity, but 60 s is enough for
// a burst of listeners hitting the same fresh track to share one resolve.
const REDIS_INNERTUBE_URL_PREFIX = "ravible:preview-fast:url:";
const INNERTUBE_URL_TTL_SEC = 60;
type CachedInnertubeUrl = { url: string; mime: string; at: number };

type MatchLite = {
  videoId: string;
  introOffsetMs?: number | null;
};

async function readMatch(trackId: string): Promise<MatchLite | null> {
  if (!trackId) return null;
  if (redis) {
    try {
      const raw = await redis.get(REDIS_MATCH_PREFIX + trackId);
      if (raw) {
        const e = JSON.parse(raw) as { videoId?: string; introOffsetMs?: number | null };
        if (e.videoId) return { videoId: e.videoId, introOffsetMs: e.introOffsetMs ?? null };
      }
    } catch {
      /* fall through */
    }
  }
  const p = await getPersistedMatch(trackId);
  if (!p) return null;
  return { videoId: p.videoId, introOffsetMs: p.introOffsetMs };
}

export async function GET(req: NextRequest) {
  const t0 = performance.now();
  const sp = req.nextUrl.searchParams;
  const trackId = (sp.get("t") ?? "").trim().slice(0, 80);
  const title = (sp.get("title") ?? "").trim().slice(0, 200);
  const artist = (sp.get("artist") ?? "").trim().slice(0, 200);
  const rawQuality = (sp.get("q") ?? sp.get("quality") ?? "high").toLowerCase();
  const quality: Quality =
    rawQuality === "low" || rawQuality === "auto" ? (rawQuality as Quality) : "high";
  if (!trackId) return err(400, "missing_track_id");

  const match = await readMatch(trackId);
  if (!match) {
    // No cached match yet — the classic stream endpoint has to run its
    // full ladder first (which writes the match). Until then this fast
    // path has nothing to work with; the client falls back cleanly.
    return err(404, "no_match");
  }

  // ── Fast path A: disk-cache. If the classic stream endpoint has
  // committed the full audio to disk (any previous play of this
  // (query, quality)), we can serve the first 512 KB from that file at
  // ~5 ms first byte, skipping every network hop below.
  if (title && artist) {
    const query = `${title} ${artist}`;
    for (const q of [quality, "high" as Quality, "low" as Quality]) {
      const p = diskCachePathFor(query, q);
      if (existsSync(p)) {
        const st = statSync(p);
        if (st.size > 0) {
          const end = Math.min(CHUNK_SIZE - 1, st.size - 1);
          const stream = createReadStream(p, { start: 0, end });
          const headers = new Headers({
            "Content-Type": "audio/mp4",
            "Cache-Control": "no-store",
            "Accept-Ranges": "none",
            "X-Ravible-Source": "preview-fast:disk",
          });
          if (match.introOffsetMs != null) {
            headers.set("X-Ravible-Intro-Offset-Ms", String(match.introOffsetMs));
          }
          console.log(
            `[preview-fast] ${trackId} disk hit (${q}) ${(performance.now() - t0).toFixed(0)}ms`,
          );
          return new Response(Readable.toWeb(stream) as ReadableStream, {
            status: 200,
            headers,
          });
        }
      }
    }
  }

  // ── Fast path B: cached Innertube URL. A recent resolve (within 60 s)
  // for the same videoId can be reused — saves the 200-500 ms round trip
  // to youtubei.googleapis.com through xray.
  let resolved: { url: string; mime: string } | null = null;
  if (redis) {
    try {
      const raw = await redis.get(REDIS_INNERTUBE_URL_PREFIX + match.videoId);
      if (raw) {
        const c = JSON.parse(raw) as CachedInnertubeUrl;
        if (Date.now() - c.at <= INNERTUBE_URL_TTL_SEC * 1000) {
          resolved = { url: c.url, mime: c.mime };
        }
      }
    } catch {
      /* fall through to a live resolve */
    }
  }

  if (!resolved) {
    try {
      // Force "low" so the smaller-bitrate audio track lets 30 s of audio
      // fit inside the 512 KB window; a "high" audio format packs less time
      // into the same byte budget and would run dry before the swap.
      const r = await resolveInnertubePlayer(match.videoId, "low");
      resolved = { url: r.url, mime: r.mime };
      if (redis) {
        redis
          .set(
            REDIS_INNERTUBE_URL_PREFIX + match.videoId,
            JSON.stringify({ url: r.url, mime: r.mime, at: Date.now() } satisfies CachedInnertubeUrl),
            "EX",
            INNERTUBE_URL_TTL_SEC,
          )
          .catch(() => 0);
      }
    } catch (e) {
      console.warn(`[/api/tracks/preview-fast] "${trackId}" innertube failed: ${(e as Error).message}`);
      return err(503, "innertube_failed");
    }
  }

  // Range fetch the IOS window. `bytes=0-CHUNK_SIZE-1` guarantees the CDN
  // answers 206; a naked GET on an IOS URL frequently 403s.
  const dispatcher = await getXrayDispatcher();
  let upstream: Response;
  try {
    upstream = await fetch(resolved.url, {
      headers: { Range: `bytes=0-${CHUNK_SIZE - 1}` },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      ...(dispatcher ?? {}),
    });
  } catch (e) {
    console.warn(`[/api/tracks/preview-fast] "${trackId}" upstream fetch failed: ${(e as Error).message}`);
    return err(502, "upstream_fetch_failed");
  }
  if ((upstream.status !== 200 && upstream.status !== 206) || !upstream.body) {
    console.warn(`[/api/tracks/preview-fast] "${trackId}" upstream status ${upstream.status}`);
    return err(502, `upstream_status_${upstream.status}`);
  }

  const clientPass = new PassThrough();
  const ac = new AbortController();
  clientPass.on("close", () => ac.abort());

  (async () => {
    const reader = upstream.body!.getReader();
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if (ac.signal.aborted) break;
        const chunk = Buffer.from(value);
        if (!clientPass.write(chunk)) {
          await new Promise<void>((r) => clientPass.once("drain", r));
        }
      }
    } catch (e) {
      console.warn(`[/api/tracks/preview-fast] "${trackId}" drain error: ${(e as Error).message}`);
    } finally {
      reader.releaseLock();
      if (!clientPass.destroyed) clientPass.end();
    }
  })();

  const dt = Math.round(performance.now() - t0);
  console.log(
    `[preview-fast] ${trackId} vid=${match.videoId} intro=${match.introOffsetMs ?? "?"}ms resolve+first=${dt}ms`,
  );

  const headers = new Headers({
    "Content-Type": resolved.mime,
    "Cache-Control": "no-store",
    "Accept-Ranges": "none",
    "X-Ravible-Source": "preview-fast:innertube",
  });
  if (match.introOffsetMs != null) {
    headers.set("X-Ravible-Intro-Offset-Ms", String(match.introOffsetMs));
  }
  return new Response(Readable.toWeb(clientPass) as ReadableStream, {
    status: 200,
    headers,
  });
}
