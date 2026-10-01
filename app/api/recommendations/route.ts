import type { NextRequest } from "next/server";
import { redis } from "@/lib/redis";
import { currentUser } from "@/lib/auth/user";
import { rateLimit } from "@/lib/auth/rate-limit";
import { clientIp, err } from "@/lib/http";
import {
  recommendFor,
  recommendForLiked,
  recommendForPlaylist,
  recommendForTrack,
  popularFallback,
} from "@/lib/recommend";
import type { Song } from "@/lib/mock-data";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/recommendations
 *
 * Three contexts, chosen by query param:
 *
 *   (none)           home shelf, seeded from everything the listener engages with
 *   ?playlist=<id>   seeded from that playlist's own artists
 *   ?source=liked    seeded from liked artists
 *
 * Plus two controls the shelves use:
 *
 *   ?rotate=<n>   walk further down each artist's neighbour list, so a page
 *                 refresh or a swapped-out card gives something new rather
 *                 than the same set reshuffled
 *   ?exclude=…    newline-separated `title|artist` keys to leave out — what
 *                 the shelf has already handed over this session
 *
 * A cold build makes several upstream round trips per seed, so results are
 * cached per context. `rotate` is part of the cache key: a refresh asking for
 * a different slice must not be answered from the previous slice's entry.
 */

const TTL_MS = 30 * 60 * 1000;
const PREFIX = "ravible:recs:";

function parseExclude(raw: string | null): string[] {
  if (!raw) return [];
  return raw
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 200);
}

export async function GET(req: NextRequest) {
  const user = await currentUser().catch(() => null);
  const q = req.nextUrl.searchParams;
  const playlistId = q.get("playlist");
  const source = q.get("source");
  // Endless-radio seed: the artist of the track playing right now. When set,
  // suggestions are seeded from it so autoplay keeps a coherent station going
  // instead of stopping when the queue empties.
  const seedArtist = (q.get("seedArtist") ?? "").trim().slice(0, 200) || null;
  const rotate = Math.max(0, Math.min(50, Number(q.get("rotate") ?? 0) || 0));
  const limit = Math.max(1, Math.min(24, Number(q.get("limit") ?? 12) || 12));
  const exclude = parseExclude(q.get("exclude"));

  const rl = await rateLimit(
    user ? `recs:u:${user.id}` : `recs:ip:${clientIp(req)}`,
    30,
    60_000,
  );
  if (!rl.ok) return err(429, "rate_limited");

  if (!user) {
    const songs = await popularFallback(limit);
    return Response.json({ songs, personalised: false });
  }

  // Anything carrying caller-supplied exclusions is inherently one-shot —
  // caching it would serve another caller a list shaped by someone else's
  // "already added these" set.
  const cacheable = exclude.length === 0;
  const key =
    PREFIX +
    (playlistId
      ? `pl:${playlistId}`
      : source === "liked"
        ? `liked:${user.id}`
        : seedArtist
          ? `seed:${seedArtist.toLowerCase()}`
          : `home:${user.id}`) +
    `:r${rotate}:l${limit}`;

  if (cacheable && redis) {
    try {
      const raw = await redis.get(key);
      if (raw) {
        return Response.json(
          { songs: JSON.parse(raw) as Song[], personalised: true },
          { headers: { "X-Ravible-Recs": "cache" } },
        );
      }
    } catch {
      /* fall through to a fresh build */
    }
  }

  let songs: Song[] = [];
  try {
    if (playlistId) {
      songs = await recommendForPlaylist(playlistId, limit, rotate, exclude);
    } else if (source === "liked") {
      songs = await recommendForLiked(user.id, limit, rotate, exclude);
    } else if (seedArtist) {
      songs = await recommendForTrack(seedArtist, limit, rotate, exclude);
      // A dead-end seed (obscure artist with no Deezer neighbours) must not
      // stall the station — fall back to the listener's own taste, and the
      // popularFallback below catches the case where that is empty too.
      if (songs.length === 0) songs = await recommendFor(user.id, limit, rotate);
    } else {
      songs = await recommendFor(user.id, limit, rotate);
    }
  } catch (e) {
    console.warn("[/api/recommendations] build failed:", (e as Error).message);
  }

  const personalised = songs.length > 0;
  // An empty playlist shelf is honest — do not pad it with unrelated popular
  // tracks, which would read as "recommended for this playlist" and be wrong.
  if (!personalised && !playlistId) songs = await popularFallback(limit);

  if (cacheable && personalised && redis) {
    try {
      await redis.set(key, JSON.stringify(songs), "PX", TTL_MS);
    } catch {
      /* best effort */
    }
  }

  return Response.json(
    { songs, personalised },
    { headers: { "X-Ravible-Recs": "live" } },
  );
}
