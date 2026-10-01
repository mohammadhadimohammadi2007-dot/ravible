import { desc, sql } from "drizzle-orm";
import { db, tables } from "@/lib/db";
import type { Song } from "@/lib/mock-data";

/**
 * Song suggestions.
 *
 * Deliberately content-based, not collaborative: "listeners who liked this
 * also liked that" needs a crowd, and this instance has a handful of users.
 * With that little overlap a collaborative model mostly recommends whatever
 * the most active account happens to like, which reads as broken.
 *
 * So the shape is: take the artists this user actually engages with, ask
 * Deezer which artists sit next to them, and surface those artists' popular
 * tracks. Deezer is used because its related-artist and top-track endpoints
 * need no API key and — unlike Last.fm and MusicBrainz, both of which answer
 * 403 from this host — it is reachable here. Its Persian catalogue is also
 * unusually good, which matters for this library.
 *
 * Audio is still resolved through our own pipeline: a suggestion is a
 * title/artist pair, exactly like a search result.
 */

const DEEZER = "https://api.deezer.com";
const UA = "Ravible/1.0";

type DeezerArtist = { id: number; name: string; nb_fan?: number; picture_xl?: string };

async function dz<T>(path: string): Promise<T | null> {
  try {
    const res = await fetch(`${DEEZER}${path}`, {
      headers: { "User-Agent": UA },
      signal: AbortSignal.timeout(9000),
    });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

/**
 * Find the Deezer artist for a name.
 *
 * The first search hit is often not the right one — "Adele" returns a small
 * collaboration act before the actual artist. Prefer an exact name match, and
 * otherwise the most-followed candidate, which is a decent stand-in for "the
 * one the user meant".
 */
async function resolveArtist(name: string): Promise<DeezerArtist | null> {
  const body = await dz<{ data?: DeezerArtist[] }>(
    `/search/artist?q=${encodeURIComponent(name)}&limit=8`,
  );
  const list = body?.data ?? [];
  if (list.length === 0) return null;
  const wanted = name.trim().toLowerCase();

  const exact = list.filter((a) => a.name.trim().toLowerCase() === wanted);
  if (exact.length > 0) {
    // Among genuine namesakes, the better-followed one is the safer guess.
    return exact.reduce((best, a) => ((a.nb_fan ?? 0) > (best.nb_fan ?? 0) ? a : best), exact[0]);
  }

  // No exact match. Ranking the fuzzy results by follower count is actively
  // wrong here: searching "Mahasti" (7k followers) also matches "Ashanti"
  // (438k), and picking the most famous handed the whole seed to an
  // unrelated artist. Deezer's own relevance order is the better signal, and
  // even then only when the top hit plausibly is the artist asked for.
  const top = list[0];
  const a = top.name.trim().toLowerCase();
  const close = a.startsWith(wanted) || wanted.startsWith(a);
  return close ? top : null;
}

type ItunesTrack = {
  trackId?: number;
  trackName?: string;
  artistName?: string;
  collectionName?: string;
  trackTimeMillis?: number;
  artworkUrl100?: string;
};

/**
 * Songs by a given artist, from iTunes.
 *
 * Deezer supplies the "who sounds like this" edge but will not serve track
 * listings to this host — `/artist/{id}/top` answers `{"data":[],"total":0}`
 * for every artist, populated ones included. iTunes does answer, and is
 * already the catalogue behind search and the artist pages, so suggestions
 * stay consistent with the rest of the app.
 */
async function itunesTopTracks(artistName: string, limit = 3): Promise<Song[]> {
  try {
    const url = new URL("https://itunes.apple.com/search");
    url.searchParams.set("term", artistName);
    url.searchParams.set("media", "music");
    url.searchParams.set("entity", "song");
    url.searchParams.set("limit", String(limit * 3));
    const res = await fetch(url, { signal: AbortSignal.timeout(9000) });
    if (!res.ok) return [];
    const body = (await res.json()) as { results?: ItunesTrack[] };
    const wanted = artistName.trim().toLowerCase();
    return (body.results ?? [])
      // A term search matches on title too, so keep only rows actually by
      // this artist — otherwise a suggestion can arrive credited to someone
      // who merely covered a song of theirs.
      .filter((t) => (t.artistName ?? "").trim().toLowerCase().includes(wanted) || wanted.includes((t.artistName ?? "").trim().toLowerCase()))
      .slice(0, limit)
      .map<Song | null>((t) => {
        const title = (t.trackName ?? "").trim();
        const artist = (t.artistName ?? "").trim();
        if (!title || !artist) return null;
        return {
          id: `itunes:${t.trackId ?? `${artist}-${title}`}`,
          title,
          artist,
          album: t.collectionName ?? "",
          durationSec: t.trackTimeMillis ? Math.round(t.trackTimeMillis / 1000) : 0,
          genre: "Suggested",
          artworkUrl: t.artworkUrl100
            ? t.artworkUrl100.replace(/\/(\d+)x\1(bb)?(-\d+)?\.(jpg|png|jpeg)/i, "/500x500bb.$4")
            : undefined,
          streamUrl:
            `/api/tracks/stream?q=${encodeURIComponent(`${title} ${artist}`)}` +
            `&t=${encodeURIComponent(`itunes:${t.trackId ?? `${artist}-${title}`}`)}` +
            `&title=${encodeURIComponent(title)}` +
            `&artist=${encodeURIComponent(artist)}` +
            (t.trackTimeMillis ? `&d=${Math.round(t.trackTimeMillis / 1000)}` : ""),
        };
      })
      .filter((s): s is Song => s !== null);
  } catch {
    return [];
  }
}


/** Artists this user has shown interest in, most-engaged first. */
async function seedArtists(userId: string, limit = 6): Promise<string[]> {
  const seeds = new Map<string, number>();
  const bump = (name: string | null | undefined, weight: number) => {
    const n = (name ?? "").trim();
    if (!n) return;
    seeds.set(n, (seeds.get(n) ?? 0) + weight);
  };

  try {
    // A like is the strongest signal we hold, so it outweighs the rest.
    const liked = await db
      .select({ artist: tables.tracks.artist })
      .from(tables.likes)
      .innerJoin(tables.tracks, sql`${tables.likes.trackId} = ${tables.tracks.id}`)
      .where(sql`${tables.likes.userId} = ${userId}`)
      .limit(200);
    for (const r of liked) bump(r.artist, 3);
  } catch {
    /* keep going on the other signals */
  }

  try {
    const follows = await db
      .select({ slug: tables.artistFollows.artistSlug })
      .from(tables.artistFollows)
      .where(sql`${tables.artistFollows.userId} = ${userId}`)
      .limit(50);
    // Follows are stored by slug; de-slug for the Deezer search.
    for (const r of follows) bump(r.slug.replace(/-/g, " "), 2);
  } catch {
    /* ignore */
  }

  return [...seeds.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([name]) => name);
}

/** Titles already in the user's world, so we don't suggest them back. */
async function knownKeys(userId: string): Promise<Set<string>> {
  const keys = new Set<string>();
  try {
    const rows = await db
      .select({ title: tables.tracks.title, artist: tables.tracks.artist })
      .from(tables.likes)
      .innerJoin(tables.tracks, sql`${tables.likes.trackId} = ${tables.tracks.id}`)
      .where(sql`${tables.likes.userId} = ${userId}`)
      .limit(500);
    for (const r of rows) keys.add(`${r.title}|${r.artist}`.toLowerCase());
  } catch {
    /* an empty exclusion set only costs a duplicate suggestion */
  }
  return keys;
}

/**
 * One seed's worth of suggestions. Split out of `buildFromSeeds` so every
 * seed can run concurrently — each seed's upstream calls (Deezer resolve →
 * Deezer related → iTunes per neighbour) are a real dependency chain, but
 * nothing about one seed depends on another, so there is no reason the
 * caller should wait for seed 1 to fully finish before starting seed 2.
 *
 * `seenArtist` is read here but NOT written to anymore — see the note in
 * `buildFromSeeds` about why the cross-seed "don't re-pick a neighbour
 * another seed already claimed" dedupe was dropped for this.
 */
async function buildOneSeed(
  seed: string,
  rotate: number,
  exclude: Set<string>,
  seenArtist: ReadonlySet<string>,
): Promise<Song[]> {
  const bucket: Song[] = [];
  const artist = await resolveArtist(seed);

  if (artist) {
    const related = await dz<{ data?: DeezerArtist[] }>(`/artist/${artist.id}/related?limit=12`);
    const all = (related?.data ?? []).filter((a) => !seenArtist.has(a.name.toLowerCase()));
    if (all.length > 0) {
      // Walk the neighbour list from a rotating offset so repeat calls
      // reach further down it rather than re-picking the same three.
      const start = rotate % all.length;
      const picks = [...all.slice(start), ...all.slice(0, start)].slice(0, 3);
      // The 3 iTunes lookups are independent of each other — run them
      // together instead of one at a time.
      const songLists = await Promise.all(picks.map((rel) => itunesTopTracks(rel.name, 4)));
      for (const songs of songLists) {
        for (const song of songs) {
          if (exclude.has(`${song.title}|${song.artist}`.toLowerCase())) continue;
          bucket.push(song);
        }
      }
    }
  }

  // Nothing adjacent. Deezer only knows neighbours for artists with enough
  // presence to have them, so an underground or local-scene playlist dead-
  // ends on every seed and the shelf comes back empty — which is what a
  // 64-track playlist of independent artists actually did.
  //
  // More by the same artist is a weaker suggestion than a neighbour, but
  // it is a real one, and it is the answer a listener would expect from a
  // shelf sitting under a playlist full of that artist.
  if (bucket.length === 0) {
    for (const song of await itunesTopTracks(seed, 6)) {
      if (exclude.has(`${song.title}|${song.artist}`.toLowerCase())) continue;
      bucket.push(song);
    }
  }

  return bucket;
}

/**
 * The engine: seed artists in, suggestions out.
 *
 * `rotate` shifts which neighbours and which of their tracks get picked. It
 * exists so a refresh, or swapping out a suggestion the listener just added,
 * produces something genuinely different instead of the same shelf reordered.
 *
 * `exclude` carries keys of the form `title|artist`, lower-cased — whatever
 * the caller already has: the playlist's own contents, the user's likes, or
 * the suggestions they have already taken this session.
 */
export async function buildFromSeeds(
  seeds: string[],
  opts: { exclude?: Set<string>; limit?: number; rotate?: number } = {},
): Promise<Song[]> {
  const { exclude = new Set<string>(), limit = 12, rotate = 0 } = opts;
  if (seeds.length === 0) return [];

  // Seeds given by the caller, held out so no seed's neighbour search
  // resurfaces another seed the listener is already known to follow/like.
  // This used to also grow as each seed was processed, so seed 3 would not
  // re-pick a neighbour seed 1 already claimed — that required seeds to run
  // one after another. Running them concurrently instead (below) means that
  // cross-seed claim can no longer happen; the practical effect is that two
  // seeds whose neighbour lists overlap can occasionally surface the same
  // neighbour artist twice. The round-robin + `seenId` dedupe below still
  // guarantees no duplicate SONG ever ships, so this only costs a little
  // variety, never a correctness bug — a worthwhile trade for not serialising
  // up to 6 independent seeds' worth of network calls.
  const seenArtist = new Set(seeds.map((s) => s.toLowerCase()));
  const buckets = (await Promise.all(
    seeds.map((seed) => buildOneSeed(seed, rotate, exclude, seenArtist)),
  )).filter((bucket) => bucket.length > 0);

  // Round-robin across seeds so one heavily-represented artist can't fill
  // the whole shelf.
  const out: Song[] = [];
  const seenId = new Set<string>();
  for (let i = 0; out.length < limit; i++) {
    let progressed = false;
    for (const bucket of buckets) {
      const song = bucket[i];
      if (!song) continue;
      progressed = true;
      if (seenId.has(song.id)) continue;
      seenId.add(song.id);
      out.push(song);
      if (out.length >= limit) break;
    }
    if (!progressed) break;
  }
  return out;
}

export async function recommendFor(
  userId: string,
  limit = 12,
  rotate = 0,
): Promise<Song[]> {
  const seeds = await seedArtists(userId);
  if (seeds.length === 0) return [];
  return buildFromSeeds(seeds, { exclude: await knownKeys(userId), limit, rotate });
}

/**
 * Suggestions for one playlist, seeded by what is already in it.
 *
 * This is the "recommended based on what's in this playlist" shelf, so the
 * seed is the playlist's own artists rather than the listener's global taste
 * — a jazz playlist should not start suggesting synthwave because that is
 * what the owner mostly likes elsewhere.
 */
export async function recommendForPlaylist(
  playlistId: string,
  limit = 8,
  rotate = 0,
  extraExclude: string[] = [],
): Promise<Song[]> {
  const rows = await db
    .select({ title: tables.tracks.title, artist: tables.tracks.artist })
    .from(tables.playlistTracks)
    .innerJoin(tables.tracks, sql`${tables.playlistTracks.trackId} = ${tables.tracks.id}`)
    .where(sql`${tables.playlistTracks.playlistId} = ${playlistId}`)
    .limit(300);
  if (rows.length === 0) return [];

  const exclude = new Set(rows.map((r) => `${r.title}|${r.artist}`.toLowerCase()));
  for (const k of extraExclude) exclude.add(k.toLowerCase());

  // Most-represented artists first — they define what the playlist is.
  const counts = new Map<string, number>();
  for (const r of rows) counts.set(r.artist, (counts.get(r.artist) ?? 0) + 1);
  const seeds = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([name]) => name);

  return buildFromSeeds(seeds, { exclude, limit, rotate });
}

/**
 * Endless-radio suggestions seeded by the track that is playing right now.
 *
 * This is what keeps autoplay going forever: when the queue runs low the
 * player asks for more, seeded by the CURRENT track's artist rather than the
 * listener's whole-library taste, so the station stays coherent with what
 * they chose and drifts naturally through neighbouring artists instead of
 * snapping back to their global favourites. `exclude` carries the
 * `title|artist` keys already played this session so the station moves
 * forward instead of circling. Returns `[]` on a dead-end seed — the caller
 * is responsible for falling back so playback never actually stops.
 */
export async function recommendForTrack(
  seedArtist: string,
  limit = 12,
  rotate = 0,
  extraExclude: string[] = [],
): Promise<Song[]> {
  const artist = seedArtist.trim();
  if (!artist) return [];
  const exclude = new Set(extraExclude.map((k) => k.toLowerCase()));
  return buildFromSeeds([artist], { exclude, limit, rotate });
}

/** Suggestions for the Liked Songs shelf, seeded by liked artists. */
export async function recommendForLiked(
  userId: string,
  limit = 8,
  rotate = 0,
  extraExclude: string[] = [],
): Promise<Song[]> {
  const seeds = await seedArtists(userId, 5);
  if (seeds.length === 0) return [];
  const exclude = await knownKeys(userId);
  for (const k of extraExclude) exclude.add(k.toLowerCase());
  return buildFromSeeds(seeds, { exclude, limit, rotate });
}

/** Fallback shelf for signed-out or brand-new listeners. */
export async function popularFallback(limit = 12): Promise<Song[]> {
  try {
    const rows = await db
      .select({
        title: tables.tracks.title,
        artist: tables.tracks.artist,
        album: tables.tracks.album,
        artworkUrl: tables.tracks.artworkUrl,
        durationMs: tables.tracks.durationMs,
        id: tables.tracks.id,
      })
      .from(tables.tracks)
      .orderBy(desc(tables.tracks.createdAt))
      .limit(limit);
    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      artist: r.artist,
      album: r.album ?? "",
      durationSec: Math.round((r.durationMs ?? 0) / 1000),
      genre: "Suggested",
      artworkUrl: r.artworkUrl ?? undefined,
      streamUrl:
        `/api/tracks/stream?q=${encodeURIComponent(`${r.title} ${r.artist}`)}` +
        `&t=${encodeURIComponent(r.id)}` +
        `&title=${encodeURIComponent(r.title)}` +
        `&artist=${encodeURIComponent(r.artist)}` +
        (r.durationMs ? `&d=${Math.round(r.durationMs / 1000)}` : ""),
    }));
  } catch {
    return [];
  }
}
