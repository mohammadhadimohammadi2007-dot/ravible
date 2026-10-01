import { NextRequest } from "next/server";
import { rateLimit, rateLimits } from "@/lib/auth/rate-limit";
import { clientIp, err, json } from "@/lib/http";
import { slugify } from "@/lib/utils";
import type { Song } from "@/lib/mock-data";
import { db, tables } from "@/lib/db";
import { and, eq, ilike, or, sql } from "drizzle-orm";
import { normalizeSearchText } from "@/lib/search-normalize";
import { currentUser } from "@/lib/auth/user";
import { buildStreamUrl } from "@/lib/stream-url";
import { proxyJson } from "@/lib/proxy-fetch";

/**
 * Spotify-shaped search — one request per query, several parallel iTunes
 * calls under the hood, and a single flat response the search page can
 * render in its "Top result / Songs / Artists / Albums" grid.
 *
 *   GET /api/search?q=aerosmith&type=all|songs|artists|albums
 *
 *   { topResult, songs[], artists[], albums[], query, source }
 *
 * The `topResult` is a heuristic pick — an exact-name artist match beats
 * everything, then an exact-title album, then the top song. This mirrors
 * the "Top result" tile Spotify puts on the left of a search page.
 *
 * Response is cached at the edge with a short TTL so back-to-back
 * keystrokes on the same debounced term don't re-hit iTunes.
 */

type ItSong = {
  wrapperType?: "track";
  kind?: string;
  trackId?: number;
  trackName?: string;
  artistId?: number;
  artistName?: string;
  collectionId?: number;
  collectionName?: string;
  primaryGenreName?: string;
  trackTimeMillis?: number;
  artworkUrl100?: string;
  previewUrl?: string;
};
type ItAlbum = {
  wrapperType?: "collection";
  collectionId?: number;
  collectionName?: string;
  artistId?: number;
  artistName?: string;
  artworkUrl100?: string;
  primaryGenreName?: string;
  releaseDate?: string;
  trackCount?: number;
};
type ItArtist = {
  wrapperType?: "artist";
  artistId?: number;
  artistName?: string;
  primaryGenreName?: string;
};

export type SearchArtist = {
  id: string;
  slug: string;
  name: string;
  genre: string | null;
  image: string | null;
};
export type SearchAlbum = {
  id: string;
  title: string;
  artist: string;
  artistSlug: string;
  coverUrl: string | null;
  year: string | null;
};
export type LyricMatch = {
  song: Song;
  snippet: string;
};

export type SearchPlaylist = {
  id: string;
  slug: string;
  title: string;
  ownerHandle: string | null;
  coverUrl: string | null;
  trackCount: number;
};

export type SearchTopResult =
  | { kind: "artist"; artist: SearchArtist }
  | { kind: "album"; album: SearchAlbum }
  | { kind: "song"; song: Song }
  | { kind: "playlist"; playlist: SearchPlaylist }
  | null;

function bumpArtwork(url: string | undefined | null, size = 500): string | null {
  if (!url) return null;
  return url.replace(/\/(\d+)x\1(bb)?(-\d+)?\.(jpg|png|jpeg)/i, `/${size}x${size}bb.$4`);
}

function toSong(r: ItSong): Song | null {
  if (!r.previewUrl || !r.trackId || !r.trackName || !r.artistName) return null;
  return {
    id: `itunes:${r.trackId}`,
    title: r.trackName,
    artist: r.artistName,
    album: r.collectionName ?? "Single",
    durationSec: r.trackTimeMillis ? Math.round(r.trackTimeMillis / 1000) : 30,
    genre: r.primaryGenreName ?? "Music",
    artworkUrl: bumpArtwork(r.artworkUrl100, 300) ?? undefined,
    previewUrl: r.previewUrl,
    streamUrl: buildStreamUrl({
      id: `itunes:${r.trackId}`,
      title: r.trackName,
      artist: r.artistName,
      durationSec: r.trackTimeMillis ? r.trackTimeMillis / 1000 : null,
    }),
  };
}

async function itunesFetch<T>(entity: string, term: string, limit: number): Promise<T[]> {
  const url = new URL("https://itunes.apple.com/search");
  url.searchParams.set("term", term);
  url.searchParams.set("media", "music");
  url.searchParams.set("entity", entity);
  url.searchParams.set("limit", String(limit));
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), 6000);
  try {
    const res = await fetch(url.toString(), {
      cache: "no-store",
      signal: ac.signal,
      headers: {
        Accept: "application/json",
        "User-Agent": "RavibleMusic/1.0 (+https://ravible.local)",
      },
    });
    if (!res.ok) return [];
    const body = (await res.json()) as { results: T[] };
    return body.results ?? [];
  } catch (e) {
    console.warn("[/api/search] iTunes", entity, "failed:", (e as Error).message);
    return [];
  } finally {
    clearTimeout(t);
  }
}

/**
 * Deezer track search — the second song catalogue next to iTunes. Its
 * Persian coverage is much better (iTunes found only ~68% of Persian test
 * songs), its free API is reachable from the VPS without the proxy, and
 * every hit carries an exact duration that the stream resolver uses to
 * pick the right YouTube upload.
 *
 * Goes through the proxy: from an Iranian IP Deezer answers 200 with
 * `total` set but an EMPTY `data` list (country-filtered catalogue).
 *
 * No previewUrl on purpose: Deezer preview links carry an expiring token,
 * and liked/playlisted songs store the preview, so it would go stale.
 */
type DzTrack = {
  id?: number;
  title?: string;
  duration?: number;
  readable?: boolean;
  artist?: { name?: string };
  album?: { title?: string; cover_medium?: string };
};

function deezerToSong(t: DzTrack): Song | null {
  if (!t.id || !t.title || !t.artist?.name || t.readable === false) return null;
  const id = `deezer:${t.id}`;
  return {
    id,
    title: t.title,
    artist: t.artist.name,
    album: t.album?.title ?? "Single",
    durationSec: t.duration ?? 0,
    genre: "Music",
    artworkUrl: t.album?.cover_medium ?? undefined,
    streamUrl: buildStreamUrl({ id, title: t.title, artist: t.artist.name, durationSec: t.duration }),
  };
}

async function deezerSongSearch(term: string, limit: number): Promise<Song[]> {
  const url = `https://api.deezer.com/search/track?q=${encodeURIComponent(term)}&limit=${limit}`;
  try {
    const body = await proxyJson<{ data?: DzTrack[] }>(url, { timeoutMs: 5000 });
    return (body?.data ?? []).map(deezerToSong).filter((s): s is Song => !!s);
  } catch (e) {
    console.warn("[/api/search] Deezer failed:", (e as Error).message);
    return [];
  }
}

/** Persian/Arabic script in the query → the user most likely wants Persian music. */
const PERSIAN_SCRIPT = /[؀-ۿ]/;

/**
 * Best of several iTunes hits: prefer artists whose full name slug
 * equals the query slug, otherwise the highest-relevance song. This is
 * intentionally boring — Spotify's "Top result" is almost always the
 * artist/album/song with the most literal name match.
 */
function pickTopResult(
  term: string,
  artists: SearchArtist[],
  albums: SearchAlbum[],
  songs: Song[],
  playlists: SearchPlaylist[] = [],
): SearchTopResult {
  const target = slugify(term);
  const normTarget = normalizeSearchText(term);

  // Exact artist match wins — the highest-confidence signal Spotify uses too.
  const artistExact = artists.find((a) => slugify(a.name) === target);
  if (artistExact) return { kind: "artist", artist: artistExact };

  // Playlist exact match beats generic song / album because a listener
  // typing an exact playlist name almost always wants to open it.
  const playlistExact = playlists.find((p) => normalizeSearchText(p.title) === normTarget);
  if (playlistExact) return { kind: "playlist", playlist: playlistExact };

  const albumExact = albums.find((a) => slugify(a.title) === target);
  if (albumExact) return { kind: "album", album: albumExact };

  // Local song exact-title match (Persian-normalized) beats iTunes artist
  // for queries like "بیخواب" that ARE a local song.
  const songExact = songs.find((s) => normalizeSearchText(s.title) === normTarget);
  if (songExact) return { kind: "song", song: songExact };

  if (artists[0]) return { kind: "artist", artist: artists[0] };
  if (songs[0]) return { kind: "song", song: songs[0] };
  if (playlists[0]) return { kind: "playlist", playlist: playlists[0] };
  if (albums[0]) return { kind: "album", album: albums[0] };
  return null;
}

const CURATED_FALLBACK = [
  "midnight electronic",
  "indie chill",
  "alt pop 2020s",
  "lofi study",
];

const VALID_TYPES = new Set(["all", "songs", "artists", "albums", "playlists", "podcasts"]);

/**
 * Podcast search result — feeds the "Podcasts" tab on /search. Sourced
 * from iTunes' `podcast` entity, which is Apple Podcasts' public index.
 * We surface enough to render a card and a click-through; deeper detail
 * pages (episode lists, subscribe) come from a follow-up view.
 */
export type SearchPodcast = {
  id: string;
  title: string;
  artist: string;
  artworkUrl: string | null;
  feedUrl: string | null;
  genre: string | null;
};

type ItPodcast = {
  collectionId?: number;
  collectionName?: string;
  trackName?: string;
  artistName?: string;
  artworkUrl600?: string;
  artworkUrl100?: string;
  feedUrl?: string;
  primaryGenreName?: string;
};

function itunesPodcastToPodcast(p: ItPodcast): SearchPodcast | null {
  const id = p.collectionId;
  const title = p.collectionName ?? p.trackName;
  if (!id || !title) return null;
  return {
    id: `podcast:${id}`,
    title,
    artist: p.artistName ?? "",
    artworkUrl: bumpArtwork(p.artworkUrl600 ?? p.artworkUrl100, 600) ?? null,
    feedUrl: p.feedUrl ?? null,
    genre: p.primaryGenreName ?? null,
  };
}

/**
 * Local-catalogue track lookup. Runs a normalized ILIKE over both the
 * literal columns AND their normalized-in-SQL counterparts (via TRANSLATE),
 * so Persian users whose keyboard produces ي still match tracks stored
 * under ی. Falls quietly to an empty list on DB error — search then
 * degrades to iTunes-only, not 500.
 */
type LocalTrackRow = {
  id: string;
  title: string;
  artist: string;
  album: string | null;
  genre: string | null;
  artwork_url: string | null;
  duration_ms: number;
};

async function localTrackSearch(normTerm: string, limit: number): Promise<LocalTrackRow[]> {
  if (!normTerm) return [];
  const like = `%${normTerm}%`;
  try {
    const rows = await db.execute<LocalTrackRow>(sql`
      SELECT id, title, artist, album, genre, artwork_url, duration_ms,
             GREATEST(
               word_similarity(${normTerm}, LOWER(TRANSLATE(title, 'يىكةآؤإأئ', 'ییکهاواای'))),
               word_similarity(${normTerm}, LOWER(TRANSLATE(artist, 'يىكةآؤإأئ', 'ییکهاواای')))
             ) AS sim
      FROM ${tables.tracks}
      WHERE
        -- User-forwarded uploads (source='tg') are strictly personal —
        -- never surface them in the global search index. They're only
        -- reachable via the owning playlist.
        source <> 'tg'
        AND (
        -- Substring (ILIKE) — catches literal contains, always cheap.
        LOWER(TRANSLATE(title, 'يىكةآؤإأئ', 'ییکهاواای')) ILIKE ${like}
        OR LOWER(TRANSLATE(artist, 'يىكةآؤإأئ', 'ییکهاواای')) ILIKE ${like}
        -- Trigram similarity (%) — catches typos and Persian spelling
        -- variance the ILIKE misses. The gin_trgm index makes this
        -- effectively free per row, and the OR ensures we still get
        -- exact-substring matches even when the trigram score is low.
        OR LOWER(TRANSLATE(title, 'يىكةآؤإأئ', 'ییکهاواای')) % ${normTerm}
        OR LOWER(TRANSLATE(artist, 'يىكةآؤإأئ', 'ییکهاواای')) % ${normTerm}
        )
      ORDER BY
        -- Prefix hits first (typeahead expectation), then trigram score,
        -- then recency as a tiebreaker.
        (LOWER(TRANSLATE(title, 'يىكةآؤإأئ', 'ییکهاواای')) LIKE ${normTerm + "%"}) DESC,
        GREATEST(
          word_similarity(${normTerm}, LOWER(TRANSLATE(title, 'يىكةآؤإأئ', 'ییکهاواای'))),
          word_similarity(${normTerm}, LOWER(TRANSLATE(artist, 'يىكةآؤإأئ', 'ییکهاواای')))
        ) DESC,
        created_at DESC
      LIMIT ${limit}
    `);
    return rows;
  } catch (e) {
    console.warn("[/api/search] local tracks failed:", (e as Error).message);
    return [];
  }
}

async function localPlaylistSearch(
  normTerm: string,
  limit: number,
  currentUserId: string | null,
): Promise<SearchPlaylist[]> {
  if (!normTerm) return [];
  const like = `%${normTerm}%`;
  try {
    // Visibility rule: everyone sees public + unlisted; a signed-in user
    // ALSO sees their own private playlists. The old query excluded
    // private entirely, which for users whose playlists are all
    // (default) private meant an empty tab — the report we're fixing.
    const rows = await db.execute<{
      id: string;
      name: string;
      cover_data: string | null;
      handle: string | null;
      track_count: string;
      is_own: boolean;
    }>(sql`
      SELECT p.id, p.name, p.cover_data, u.handle,
             (SELECT COUNT(*)::bigint FROM ${tables.playlistTracks} pt WHERE pt.playlist_id = p.id) AS track_count,
             (${currentUserId ? sql`p.owner_id = ${currentUserId}` : sql`FALSE`}) AS is_own
      FROM ${tables.playlists} p
      LEFT JOIN ${tables.users} u ON u.id = p.owner_id
      WHERE (
              p.visibility <> 'private'
              ${currentUserId ? sql`OR p.owner_id = ${currentUserId}` : sql``}
            )
        AND (
          LOWER(TRANSLATE(p.name, 'يىكةآؤإأئ', 'ییکهاواای')) ILIKE ${like}
          OR LOWER(TRANSLATE(p.name, 'يىكةآؤإأئ', 'ییکهاواای')) % ${normTerm}
        )
      ORDER BY
        -- Own playlists first (people search their own more than others').
        is_own DESC,
        (LOWER(TRANSLATE(p.name, 'يىكةآؤإأئ', 'ییکهاواای')) LIKE ${normTerm + "%"}) DESC,
        word_similarity(${normTerm}, LOWER(TRANSLATE(p.name, 'يىكةآؤإأئ', 'ییکهاواای'))) DESC,
        p.updated_at DESC
      LIMIT ${limit}
    `);
    return rows.map((r) => ({
      id: r.id,
      slug: slugify(r.name),
      title: r.name,
      ownerHandle: r.handle,
      coverUrl: r.cover_data,
      trackCount: Number(r.track_count ?? 0),
    }));
  } catch (e) {
    console.warn("[/api/search] local playlists failed:", (e as Error).message);
    return [];
  }
}

/**
 * Full-text lyrics search. Uses the tsvector column populated by the
 * lyrics-backfill script; misses (tracks without lyrics) are simply not
 * in the join and never surface here. `simple` dictionary matches what
 * the migration used so vector construction and query stay in sync.
 * Returns a snippet where ts_headline highlights the matching span,
 * so the UI can render "…the matched phrase in context…" instead of
 * dumping the whole song.
 */
async function lyricsFtsSearch(normTerm: string, limit: number): Promise<LyricMatch[]> {
  // Query is user input — convert to a websearch_to_tsquery to allow
  // multiple words to match together. Falls back safely on empty input.
  try {
    const rows = await db.execute<LocalTrackRow & { snippet: string }>(sql`
      SELECT t.id, t.title, t.artist, t.album, t.genre, t.artwork_url, t.duration_ms,
             ts_headline(
               'simple',
               tl.lyrics_text,
               websearch_to_tsquery('simple', ${normTerm}),
               'MaxWords=14, MinWords=6, StartSel=«, StopSel=»'
             ) AS snippet
      FROM ${tables.trackLyrics} tl
      JOIN ${tables.tracks} t ON t.id = tl.track_id
      WHERE tl.lyrics_tsv @@ websearch_to_tsquery('simple', ${normTerm})
      ORDER BY ts_rank_cd(tl.lyrics_tsv, websearch_to_tsquery('simple', ${normTerm})) DESC
      LIMIT ${limit}
    `);
    return rows.map((r) => ({
      song: localRowToSong(r),
      snippet: r.snippet ?? "",
    }));
  } catch (e) {
    console.warn("[/api/search] lyrics fts failed:", (e as Error).message);
    return [];
  }
}

function localRowToSong(r: LocalTrackRow): Song {
  const query = `${r.title} ${r.artist}`;
  return {
    id: r.id,
    title: r.title,
    artist: r.artist,
    album: r.album ?? "Single",
    durationSec: r.duration_ms ? Math.round(r.duration_ms / 1000) : 0,
    genre: r.genre ?? "Music",
    artworkUrl: r.artwork_url ?? undefined,
    // Local tracks may not have iTunes preview; the client's preview-fast
    // + preview-lookup chain handles the missing field.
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
  const { searchParams } = new URL(req.url);
  const q = (searchParams.get("q") ?? "").trim().slice(0, 120);
  const type = (searchParams.get("type") ?? "all").toLowerCase();
  const filter = VALID_TYPES.has(type) ? type : "all";

  const ip = clientIp(req);
  const rl = await rateLimit(`search:${ip}`, rateLimits.search.max, rateLimits.search.windowMs);
  if (!rl.ok) return err(429, "rate_limited");

  const user = await currentUser().catch(() => null);
  const term = q || CURATED_FALLBACK[Math.floor(Math.random() * CURATED_FALLBACK.length)];

  // Fan out to three iTunes entity types in parallel. If any one times out
  // the response still renders — the missing rail just becomes empty.
  const wantSongs = filter === "all" || filter === "songs";
  const wantArtists = filter === "all" || filter === "artists";
  const wantAlbums = filter === "all" || filter === "albums";
  const wantPlaylists = filter === "all" || filter === "playlists";
  const wantPodcasts = filter === "all" || filter === "podcasts";

  // Normalize the query BEFORE the local search so Persian/Arabic char
  // variants (ي vs ی, ك vs ک), diacritics, and mixed-digit-set input all
  // match the same underlying track. iTunes is called with the ORIGINAL
  // term because iTunes' own indexer handles its own normalization —
  // stripping diacritics before sending it would sometimes lose matches
  // there.
  const normTerm = normalizeSearchText(term);

  const [songsRaw, artistsRaw, albumsRaw, localSongs, localPlaylists, lyricMatches, podcastsRaw, deezerSongs] = await Promise.all([
    wantSongs ? itunesFetch<ItSong>("song", term, filter === "songs" ? 40 : 12) : Promise.resolve([]),
    wantArtists ? itunesFetch<ItArtist>("musicArtist", term, filter === "artists" ? 30 : 8) : Promise.resolve([]),
    wantAlbums ? itunesFetch<ItAlbum>("album", term, filter === "albums" ? 24 : 8) : Promise.resolve([]),
    wantSongs ? localTrackSearch(normTerm, filter === "songs" ? 30 : 8) : Promise.resolve([] as LocalTrackRow[]),
    wantPlaylists ? localPlaylistSearch(normTerm, filter === "playlists" ? 24 : 8, user?.id ?? null) : Promise.resolve([] as SearchPlaylist[]),
    wantSongs && normTerm.length >= 3 ? lyricsFtsSearch(normTerm, 6) : Promise.resolve([] as LyricMatch[]),
    wantPodcasts ? itunesFetch<ItPodcast>("podcast", term, filter === "podcasts" ? 30 : 8) : Promise.resolve([]),
    wantSongs && q ? deezerSongSearch(term, filter === "songs" ? 40 : 12) : Promise.resolve([] as Song[]),
  ]);
  const podcasts = podcastsRaw
    .map(itunesPodcastToPodcast)
    .filter((p): p is SearchPodcast => !!p);

  // Local matches FIRST — user's own catalogue is what they usually mean
  // when they search for something in Persian. Dedupe against iTunes on
  // normalized (title, artist) so a track that came from iTunes AND lives
  // in our catalogue only appears once. Local rows carry stable trackIds
  // (`itunes:XXXXX` from imports, `spotify:YYYYY`, etc.), so we key the
  // seen-set on the same canonical (title, artist) shape as the iTunes
  // side after normalization.
  const seenTA = new Set<string>();
  const taKey = (t: string, a: string) => `${normalizeSearchText(t)}|${normalizeSearchText(a)}`;
  const localSongsMapped = localSongs.map(localRowToSong);
  for (const s of localSongsMapped) seenTA.add(taKey(s.title, s.artist));
  const itunesSongs = songsRaw.map(toSong).filter((s): s is Song => !!s);
  // Interleave the two catalogues so neither buries the other; for a query
  // in Persian script Deezer leads each pair, since that's where iTunes is
  // weak. Duplicates (same normalized title + artist) keep the first copy.
  const [lead, follow] = PERSIAN_SCRIPT.test(term)
    ? [deezerSongs, itunesSongs]
    : [itunesSongs, deezerSongs];
  const catalogueSongs: Song[] = [];
  for (let i = 0; i < Math.max(lead.length, follow.length); i++) {
    for (const s of [lead[i], follow[i]]) {
      if (!s) continue;
      const k = taKey(s.title, s.artist);
      if (seenTA.has(k)) continue;
      seenTA.add(k);
      catalogueSongs.push(s);
    }
  }
  const songs: Song[] = [...localSongsMapped, ...catalogueSongs];

  // Deezer/iTunes don't expose an artist portrait we can rely on for
  // free — the search page falls back to a gradient. Real portraits show
  // up on the artist profile itself (fetched from Wikipedia there).
  const artists: SearchArtist[] = artistsRaw
    .filter((a): a is ItArtist & { artistName: string; artistId: number } =>
      !!a.artistName && !!a.artistId,
    )
    .map((a) => ({
      id: `itunes:artist:${a.artistId}`,
      slug: slugify(a.artistName),
      name: a.artistName,
      genre: a.primaryGenreName ?? null,
      image: null,
    }));

  const albums: SearchAlbum[] = albumsRaw
    .filter((a): a is ItAlbum & { collectionId: number; collectionName: string } =>
      !!a.collectionId && !!a.collectionName,
    )
    .map((a) => ({
      id: `itunes:album:${a.collectionId}`,
      title: a.collectionName,
      artist: a.artistName ?? "Unknown",
      artistSlug: slugify(a.artistName ?? ""),
      coverUrl: bumpArtwork(a.artworkUrl100, 400),
      year: a.releaseDate ? a.releaseDate.slice(0, 4) : null,
    }));

  const topResult = filter === "all" ? pickTopResult(term, artists, albums, songs, localPlaylists) : null;

  const res = json({
    query: term,
    topResult,
    songs,
    artists,
    albums,
    playlists: localPlaylists,
    lyricMatches,
    podcasts,
    source: "hybrid",
  });
  res.headers.set(
    "Cache-Control",
    "public, max-age=60, s-maxage=300, stale-while-revalidate=3600",
  );
  return res;
}
