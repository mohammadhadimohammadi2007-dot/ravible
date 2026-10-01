import { NextRequest } from "next/server";
import { redis } from "@/lib/redis";
import { rateLimit, rateLimits } from "@/lib/auth/rate-limit";
import { clientIp, err, json } from "@/lib/http";
import { getCollection } from "@/lib/collections";
import type { Song } from "@/lib/mock-data";

/**
 * A featured collection's tracklist, resolved live.
 *
 * The collection itself is a static definition (see lib/collections.ts) with
 * no database rows. We fan one iTunes search out per `term` — the headline
 * artist plus similar acts — interleave the results so no single artist
 * dominates the top, de-dupe, and cap the list. This is the same engine the
 * Vibes route uses; iTunes is the catalogue we lean on because its CDN is
 * reachable from the VPS and every hit carries an embeddable cover + preview.
 *
 * The assembled list is cached in Redis for 6 hours so a busy shelf doesn't
 * re-query iTunes on every open. Playback still resolves the real stream on
 * click via /api/tracks/stream (yt-dlp → Audius → SoundCloud).
 */

export const runtime = "nodejs";

const MAX_TRACKS = 40;
const ITUNES_PER_TERM = 12;
const CACHE_TTL_SEC = 6 * 60 * 60;
const CACHE_PREFIX = "ravible:collection:";

type ItunesResult = {
  trackId?: number;
  trackName?: string;
  artistName?: string;
  collectionName?: string;
  trackTimeMillis?: number;
  primaryGenreName?: string;
  artworkUrl100?: string;
  previewUrl?: string;
};

function bumpArtwork(url: string | undefined | null, size = 300): string | undefined {
  if (!url) return undefined;
  return url.replace(/\/(\d+)x\1bb?\.(jpg|png|jpeg)/i, `/${size}x${size}bb.$2`);
}

function itunesToSong(r: ItunesResult): Song | null {
  if (!r.trackId || !r.trackName || !r.artistName) return null;
  const trackId = `itunes:${r.trackId}`;
  const query = `${r.trackName} ${r.artistName}`;
  const fullDuration = r.trackTimeMillis ? Math.round(r.trackTimeMillis / 1000) : 0;
  return {
    id: trackId,
    title: r.trackName,
    artist: r.artistName,
    album: r.collectionName ?? "Single",
    durationSec: fullDuration,
    genre: r.primaryGenreName ?? "Music",
    artworkUrl: bumpArtwork(r.artworkUrl100, 300),
    previewUrl: r.previewUrl,
    streamUrl:
      `/api/tracks/stream?q=${encodeURIComponent(query)}` +
      `&t=${encodeURIComponent(trackId)}` +
      `&title=${encodeURIComponent(r.trackName)}` +
      `&artist=${encodeURIComponent(r.artistName)}` +
      (fullDuration ? `&d=${fullDuration}` : ""),
  };
}

async function itunesSearch(term: string, limit: number): Promise<ItunesResult[]> {
  const url = new URL("https://itunes.apple.com/search");
  url.searchParams.set("term", term);
  url.searchParams.set("media", "music");
  url.searchParams.set("entity", "song");
  url.searchParams.set("limit", String(limit));
  try {
    const res = await fetch(url.toString(), {
      signal: AbortSignal.timeout(5_000),
      headers: { Accept: "application/json", "User-Agent": "Ravible/1.0" },
    });
    if (!res.ok) return [];
    const body = (await res.json()) as { results?: ItunesResult[] };
    return body.results ?? [];
  } catch {
    return [];
  }
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ slug: string }> },
) {
  const ip = clientIp(req);
  const rl = await rateLimit(
    `collection:${ip}`,
    rateLimits.search.max * 2,
    rateLimits.search.windowMs,
  );
  if (!rl.ok) return err(429, "rate_limited");

  const { slug } = await params;
  const cleanSlug = slug.replace(/[^a-z0-9-]/g, "").slice(0, 64);
  const collection = getCollection(cleanSlug);
  if (!collection) return err(404, "not_found");

  const meta = {
    slug: collection.slug,
    title: collection.title,
    subtitle: collection.subtitle,
    gradient: collection.gradient,
    icon: collection.icon,
  };

  // Cache hit — return the previously assembled tracklist. `redis` is null
  // when REDIS_URL isn't set, so guard it (same shape as /api/cover).
  if (redis) {
    try {
      const cached = await redis.get(`${CACHE_PREFIX}${cleanSlug}`);
      if (cached) {
        const tracks = JSON.parse(cached) as Song[];
        if (Array.isArray(tracks) && tracks.length > 0) {
          return json({ collection: meta, tracks });
        }
      }
    } catch {
      // Redis unavailable — fall through and resolve fresh.
    }
  }

  const lists = await Promise.all(
    collection.terms.map((t) => itunesSearch(t, ITUNES_PER_TERM)),
  );

  // Interleave per-term buckets so no single artist clumps at the top.
  const perTerm = collection.terms.map(() => [] as Song[]);
  lists.forEach((results, termIdx) => {
    for (const r of results) {
      const s = itunesToSong(r);
      if (s) perTerm[termIdx].push(s);
    }
  });

  const seenIds = new Set<string>();
  const seenTA = new Set<string>();
  const tracks: Song[] = [];
  const push = (s: Song) => {
    if (seenIds.has(s.id)) return;
    const ta = `${s.title.toLowerCase().trim()}|${s.artist.toLowerCase().trim()}`;
    if (seenTA.has(ta)) return;
    seenIds.add(s.id);
    seenTA.add(ta);
    tracks.push(s);
  };

  let active = perTerm.length;
  while (active > 0 && tracks.length < MAX_TRACKS) {
    active = 0;
    for (const bucket of perTerm) {
      const s = bucket.shift();
      if (s) {
        active++;
        push(s);
        if (tracks.length >= MAX_TRACKS) break;
      }
    }
  }

  if (tracks.length > 0 && redis) {
    try {
      await redis.set(
        `${CACHE_PREFIX}${cleanSlug}`,
        JSON.stringify(tracks),
        "EX",
        CACHE_TTL_SEC,
      );
    } catch {
      // Best-effort cache; ignore write failures.
    }
  }

  return json({ collection: meta, tracks });
}
