import { NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { db, tables } from "@/lib/db";
import { rateLimit, rateLimits } from "@/lib/auth/rate-limit";
import { clientIp, err, json } from "@/lib/http";
import type { Song } from "@/lib/mock-data";

/**
 * A vibe's ordered track list.
 *
 * Selection strategy:
 *   1. Explicit pins (pin_kind='include') come first, in position order.
 *   2. Auto-fill from iTunes across the vibe's `search_terms`. iTunes has
 *      the mood-tagged catalogue we don't; this is the fix for the
 *      "Happy playlist full of sad Iranian ballads" report — happy is a
 *      real genre iTunes tags, our local catalogue is not.
 *   3. Merge with a local pass on the same terms so any track already
 *      in the library shows up too (and is preferred over the iTunes
 *      equivalent so we don't duplicate).
 *   4. Exclude anything with pin_kind='exclude'.
 *
 * Cap at 40 tracks per vibe.
 */

export const runtime = "nodejs";

const MAX_TRACKS = 40;
const ITUNES_PER_TERM = 12;

type ItunesResult = {
  wrapperType?: string;
  kind?: string;
  trackId?: number;
  trackName?: string;
  artistName?: string;
  collectionName?: string;
  trackTimeMillis?: number;
  primaryGenreName?: string;
  artworkUrl100?: string;
  previewUrl?: string;
};

type Row = {
  id: string;
  title: string;
  artist: string;
  album: string | null;
  genre: string | null;
  artwork_url: string | null;
  duration_ms: number;
};

function bumpArtwork(url: string | undefined | null, size = 500): string | undefined {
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

function localToSong(r: Row): Song {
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

async function localBySearchTerms(terms: string[], limit: number): Promise<Row[]> {
  // Any track whose title / artist / genre contains ANY of the term
  // fragments. Cheap ILIKE, no trigram needed here.
  if (terms.length === 0) return [];
  try {
    const clauses = terms.map(
      (t) => sql`(LOWER(title) LIKE ${"%" + t.toLowerCase() + "%"} OR LOWER(artist) LIKE ${"%" + t.toLowerCase() + "%"} OR LOWER(COALESCE(genre,'')) LIKE ${"%" + t.toLowerCase() + "%"})`,
    );
    return await db.execute<Row>(sql`
      SELECT id, title, artist, album, genre, artwork_url, duration_ms
      FROM ${tables.tracks}
      WHERE ${sql.join(clauses, sql` OR `)}
      ORDER BY created_at DESC
      LIMIT ${limit}
    `);
  } catch {
    return [];
  }
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  const ip = clientIp(req);
  const rl = await rateLimit(`vibe:${ip}`, rateLimits.search.max * 2, rateLimits.search.windowMs);
  if (!rl.ok) return err(429, "rate_limited");

  const { slug } = await params;
  const cleanSlug = slug.replace(/[^a-z0-9-]/g, "").slice(0, 64);
  if (!cleanSlug) return err(400, "bad_slug");

  const vibeRows = await db.execute<{
    slug: string;
    title: string;
    subtitle: string;
    icon: string;
    gradient: string;
    search_terms: string;
    image_url: string | null;
  }>(sql`
    SELECT slug, title, subtitle, icon, gradient, search_terms, image_url
    FROM ${tables.vibes}
    WHERE slug = ${cleanSlug} AND visibility = 'public'
    LIMIT 1
  `);
  const vibe = vibeRows[0];
  if (!vibe) return err(404, "not_found");

  const terms = vibe.search_terms.split(",").map((t) => t.trim()).filter(Boolean);

  const [pinnedRows, itunesResults, localRows, excludeRows] = await Promise.all([
    db.execute<Row>(sql`
      SELECT t.id, t.title, t.artist, t.album, t.genre, t.artwork_url, t.duration_ms
      FROM ${tables.vibePins} vp
      JOIN ${tables.tracks} t ON t.id = vp.track_id
      WHERE vp.vibe_slug = ${cleanSlug} AND vp.pin_kind = 'include'
      ORDER BY vp.position, vp.added_at
    `),
    // Fan out iTunes queries in parallel — one per search term.
    Promise.all(terms.map((t) => itunesSearch(t, ITUNES_PER_TERM))).then((lists) =>
      lists.flat(),
    ),
    localBySearchTerms(terms, 20),
    db.execute<{ track_id: string }>(sql`
      SELECT track_id FROM ${tables.vibePins}
      WHERE vibe_slug = ${cleanSlug} AND pin_kind = 'exclude'
    `),
  ]);

  const excluded = new Set(excludeRows.map((r) => r.track_id));
  const seenIds = new Set<string>();
  const seenTA = new Set<string>();
  const out: Song[] = [];
  const push = (s: Song) => {
    if (excluded.has(s.id) || seenIds.has(s.id)) return;
    const ta = `${s.title.toLowerCase().trim()}|${s.artist.toLowerCase().trim()}`;
    if (seenTA.has(ta)) return;
    seenIds.add(s.id);
    seenTA.add(ta);
    out.push(s);
  };

  // 1) Pinned first.
  for (const r of pinnedRows) push(localToSong(r));
  if (out.length >= MAX_TRACKS) return respond(vibe, out);

  // 2) Local matches next (preferred over iTunes duplicates so we don't
  //    shift already-cached tracks off the list).
  for (const r of localRows) push(localToSong(r));
  if (out.length >= MAX_TRACKS) return respond(vibe, out);

  // 3) iTunes fill. Interleave to avoid clumping the same term.
  const perTerm: Song[][] = [];
  for (let i = 0; i < terms.length; i++) perTerm.push([]);
  itunesResults.forEach((r, i) => {
    const s = itunesToSong(r);
    if (s) perTerm[i % Math.max(1, terms.length)].push(s);
  });
  let active = perTerm.length;
  while (active > 0 && out.length < MAX_TRACKS) {
    active = 0;
    for (const bucket of perTerm) {
      const s = bucket.shift();
      if (s) {
        active++;
        push(s);
        if (out.length >= MAX_TRACKS) break;
      }
    }
  }

  return respond(vibe, out);
}

function respond(
  vibe: { slug: string; title: string; subtitle: string; icon: string; gradient: string; image_url: string | null },
  tracks: Song[],
) {
  const res = json({
    vibe: {
      slug: vibe.slug,
      title: vibe.title,
      subtitle: vibe.subtitle,
      icon: vibe.icon,
      gradient: vibe.gradient,
      imageUrl: vibe.image_url,
    },
    tracks,
  });
  res.headers.set("Cache-Control", "public, max-age=120, s-maxage=300, stale-while-revalidate=1800");
  return res;
}
