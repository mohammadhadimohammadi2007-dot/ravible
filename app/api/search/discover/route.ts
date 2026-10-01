import { NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { db, tables } from "@/lib/db";
import { rateLimit, rateLimits } from "@/lib/auth/rate-limit";
import { clientIp, err, json } from "@/lib/http";
import { currentUser } from "@/lib/auth/user";
import type { Song } from "@/lib/mock-data";

/**
 * Empty-state fill for the search page.
 *
 * When the search input is empty the user is either looking for something
 * they don't have a query for OR they're in the "give me something to
 * play" mood — the browse tiles alone are a weak answer. This endpoint
 * powers two rows above the tiles:
 *   • Recently played — signed-in users see their own recent likes (a
 *     stand-in until a proper play_events table lands)
 *   • Trending — the last-30-days-most-liked catalog tracks (same for
 *     everyone; a global signal that says "what's actually moving")
 *
 * Returns an empty list per section if there's no data yet — the client
 * hides the section rather than showing an awkward stub.
 */

export const runtime = "nodejs";

type DiscoverRow = {
  id: string;
  title: string;
  artist: string;
  album: string | null;
  genre: string | null;
  artwork_url: string | null;
  duration_ms: number;
};

function toSong(r: DiscoverRow): Song {
  const query = `${r.title} ${r.artist}`;
  return {
    id: r.id,
    title: r.title,
    artist: r.artist,
    album: r.album ?? "Single",
    durationSec: r.duration_ms ? Math.round(r.duration_ms / 1000) : 0,
    genre: r.genre ?? "Music",
    artworkUrl: r.artwork_url ?? undefined,
    previewUrl: undefined,
    streamUrl:
      `/api/tracks/stream?q=${encodeURIComponent(query)}` +
      `&t=${encodeURIComponent(r.id)}` +
      `&title=${encodeURIComponent(r.title)}` +
      `&artist=${encodeURIComponent(r.artist)}` +
      (r.duration_ms ? `&d=${Math.round(r.duration_ms / 1000)}` : ""),
  };
}

export async function GET(req: NextRequest) {
  const ip = clientIp(req);
  const rl = await rateLimit(`discover:${ip}`, rateLimits.search.max, rateLimits.search.windowMs);
  if (!rl.ok) return err(429, "rate_limited");

  const user = await currentUser().catch(() => null);

  const [recent, trending] = await Promise.all([
    user ? fetchRecent(user.id) : Promise.resolve([]),
    fetchTrending(),
  ]);

  const res = json({
    recent: recent.map(toSong),
    trending: trending.map(toSong),
  });
  // Personal recent must never be cached at the edge (per-user). Trending
  // is fine to cache; the mixed response leans conservative: same rules
  // as a personal endpoint, and the client can hit the trending piece via
  // a public route later if we care.
  res.headers.set("Cache-Control", "private, max-age=30");
  return res;
}

async function fetchRecent(userId: string): Promise<DiscoverRow[]> {
  try {
    return await db.execute<DiscoverRow>(sql`
      SELECT t.id, t.title, t.artist, t.album, t.genre, t.artwork_url, t.duration_ms
      FROM ${tables.likes} l
      JOIN ${tables.tracks} t ON t.id = l.track_id
      WHERE l.user_id = ${userId}
      ORDER BY l.created_at DESC
      LIMIT 8
    `);
  } catch (e) {
    console.warn("[/api/search/discover] recent failed:", (e as Error).message);
    return [];
  }
}

async function fetchTrending(): Promise<DiscoverRow[]> {
  try {
    // Tracks with the most likes in the last 30 days. When the catalog is
    // young the "last 30 days" window will underfire, so we also include
    // any track with a like ever, weighted by recency.
    return await db.execute<DiscoverRow>(sql`
      SELECT t.id, t.title, t.artist, t.album, t.genre, t.artwork_url, t.duration_ms
      FROM ${tables.tracks} t
      LEFT JOIN LATERAL (
        SELECT COUNT(*)::bigint AS recent_likes
        FROM ${tables.likes} l
        WHERE l.track_id = t.id AND l.created_at > NOW() - INTERVAL '30 days'
      ) l30 ON TRUE
      LEFT JOIN LATERAL (
        SELECT COUNT(*)::bigint AS all_likes
        FROM ${tables.likes} l2
        WHERE l2.track_id = t.id
      ) lall ON TRUE
      ORDER BY l30.recent_likes DESC NULLS LAST, lall.all_likes DESC NULLS LAST, t.created_at DESC
      LIMIT 10
    `);
  } catch (e) {
    console.warn("[/api/search/discover] trending failed:", (e as Error).message);
    return [];
  }
}
