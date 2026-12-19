import { NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { db, tables } from "@/lib/db";
import { rateLimit, rateLimits } from "@/lib/auth/rate-limit";
import { clientIp, err, json } from "@/lib/http";
import { normalizeSearchText } from "@/lib/search-normalize";
import { slugify } from "@/lib/utils";
import { searchDatabase } from "@/lib/search-work";

/**
 * Live typeahead — one lightweight round trip, no iTunes involvement.
 *
 * The main /api/search endpoint fans out to iTunes across three entities
 * and merges local matches; it's the right shape for a full results page
 * but too heavy to fire on every keystroke. This endpoint hits Postgres
 * only, returns at most 8 mixed suggestions, and completes in ~10-30 ms
 * warm. The client uses it under a 100 ms debounce so a dropdown fills
 * as the user types.
 *
 * Response shape is intentionally flat — the dropdown renders one row
 * per suggestion regardless of kind, so a mix of tracks, artists, and
 * playlists reads as a single ranked list.
 */

export const runtime = "nodejs";

export type Suggest =
  | {
      kind: "song";
      id: string;
      title: string;
      subtitle: string;
      artworkUrl: string | null;
      streamUrl: string;
      previewUrl?: string;
    }
  | { kind: "artist"; id: string; slug: string; title: string; subtitle: string; artworkUrl: string | null }
  | { kind: "playlist"; id: string; title: string; subtitle: string; artworkUrl: string | null };

const MAX_RESULTS = 8;

export async function GET(req: NextRequest) {
  const q = (req.nextUrl.searchParams.get("q") ?? "").trim().slice(0, 60);
  const ip = clientIp(req);
  // Suggestions fire on every keystroke — rate limit high (search bucket)
  // and let per-IP inflight de-dup happen at the browser fetch layer.
  const rl = await rateLimit(`suggest:${ip}`, rateLimits.search.max * 4, rateLimits.search.windowMs);
  if (!rl.ok) return err(429, "rate_limited");

  const norm = normalizeSearchText(q);
  if (norm.length < 2) return json({ query: q, suggestions: [] });

  const like = `${norm}%`;   // prefix — feels snappier for typeahead
  const wildcard = `%${norm}%`;

  const [songs, artists, playlists] = await Promise.all([
    searchDatabase<Suggest[] | null>(() => dbTrackSuggest(like, wildcard, 4), null),
    searchDatabase<Suggest[] | null>(() => dbArtistSuggest(like, wildcard, 3), null),
    searchDatabase<Suggest[] | null>(() => dbPlaylistSuggest(like, wildcard, 3), null),
  ]);
  if (!songs || !artists || !playlists) return err(503, "search_busy");

  const out: Suggest[] = [];
  // Interleave: 1 song, 1 artist, 1 playlist, repeat — a mixed dropdown
  // gives the user the most diverse picks at the top, matching what
  // Spotify's typeahead does.
  const iters = [songs[Symbol.iterator](), artists[Symbol.iterator](), playlists[Symbol.iterator]()];
  let active = iters.length;
  while (active > 0 && out.length < MAX_RESULTS) {
    active = 0;
    for (const it of iters) {
      const next = it.next();
      if (next.done) continue;
      active++;
      out.push(next.value);
      if (out.length >= MAX_RESULTS) break;
    }
  }

  const res = json({ query: q, suggestions: out });
  res.headers.set("Cache-Control", "public, max-age=30, s-maxage=60, stale-while-revalidate=300");
  return res;
}

async function dbTrackSuggest(prefix: string, contains: string, limit: number): Promise<Suggest[]> {
  const norm = prefix.replace(/%$/, ""); // strip trailing % for similarity input
  try {
    const rows = await db.execute<{
      id: string;
      title: string;
      artist: string;
      artwork_url: string | null;
      duration_ms: number;
    }>(sql`
      SELECT id, title, artist, artwork_url, duration_ms
      FROM ${tables.tracks}
      WHERE
        source <> 'tg'
        AND (
        LOWER(TRANSLATE(title, 'يىكةآؤإأئ', 'ییکهاواای')) ILIKE ${contains}
        OR LOWER(TRANSLATE(artist, 'يىكةآؤإأئ', 'ییکهاواای')) ILIKE ${contains}
        OR LOWER(TRANSLATE(title, 'يىكةآؤإأئ', 'ییکهاواای')) % ${norm}
        OR LOWER(TRANSLATE(artist, 'يىكةآؤإأئ', 'ییکهاواای')) % ${norm}
        )
      ORDER BY
        (LOWER(TRANSLATE(title, 'يىكةآؤإأئ', 'ییکهاواای')) LIKE ${prefix}) DESC,
        (LOWER(TRANSLATE(artist, 'يىكةآؤإأئ', 'ییکهاواای')) LIKE ${prefix}) DESC,
        GREATEST(
          word_similarity(${norm}, LOWER(TRANSLATE(title, 'يىكةآؤإأئ', 'ییکهاواای'))),
          word_similarity(${norm}, LOWER(TRANSLATE(artist, 'يىكةآؤإأئ', 'ییکهاواای')))
        ) DESC,
        created_at DESC
      LIMIT ${limit}
    `);
    return rows.map((r) => {
      const query = `${r.title} ${r.artist}`;
      return {
        kind: "song" as const,
        id: r.id,
        title: r.title,
        subtitle: r.artist,
        artworkUrl: r.artwork_url,
        streamUrl:
          `/api/tracks/stream?q=${encodeURIComponent(query)}` +
          `&t=${encodeURIComponent(r.id)}` +
          `&title=${encodeURIComponent(r.title)}` +
          `&artist=${encodeURIComponent(r.artist)}` +
          (r.duration_ms ? `&d=${Math.round(r.duration_ms / 1000)}` : ""),
      };
    });
  } catch (e) {
    console.warn("[/api/search/suggest] tracks failed:", (e as Error).message);
    return [];
  }
}

async function dbArtistSuggest(prefix: string, contains: string, limit: number): Promise<Suggest[]> {
  const norm = prefix.replace(/%$/, "");
  try {
    const rows = await db.execute<{ artist: string; ct: string }>(sql`
      SELECT artist, COUNT(*)::bigint AS ct
      FROM ${tables.tracks}
      WHERE
        source <> 'tg'
        AND (
        LOWER(TRANSLATE(artist, 'يىكةآؤإأئ', 'ییکهاواای')) ILIKE ${contains}
        OR LOWER(TRANSLATE(artist, 'يىكةآؤإأئ', 'ییکهاواای')) % ${norm}
        )
      GROUP BY artist
      ORDER BY
        (LOWER(TRANSLATE(artist, 'يىكةآؤإأئ', 'ییکهاواای')) LIKE ${prefix}) DESC,
        word_similarity(${norm}, LOWER(TRANSLATE(artist, 'يىكةآؤإأئ', 'ییکهاواای'))) DESC,
        ct DESC
      LIMIT ${limit}
    `);
    return rows.map((r) => ({
      kind: "artist" as const,
      id: `artist:${slugify(r.artist)}`,
      slug: slugify(r.artist),
      title: r.artist,
      subtitle: `${Number(r.ct)} track${Number(r.ct) === 1 ? "" : "s"}`,
      artworkUrl: null,
    }));
  } catch (e) {
    console.warn("[/api/search/suggest] artists failed:", (e as Error).message);
    return [];
  }
}

async function dbPlaylistSuggest(prefix: string, contains: string, limit: number): Promise<Suggest[]> {
  try {
    const rows = await db.execute<{
      id: string;
      name: string;
      cover_data: string | null;
      handle: string | null;
      ct: string;
    }>(sql`
      SELECT p.id, p.name, p.cover_data, u.handle,
             (SELECT COUNT(*)::bigint FROM ${tables.playlistTracks} pt WHERE pt.playlist_id = p.id) AS ct
      FROM ${tables.playlists} p
      LEFT JOIN ${tables.users} u ON u.id = p.owner_id
      WHERE p.visibility <> 'private'
        AND (
          LOWER(TRANSLATE(p.name, 'يىكةآؤإأئ', 'ییکهاواای')) ILIKE ${contains}
          OR LOWER(TRANSLATE(p.name, 'يىكةآؤإأئ', 'ییکهاواای')) % ${prefix.replace(/%$/, "")}
        )
      ORDER BY
        (LOWER(TRANSLATE(p.name, 'يىكةآؤإأئ', 'ییکهاواای')) LIKE ${prefix}) DESC,
        word_similarity(${prefix.replace(/%$/, "")}, LOWER(TRANSLATE(p.name, 'يىكةآؤإأئ', 'ییکهاواای'))) DESC,
        p.updated_at DESC
      LIMIT ${limit}
    `);
    return rows.map((r) => ({
      kind: "playlist" as const,
      id: r.id,
      title: r.name,
      subtitle: `${Number(r.ct)} track${Number(r.ct) === 1 ? "" : "s"}${r.handle ? ` · @${r.handle}` : ""}`,
      artworkUrl: r.cover_data,
    }));
  } catch (e) {
    console.warn("[/api/search/suggest] playlists failed:", (e as Error).message);
    return [];
  }
}
