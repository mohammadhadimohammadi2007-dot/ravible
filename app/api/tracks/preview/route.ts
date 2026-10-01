import { NextRequest, NextResponse } from "next/server";
import { redis } from "@/lib/redis";
import { rateLimit, rateLimits } from "@/lib/auth/rate-limit";
import { clientIp } from "@/lib/http";

/**
 * iTunes preview lookup for tracks that arrived without a `previewUrl`.
 *
 * The audio engine's preview-first playback needs a 30-second preview clip
 * so it can start audio instantly while the real stream resolves in the
 * background. Tracks discovered via iTunes search have `previewUrl` set at
 * creation time; tracks IMPORTED from other platforms (Spotify, manual
 * paste, older seed data) don't. Without a preview those tracks fall
 * straight through to the slow path — 5-6 s cold play — even though iTunes
 * usually has a preview for the same (title, artist) pair.
 *
 * Given a (artist, title) — and optionally an album for a tighter match —
 * this endpoint returns `{ previewUrl }` from iTunes' search API, cached
 * in Redis. Client calls it lazily on track load; a hit is used as the
 * preview-first source, a miss just means we keep the current fallback
 * behaviour.
 */

export const runtime = "nodejs";

const KEY_PREFIX = "ravible:preview:";
const TTL_HIT_SEC = 30 * 24 * 60 * 60;   // 30 days — preview URLs are stable
const TTL_MISS_SEC = 6 * 60 * 60;         // 6 hours — retry unmapped tracks
const ITUNES_TIMEOUT_MS = 4_000;

type ItunesResult = {
  wrapperType?: string;
  kind?: string;
  previewUrl?: string;
  trackName?: string;
  artistName?: string;
  collectionName?: string;
  trackTimeMillis?: number;
};

// Slow to load "distance"? We just want the closest (title, artist) match
// out of the top ~10 results. Score on lowercase substring overlap of
// title tokens against the query title — cheap and good enough at this scale.
function scoreCandidate(cand: ItunesResult, want: { title: string; artist: string }): number {
  const t = (cand.trackName ?? "").toLowerCase();
  const a = (cand.artistName ?? "").toLowerCase();
  const wt = want.title.toLowerCase();
  const wa = want.artist.toLowerCase();
  let score = 0;
  if (t === wt) score += 3;
  else if (t.includes(wt) || wt.includes(t)) score += 2;
  if (a === wa) score += 3;
  else if (a.includes(wa) || wa.includes(a)) score += 2;
  return score;
}

async function lookupItunes(params: {
  title: string;
  artist: string;
  album?: string;
}): Promise<string | null> {
  const term = [params.title, params.artist].filter(Boolean).join(" ").trim();
  if (!term) return null;
  const url = new URL("https://itunes.apple.com/search");
  url.searchParams.set("term", term);
  url.searchParams.set("media", "music");
  url.searchParams.set("entity", "song");
  url.searchParams.set("limit", "10");
  try {
    const res = await fetch(url.toString(), {
      signal: AbortSignal.timeout(ITUNES_TIMEOUT_MS),
      headers: { "User-Agent": "Ravible/1.0 (+https://calixam.ir)" },
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { results?: ItunesResult[] };
    const results = (json.results ?? []).filter((r) => !!r.previewUrl);
    if (results.length === 0) return null;
    // Rank by score, tie-break by first (iTunes ranks by relevance already).
    results.sort((a, b) => scoreCandidate(b, params) - scoreCandidate(a, params));
    return results[0].previewUrl ?? null;
  } catch {
    return null;
  }
}

const inflight = new Map<string, Promise<string | null>>();

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const title = (sp.get("title") ?? "").trim().slice(0, 200);
  const artist = (sp.get("artist") ?? "").trim().slice(0, 200);
  const album = (sp.get("album") ?? "").trim().slice(0, 200) || undefined;
  if (!title || !artist) {
    return NextResponse.json({ error: "missing_query" }, { status: 400 });
  }

  const ip = clientIp(req);
  const rl = await rateLimit(`preview:${ip}`, rateLimits.cover.max, rateLimits.cover.windowMs);
  if (!rl.ok) {
    return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  }

  const cacheKey = KEY_PREFIX + `${artist.toLowerCase()}|${title.toLowerCase()}`;
  if (redis) {
    try {
      const raw = await redis.get(cacheKey);
      if (raw !== null) {
        if (raw === "") return NextResponse.json({ previewUrl: null }, { status: 404 });
        return NextResponse.json({ previewUrl: raw });
      }
    } catch {
      /* fall through */
    }
  }

  let pending = inflight.get(cacheKey);
  if (!pending) {
    pending = lookupItunes({ title, artist, album }).finally(() => inflight.delete(cacheKey));
    inflight.set(cacheKey, pending);
  }
  const previewUrl = await pending;

  if (redis) {
    try {
      await redis.set(cacheKey, previewUrl ?? "", "EX", previewUrl ? TTL_HIT_SEC : TTL_MISS_SEC);
    } catch {
      /* best-effort */
    }
  }
  if (!previewUrl) return NextResponse.json({ previewUrl: null }, { status: 404 });
  return NextResponse.json({ previewUrl });
}
