import { NextRequest, NextResponse } from "next/server";
import { redis } from "@/lib/redis";
import { rateLimit, rateLimits } from "@/lib/auth/rate-limit";
import { clientIp } from "@/lib/http";
import { proxyImageUrl } from "@/lib/utils";
import { getXrayDispatcher } from "@/lib/xray-dispatcher";

/**
 * Cover-art fallback lookup.
 *
 * Some tracks arrive here with `artworkUrl` unset — Spotify imports and any
 * ingestion path that doesn't ride the iTunes search response. The client's
 * CoverArt component drops through a three-step fallback on <img> error:
 *   1. the track's own artworkUrl (if any)
 *   2. GET /api/cover?album=<name>&artist=<name>
 *   3. GET /api/cover?artist=<name>
 * A 404 here tells the client to move on to the next fallback (and
 * eventually to the deterministic gradient).
 *
 * We ask iTunes because it is the same catalogue the rest of the search
 * layer uses, its CDN is always reachable from the VPS, and every response
 * carries a legally-embeddable 600x600 cover. Results are cached in Redis
 * for 7 days so repeated failing images on a busy grid don't hammer
 * itunes.apple.com. A negative cache (empty string body) is stored for
 * 6 hours so an obscure artist doesn't get retried on every page render.
 */

export const runtime = "nodejs";

const TTL_HIT_SEC = 7 * 24 * 60 * 60;
const TTL_MISS_SEC = 6 * 60 * 60;
const KEY_PREFIX = "ravible:cover:";
const ITUNES_TIMEOUT_MS = 4_000;

type ItunesResult = {
  wrapperType?: string;
  artistName?: string;
  collectionName?: string;
  artworkUrl100?: string;
  artworkUrl60?: string;
};

function upscale(url: string | undefined): string | undefined {
  if (!url) return undefined;
  // iTunes ships 100x100 by default. Rewrite the size segment for a
  // sharper cover; the CDN serves whatever size we ask for and 600x600 is
  // the largest guaranteed-cached tier.
  return url.replace(/\/(\d+)x\1bb?\.(jpg|png)/i, "/600x600bb.$2");
}

async function lookupItunes(params: {
  artist?: string;
  album?: string;
}): Promise<string | null> {
  const { artist, album } = params;
  if (!artist && !album) return null;
  const term = [album, artist].filter(Boolean).join(" ").trim();
  if (!term) return null;

  // Album takes precedence: `entity=album` returns collection artwork,
  // which is exactly the cover a listener would recognize. Artist-only
  // falls back to `entity=musicArtist` — those responses rarely carry
  // artwork, so we then retry as `entity=song limit=1` and take the
  // most-popular track's cover as a stand-in for the artist.
  const url = new URL("https://itunes.apple.com/search");
  url.searchParams.set("term", term);
  url.searchParams.set("media", "music");
  url.searchParams.set("entity", album ? "album" : "song");
  url.searchParams.set("limit", "1");

  try {
    const res = await fetch(url.toString(), {
      ...(await getXrayDispatcher()),
      signal: AbortSignal.timeout(ITUNES_TIMEOUT_MS),
      headers: { "User-Agent": "Ravible/1.0 (+https://calixam.ir)" },
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { results?: ItunesResult[] };
    const first = json.results?.[0];
    return upscale(first?.artworkUrl100 ?? first?.artworkUrl60) ?? null;
  } catch {
    return null;
  }
}

/**
 * In-process inflight dedup so a page with N identical missing-cover cards
 * fires ONE iTunes lookup, not N. Keyed on the same string the Redis cache
 * uses so the dedup is stable across duplicate URLs. Cleared on settle.
 */
const inflight = new Map<string, Promise<string | null>>();

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const artist = (sp.get("artist") ?? "").trim().slice(0, 120);
  const album = (sp.get("album") ?? "").trim().slice(0, 120);
  if (!artist && !album) {
    return NextResponse.json({ error: "missing_query" }, { status: 400 });
  }

  const ip = clientIp(req);
  const rl = await rateLimit(`cover:${ip}`, rateLimits.cover.max, rateLimits.cover.windowMs);
  if (!rl.ok) {
    return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  }

  const cacheKey =
    KEY_PREFIX +
    (album ? `a:${album.toLowerCase()}|` : "") +
    `r:${artist.toLowerCase()}`;

  // Cache-check first — a hit answers in < 5 ms, no external call.
  if (redis) {
    try {
      const raw = await redis.get(cacheKey);
      if (raw !== null) {
        if (raw === "") {
          return NextResponse.json({ error: "not_found" }, { status: 404 });
        }
        return new Response(null, { status: 302, headers: { Location: proxyImageUrl(raw) ?? raw } });
      }
    } catch {
      /* fall through to a live lookup */
    }
  }

  // Dedup: a grid of duplicate rows on the same page should hit iTunes once.
  let pending = inflight.get(cacheKey);
  if (!pending) {
    pending = lookupItunes({ artist, album }).finally(() => inflight.delete(cacheKey));
    inflight.set(cacheKey, pending);
  }
  const url = await pending;
  // Cache result (positive OR negative) so a busy grid of missing covers
  // doesn't repeat the same lookups.
  if (redis) {
    try {
      await redis.set(cacheKey, url ?? "", "EX", url ? TTL_HIT_SEC : TTL_MISS_SEC);
    } catch {
      /* best-effort */
    }
  }
  if (!url) {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }
  return new Response(null, { status: 302, headers: { Location: proxyImageUrl(url) ?? url } });
}
