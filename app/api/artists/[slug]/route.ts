import { NextRequest, NextResponse } from "next/server";
import { setDefaultResultOrder } from "node:dns";
import { eq, ilike, sql } from "drizzle-orm";
import { db, tables } from "@/lib/db";
import { rateLimit, rateLimits } from "@/lib/auth/rate-limit";
import { clientIp, err } from "@/lib/http";
import { slugify } from "@/lib/utils";
import { proxyJson, urlHasContent } from "@/lib/proxy-fetch";

/**
 * Generic artist profile — one endpoint per slug, works for every artist
 * without any manual seeding.
 *
 * Three upstream sources, queried in parallel:
 *   • iTunes Search API   — top tracks + discography + cover art
 *   • Wikipedia REST      — biography
 *   • Deezer Search API   — artist photograph + worldwide fan count
 *
 * Two caches, in order:
 *   1. In-memory Map — 5 min TTL, so back-to-back requests from the same
 *      Node process skip the DB round-trip entirely.
 *   2. Postgres `artists` table — 24 h TTL. Warm cross-instance and
 *      survives redeploys, so cold starts don't punch iTunes again.
 *
 * Cache MISS path: fetch upstreams in parallel → upsert into `artists` →
 * write to the memory map → serve. The response is always augmented with
 * `ravibleFans`, a live COUNT(*) from `artist_follows` — that's the metric
 * users actually care about ("how many people ON THIS SITE follow them").
 *
 * Rate limited per client IP (`rateLimits.artist`) so the endpoint can't
 * be used as an anonymous iTunes proxy.
 */

// Node 18+ prefers IPv6, and some ISPs poison AAAA records for these
// hosts. Force IPv4-first for outbound resolution.
try {
  setDefaultResultOrder("ipv4first");
} catch {}

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

type TopTrack = {
  id: string;
  title: string;
  album: string;
  artworkUrl: string | null;
  previewUrl: string | null;
  durationSec: number;
  /** iTunes' primaryGenreName. Null when the source has none — the row then
   *  shows no chip rather than a placeholder standing in for a genre. */
  genre: string | null;
};
type AlbumEntry = {
  id: string;
  title: string;
  coverUrl: string | null;
  year: string | null;
  /** Full iTunes release date (ISO 8601, e.g. "2023-06-09T12:00:00Z"). Null
   *  for albums reconstructed from our own tracks, which carry no date. The
   *  notifications feed needs day-level precision to tell "released since you
   *  followed" from "released the same year, just before" — `year` can't. */
  releaseDate: string | null;
};
type ArtistProfile = {
  slug: string;
  name: string;
  image: string | null;
  bio: string | null;
  bioUrl: string | null;
  fans: number; // external — Deezer/etc if reachable, else 0
  ravibleFans: number; // real, from our own DB
  albumCount: number;
  topTracks: TopTrack[];
  albums: AlbumEntry[];
  similar: { slug: string; name: string; image: string | null }[];
  source: "itunes" | "wikipedia" | "mixed" | "fallback";
};

const MEM = new Map<string, { at: number; body: Omit<ArtistProfile, "ravibleFans"> }>();
const MEM_TTL_MS = 5 * 60 * 1000;
/**
 * Bounded in-process cache.
 *
 * The map only ever grew: a TTL was checked when reading but an expired entry
 * was never removed, so one slot was held for every distinct key ever
 * requested — and a miss writes an entry too, so a run of nonsense keys grew
 * it just as fast as real traffic. Sweeping on write keeps that flat without
 * a timer, and the size cap is the backstop for a burst of unique keys inside
 * a single TTL window.
 */
const MEM_MAX_ENTRIES = 500;

function MEMSet(key: string, body: Omit<ArtistProfile, "ravibleFans">) {
  const now = Date.now();
  for (const [k, v] of MEM) {
    if (now - v.at > MEM_TTL_MS) MEM.delete(k);
  }
  if (MEM.size >= MEM_MAX_ENTRIES) {
    // Map preserves insertion order, so the front is the oldest write.
    const oldest = MEM.keys().next().value;
    if (oldest !== undefined) MEM.delete(oldest);
  }
  MEM.set(key, { at: now, body });
}

const DB_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Fetch JSON from an upstream. Routes through the configured HTTPS proxy
 * (Xray → offshore gateway) when AUDIO_PROXY_URL is set — otherwise a
 * plain fetch. This is why iTunes / Wikipedia thumbnails used to be blank
 * on the Iranian VPS: the raw fetch died at TLS handshake and the route
 * silently returned a `fallback` shell with `image: null`. Now the proxy
 * carries the request offshore and the cache row is populated with a
 * real photo the first time the artist is visited.
 */
async function httpJson<T>(url: string, timeoutMs = 8000): Promise<T | null> {
  return proxyJson<T>(url, { timeoutMs });
}

type ItArtist = { artistId: number; artistName: string };
type ItAlbum = {
  wrapperType: string;
  collectionId?: number;
  collectionName?: string;
  artworkUrl100?: string;
  releaseDate?: string;
};
type ItTrack = {
  wrapperType: string;
  kind?: string;
  artistId?: number;
  primaryGenreName?: string;
  trackId?: number;
  trackName?: string;
  collectionName?: string;
  artworkUrl100?: string;
  previewUrl?: string;
  trackTimeMillis?: number;
};
type WikiSummary = {
  title?: string;
  extract?: string;
  /** "standard" | "disambiguation" | "no-extract" … */
  type?: string;
  /** Short subject line, e.g. "Iranian singer" or "Name list". */
  description?: string;
  content_urls?: { desktop?: { page?: string } };
  thumbnail?: { source?: string };
  originalimage?: { source?: string };
};

function bumpArtwork(url: string | undefined | null, size = 500): string | null {
  if (!url) return null;
  return url.replace(/\/(\d+)x\1(bb)?(-\d+)?\.(jpg|png|jpeg)/i, `/${size}x${size}bb.$4`);
}

async function itunesArtist(query: string) {
  const url = new URL("https://itunes.apple.com/search");
  url.searchParams.set("term", query);
  url.searchParams.set("entity", "musicArtist");
  url.searchParams.set("limit", "5");
  const body = await httpJson<{ results: ItArtist[] }>(url.toString());
  if (!body?.results?.length) return null;
  const match = body.results.find((a) => slugify(a.artistName) === slugify(query));
  return match ?? body.results[0];
}

async function itunesLookup(artistId: number) {
  const albumsUrl = new URL("https://itunes.apple.com/lookup");
  albumsUrl.searchParams.set("id", String(artistId));
  albumsUrl.searchParams.set("entity", "album");
  // 200 is iTunes' ceiling for this endpoint. It used to be 20, which the
  // profile then reported as the artist's release count — so every artist
  // with a real catalogue read "20 releases", because that was the number of
  // rows we asked for rather than the number that exist. Sogand has 57 and
  // Gala 45; both said 20. Only 12 are rendered, so the extra rows cost one
  // slightly larger response every 24 hours and buy an honest total.
  albumsUrl.searchParams.set("limit", "200");
  const albumsBody = await httpJson<{ results: (ItArtist | ItAlbum)[] }>(albumsUrl.toString());
  const albums: ItAlbum[] = (albumsBody?.results ?? []).filter(
    (r): r is ItAlbum => (r as ItAlbum).wrapperType === "collection",
  );

  const songsUrl = new URL("https://itunes.apple.com/lookup");
  songsUrl.searchParams.set("id", String(artistId));
  songsUrl.searchParams.set("entity", "song");
  // Asked for more than the 8 we show: the lookup also returns songs the
  // artist only guests on ("Low Life (feat. The Weeknd)" is Future's), and
  // those are dropped below, so a short page would otherwise come up thin.
  songsUrl.searchParams.set("limit", "30");
  const songsBody = await httpJson<{ results: (ItArtist | ItTrack)[] }>(songsUrl.toString());
  const all: ItTrack[] = (songsBody?.results ?? []).filter(
    (r): r is ItTrack => (r as ItTrack).wrapperType === "track" && !!(r as ItTrack).previewUrl,
  );
  // Their own songs first; guest spots only pad the list when there aren't
  // enough of those to fill it.
  const own = all.filter((t) => t.artistId === artistId);
  const guest = all.filter((t) => t.artistId !== artistId);
  const tracks = own.length >= 8 ? own : [...own, ...guest];

  return { albums, tracks };
}

/**
 * iTunes genre names → the labels the rows show. The store mixes "Hip-Hop/Rap"
 * and "Hip-Hop" (and "R&B/Soul" vs "R&B") for the same artist depending on
 * which label filed the release, so one artist's list read as three genres.
 */
const GENRE_ALIASES: Record<string, string> = {
  "hip-hop/rap": "Hip-Hop",
  "hip hop/rap": "Hip-Hop",
  "hip-hop": "Hip-Hop",
  "hip hop": "Hip-Hop",
  rap: "Hip-Hop",
  "r&b/soul": "R&B",
  "r&b": "R&B",
  soul: "R&B",
  "alternative & rock in spanish": "Alternative",
  "singer/songwriter": "Singer-Songwriter",
};

function normalizeGenre(g: string | null | undefined): string | null {
  if (!g) return null;
  return GENRE_ALIASES[g.trim().toLowerCase()] ?? g.trim();
}

/**
 * "After Hours (Deluxe)", "After Hours (Remixes) - EP", "Dawn FM (Alternate
 * World)", "Save Your Tears - Single" → "after hours" / "dawn fm" / "save
 * your tears". Every bracketed qualifier goes: they mark re-issues and
 * variants of one record, which the shelf should show once. Dedupe key only.
 */
function albumKey(title: string): string {
  return title
    .toLowerCase()
    .replace(/\s+-\s+(single|ep)$/i, "")
    .replace(/\s*[([][^)\]]*[)\]]/g, "")
    .replace(/[\s,.;:]+$/, "")
    .trim();
}

/**
 * Is this artist only a guest on the track?
 *
 * When their name sits inside the title's own "feat." group — "Low Life
 * (feat. The Weeknd)" — the lead artist is someone else. The upstream
 * fetch already filters these out by iTunes artistId, but rows cached
 * before that existed have a 24 h life and no artistId to check, so the
 * same test runs at read time on the title.
 */
function isGuestAppearance(title: string, artistName: string): boolean {
  const name = artistName.trim().toLowerCase();
  if (!name) return false;
  for (const m of title.matchAll(/[([]([^)\]]*)[)\]]/g)) {
    const inner = m[1].toLowerCase();
    if (!/\b(feat|ft|featuring|with)\b/.test(inner)) continue;
    if (inner.includes(name)) return true;
  }
  return false;
}

/**
 * One row per song. iTunes lists a hit once per release it's on — the
 * single and the album cut of "Blinding Lights" both ranked — so the top
 * list showed it twice. Keyed on the title minus "(feat. …)"/"(Remix)"-style
 * qualifiers; the first (highest-ranked) copy wins.
 */
function dedupeTracks(list: TopTrack[]): TopTrack[] {
  const seen = new Set<string>();
  return list.filter((t) => {
    const key = t.title.toLowerCase().replace(/\s*[([][^)\]]*[)\]]/g, "").trim();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * The discography shelf, cleaned up: singles out (they already show up as
 * top tracks), and one entry per album — the plain release over its deluxe
 * or remastered re-issues. Falls back to the raw list when an artist has
 * nothing but singles, so the shelf never goes empty for them.
 */
function cleanAlbums(list: AlbumEntry[]): AlbumEntry[] {
  // Singles and remix packages ("Physical (Remixes) - EP") are both spin-offs
  // of a song rather than records in their own right.
  const isSpinOff = (a: AlbumEntry) =>
    /\s-\s+single$/i.test(a.title) || /\bremix(es)?\b/i.test(a.title);
  const pool = list.some((a) => !isSpinOff(a)) ? list.filter((a) => !isSpinOff(a)) : list;

  const byKey = new Map<string, AlbumEntry>();
  for (const a of pool) {
    const key = albumKey(a.title);
    const cur = byKey.get(key);
    // Shorter title = the original rather than "(Deluxe)"; tie → earlier date.
    if (
      !cur ||
      a.title.length < cur.title.length ||
      (a.title.length === cur.title.length && (a.releaseDate ?? "") < (cur.releaseDate ?? ""))
    ) {
      byKey.set(key, a);
    }
  }
  return [...byKey.values()].sort((a, b) =>
    (b.releaseDate ?? b.year ?? "").localeCompare(a.releaseDate ?? a.year ?? ""),
  );
}

/** Does this summary look like an article about a musician? */
function looksLikeMusician(s: WikiSummary | null): boolean {
  if (!s || !s.title) return false;
  // Disambiguation and given-name pages are the usual wrong answer for a
  // mononym. They carry generic imagery — "Habib" resolved to the Arabic
  // given-name page and put a mosque photo on the artist header.
  if (s.type && s.type !== "standard") return false;
  const blurb = `${s.description ?? ""} ${s.extract ?? ""}`.toLowerCase();
  if (/\b(name list|given name|surname|disambiguation)\b/.test(blurb)) return false;
  return /\b(singer|musician|composer|songwriter|rapper|band|vocalist|artist|music)\b/.test(
    blurb,
  );
}

/** "Sogand (singer)" → "sogand". The qualifier is Wikipedia's, not the name. */
function titleKey(s: string): string {
  return slugify(s.replace(/\s*\([^)]*\)\s*$/, ""));
}

/** Levenshtein distance. Names are short, so the plain two-row form is fine. */
function editDistance(a: string, b: string): number {
  const prev = new Array<number>(b.length + 1);
  const cur = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    cur[0] = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(
        prev[j] + 1,
        cur[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    for (let j = 0; j <= b.length; j++) prev[j] = cur[j];
  }
  return prev[b.length];
}

/**
 * Is this article plausibly about the artist we asked for?
 *
 * `looksLikeMusician` answers "is this a musician?", which is a different
 * question and let a confident impostor through: Wikipedia has no English
 * article for Sogand, and its top hit for "sogand singer" is Hayedeh — a real
 * singer, wrong person — so the profile rendered Hayedeh's portrait and
 * biography under Sogand's name.
 *
 * Exact equality would be too strict, because the search fallback exists to
 * rescue transliteration wobble ("Homayra" → "Homeyra") and stage names that
 * title to a fuller form ("Dariush" → "Dariush Eghbali"). So: allow a small
 * edit budget and a token-boundary prefix, reject everything else.
 */
function isSameArtist(query: string, title: string): boolean {
  const a = titleKey(query);
  const b = titleKey(title);
  if (!a || !b) return false;
  if (a === b) return true;

  const [longer, shorter] = a.length >= b.length ? [a, b] : [b, a];

  // "dariush" vs "dariush-eghbali". Length-guarded so a short mononym cannot
  // prefix-match a stranger who merely shares a first or last name.
  if (shorter.length >= 4) {
    const parts = longer.split("-");
    if (parts[0] === shorter || parts[parts.length - 1] === shorter) return true;
  }

  const budget = longer.length >= 6 ? 2 : 1;
  if (longer.length - shorter.length > budget) return false;
  return editDistance(a, b) <= budget;
}

async function fetchSummary(title: string): Promise<WikiSummary | null> {
  const encoded = encodeURIComponent(title.replace(/\s+/g, "_"));
  return httpJson<WikiSummary>(
    `https://en.wikipedia.org/api/rest_v1/page/summary/${encoded}`,
    4000,
  );
}

/**
 * Find the Wikipedia article for an artist.
 *
 * A direct title lookup is right when the name is unambiguous, and wrong in a
 * way that shows: mononyms like "Habib" or "Moein" land on the given-name
 * page, and a misspelling ("Homayra" for "Homeyra") 404s outright. Both cases
 * used to reach the UI as a confidently wrong profile.
 *
 * So: take a hit only when it reads like a musician AND carries this artist's
 * name. An artist with no English article — which is most of the Persian
 * catalogue — must come back null rather than borrowing someone else's page.
 */
async function wikipediaSummary(name: string): Promise<WikiSummary | null> {
  const direct = await fetchSummary(name);
  if (direct && looksLikeMusician(direct) && isSameArtist(name, direct.title ?? "")) {
    return direct;
  }

  // Ask for several candidates rather than one. When a name has no article of
  // its own the top hit is some other artist who merely mentions it, and a
  // genuine match — when there is one — often sits below that.
  const search = await httpJson<{ query?: { search?: { title: string }[] } }>(
    `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(
      `${name} singer`,
    )}&srlimit=5&format=json&origin=*`,
    4000,
  );
  const candidates = (search?.query?.search ?? []).filter((h) => isSameArtist(name, h.title));

  for (const candidate of candidates) {
    const viaSearch = await fetchSummary(candidate.title);
    if (looksLikeMusician(viaSearch)) return viaSearch;
  }

  // Neither route produced a musician page under this name. Returning null is
  // better than a wrong one: the profile then falls back to iTunes artwork and
  // no bio, instead of showing someone else's photo and life story.
  return null;
}


/* ─── Deezer: artist portraits ─────────────────────────────────────── */

type DeezerArtist = {
  id?: number;
  name?: string;
  nb_fan?: number;
  picture_big?: string;
  picture_xl?: string;
};

/**
 * A real photograph of the artist.
 *
 * Neither existing source reliably has one. Wikipedia only has a portrait for
 * artists notable enough to have an article — which excludes most of the
 * Persian catalogue — and iTunes has no artist imagery at all, so the profile
 * fell back to an album cover and showed a record sleeve where a face belongs.
 *
 * Deezer's search is key-less, reachable from this host, and returns square,
 * consistently framed press shots. It also carries `nb_fan`, a genuine
 * worldwide follower count.
 *
 * Two rules keep it honest, both learned the hard way:
 *
 *  1. The name must match EXACTLY, unlike the Wikipedia lookup which tolerates
 *     a fuller title. Deezer's index is full of unrelated artists who merely
 *     start with the same word: "Habib" returned Habib Koité, a Malian
 *     guitarist, and his photograph went out under the Persian singer's name.
 *     There is no penalty for being strict here — a rejected candidate falls
 *     through to the Wikipedia portrait, which for that artist was correct.
 *
 *  2. The picture URL has to actually serve bytes. Deezer mints a well-formed
 *     URL for artists it has no photo of, and that URL returns an empty body;
 *     accepting it produced a broken image AND suppressed the fallback.
 */
async function deezerArtist(name: string): Promise<DeezerArtist | null> {
  const url = new URL("https://api.deezer.com/search/artist");
  url.searchParams.set("q", name);
  url.searchParams.set("limit", "5");
  const body = await httpJson<{ data?: DeezerArtist[] }>(url.toString(), 6000);

  const wanted = slugify(name);
  const exact = (body?.data ?? [])
    .filter((a) => a.name && slugify(a.name) === wanted)
    // Duplicate entries for one artist are the sparse ones; the real profile
    // carries the audience.
    .sort((a, b) => (b.nb_fan ?? 0) - (a.nb_fan ?? 0));

  for (const candidate of exact) {
    const picture = candidate.picture_xl ?? candidate.picture_big ?? null;
    if (!picture) continue;
    if (await urlHasContent(picture)) return { ...candidate, picture_xl: picture };
    // Photo missing but the artist is right — keep the fan count, drop the
    // image so the caller moves on to Wikipedia for the portrait.
    return { ...candidate, picture_xl: undefined, picture_big: undefined };
  }
  return null;
}

/**
 * Fetch upstream profile from iTunes + Wikipedia and normalise it into
 * the shape stored in the DB cache. Never throws — returns a `fallback`
 * shell on any upstream failure so the cache row still gets written.
 */
/**
 * Build top tracks and albums from tracks we already hold.
 *
 * iTunes indexes some catalogues thinly — Persian artists especially — so a
 * lookup can come back empty for someone whose songs are sitting in our own
 * library. The page then said "we couldn't find a rich profile" while the
 * database held dozens of their tracks, which is the worst of both: no data
 * shown, and the impression that the artist is unknown.
 *
 * Matching is done by comparing slugs rather than raw strings so it lines up
 * exactly with the links the UI generates.
 */
async function ownCatalog(slug: string, searchTerm: string): Promise<{
  topTracks: TopTrack[];
  albums: AlbumEntry[];
  image: string | null;
}> {
  const empty = { topTracks: [], albums: [], image: null };
  try {
    const rows = await db
      .select()
      .from(tables.tracks)
      .where(ilike(tables.tracks.artist, `%${searchTerm}%`))
      .limit(300);

    const mine = rows.filter((r) => slugify(r.artist) === slug);
    if (mine.length === 0) return empty;

    const topTracks: TopTrack[] = mine.slice(0, 8).map((r) => ({
      id: r.id,
      title: r.title,
      album: r.album || "Single",
      artworkUrl: r.artworkUrl ?? null,
      previewUrl: null,
      durationSec: Math.round((r.durationMs ?? 0) / 1000) || 30,
      genre: normalizeGenre(r.genre),
    }));

    // One entry per distinct album, cover taken from the first track that
    // has one so a partially-tagged album still shows art.
    const byAlbum = new Map<string, { cover: string | null }>();
    for (const r of mine) {
      const name = (r.album || "").trim();
      if (!name) continue;
      const cur = byAlbum.get(name);
      if (!cur) byAlbum.set(name, { cover: r.artworkUrl ?? null });
      else if (!cur.cover && r.artworkUrl) cur.cover = r.artworkUrl;
    }
    const albums: AlbumEntry[] = [...byAlbum.entries()]
      .slice(0, 12)
      .map(([title, v]) => ({
        id: `own:album:${slugify(title)}`,
        title,
        coverUrl: v.cover,
        year: null,
        releaseDate: null,
      }));

    return {
      topTracks,
      albums,
      image: mine.find((r) => r.artworkUrl)?.artworkUrl ?? null,
    };
  } catch {
    // The profile is still worth rendering without this section.
    return empty;
  }
}

async function fetchProfile(slug: string): Promise<Omit<ArtistProfile, "ravibleFans">> {
  const searchTerm = slug.replace(/-/g, " ");

  // All three upstreams in parallel — Deezer adds a source, not latency.
  const [itArtist, wiki, deezer] = await Promise.all([
    itunesArtist(searchTerm),
    wikipediaSummary(searchTerm),
    deezerArtist(searchTerm),
  ]);

  const displayName =
    itArtist?.artistName ??
    wiki?.title ??
    searchTerm.replace(/\b\w/g, (c) => c.toUpperCase());

  let albums: ItAlbum[] = [];
  let tracks: ItTrack[] = [];
  if (itArtist) {
    const lookup = await itunesLookup(itArtist.artistId);
    albums = lookup.albums;
    tracks = lookup.tracks;
  }

  // Only pay for the DB read when iTunes gave us nothing to show.
  const own = tracks.length === 0 ? await ownCatalog(slug, searchTerm) : null;

  // Deezer leads: it is the only source that returns an actual press photo,
  // square and consistently framed, which is what an artist header wants.
  // Wikipedia portraits vary wildly in crop and vintage, and the album cover
  // below them is a last resort — a sleeve standing in for a face.
  const image =
    deezer?.picture_xl ??
    deezer?.picture_big ??
    wiki?.originalimage?.source ??
    wiki?.thumbnail?.source ??
    bumpArtwork(albums[0]?.artworkUrl100, 800) ??
    own?.image ??
    null;
  const bio = wiki?.extract ?? null;

  // `source` stays honest about where the biography and imagery came from.
  // Whether the page has anything to show is a separate question, answered by
  // topTracks/albums below — the UI keys its empty state off those.
  const source: ArtistProfile["source"] =
    itArtist && wiki ? "mixed" : itArtist ? "itunes" : wiki ? "wikipedia" : "fallback";

  return {
    slug,
    name: displayName,
    image,
    bio,
    bioUrl: wiki?.content_urls?.desktop?.page ?? null,
    fans: deezer?.nb_fan ?? 0,
    albumCount: albums.length || (own?.albums.length ?? 0),
    // iTunes when it has the artist, our own library when it doesn't.
    // Deduped before capping, so a repeated hit doesn't cost one of the 8.
    topTracks: tracks.length
      ? dedupeTracks(tracks.map<TopTrack>((t) => ({
          id: `itunes:${t.trackId}`,
          title: t.trackName ?? "Untitled",
          album: t.collectionName ?? "Single",
          artworkUrl: bumpArtwork(t.artworkUrl100, 300),
          previewUrl: t.previewUrl ?? null,
          durationSec: t.trackTimeMillis ? Math.round(t.trackTimeMillis / 1000) : 30,
          genre: normalizeGenre(t.primaryGenreName),
        }))).slice(0, 8)
      : (own?.topTracks ?? []),
    // Stored raw (singles included) — the notifications feed looks releases
    // up in this list by id. The page's cleaned shelf is derived in GET.
    albums: albums.length
      ? albums.slice(0, 50).map<AlbumEntry>((a) => ({
          id: `itunes:album:${a.collectionId}`,
          title: a.collectionName ?? "Album",
          coverUrl: bumpArtwork(a.artworkUrl100, 400),
          year: a.releaseDate ? a.releaseDate.slice(0, 4) : null,
          // Keep the full timestamp too — the feed dates releases by this.
          releaseDate: a.releaseDate ?? null,
        }))
      : (own?.albums ?? []),
    similar: [],
    source,
  };
}

async function ravibleFansOf(slug: string): Promise<number> {
  try {
    const rows = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(tables.artistFollows)
      .where(eq(tables.artistFollows.artistSlug, slug));
    return rows[0]?.n ?? 0;
  } catch {
    return 0;
  }
}

async function readCache(slug: string): Promise<Omit<ArtistProfile, "ravibleFans"> | null> {
  try {
    const rows = await db
      .select()
      .from(tables.artists)
      .where(eq(tables.artists.slug, slug))
      .limit(1);
    const row = rows[0];
    if (!row) return null;
    if (Date.now() - new Date(row.fetchedAt).getTime() > DB_TTL_MS) return null;
    return {
      slug: row.slug,
      name: row.name,
      image: row.image,
      bio: row.bio,
      bioUrl: row.bioUrl,
      fans: row.externalFans,
      albumCount: row.albumCount,
      topTracks: (row.topTracks as TopTrack[]) ?? [],
      albums: (row.albums as AlbumEntry[]) ?? [],
      similar: [],
      source: (row.source as ArtistProfile["source"]) ?? "fallback",
    };
  } catch (e) {
    console.warn("[artists] db cache read failed", (e as Error).message);
    return null;
  }
}

async function writeCache(profile: Omit<ArtistProfile, "ravibleFans">) {
  try {
    await db
      .insert(tables.artists)
      .values({
        slug: profile.slug,
        name: profile.name,
        image: profile.image,
        bio: profile.bio,
        bioUrl: profile.bioUrl,
        externalFans: profile.fans,
        albumCount: profile.albumCount,
        topTracks: profile.topTracks,
        albums: profile.albums,
        source: profile.source,
      })
      .onConflictDoUpdate({
        target: tables.artists.slug,
        set: {
          name: profile.name,
          image: profile.image,
          bio: profile.bio,
          bioUrl: profile.bioUrl,
          externalFans: profile.fans,
          albumCount: profile.albumCount,
          topTracks: profile.topTracks,
          albums: profile.albums,
          source: profile.source,
          fetchedAt: new Date(),
        },
      });
  } catch (e) {
    console.warn("[artists] db cache write failed", (e as Error).message);
  }
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ slug: string }> },
) {
  const ip = clientIp(req);
  const rl = await rateLimit(`artist:${ip}`, rateLimits.artist.max, rateLimits.artist.windowMs);
  if (!rl.ok) return err(429, "rate_limited");

  const { slug: raw } = await params;
  const slug = decodeURIComponent(raw).toLowerCase();

  // Hot path: in-process cache.
  const mem = MEM.get(slug);
  const fresh = mem && Date.now() - mem.at < MEM_TTL_MS ? mem.body : null;

  let profile = fresh;
  if (!profile) {
    // Warm cache: DB row from a previous instance / earlier hit.
    profile = await readCache(slug);
  }
  if (!profile) {
    // Cold: fetch upstream, then persist.
    profile = await fetchProfile(slug);
    await writeCache(profile);
  }
  MEMSet(slug, profile);

  const ravibleFans = await ravibleFansOf(slug);
  // Display cleanup happens here rather than at fetch time so it also covers
  // rows cached before it existed, and so the stored album list stays whole
  // for the notifications feed. Cleaned first, then capped — capping first
  // let a run of singles crowd the real albums out of the 12 slots.
  const shown = {
    ...profile,
    topTracks: (() => {
      const own = profile.topTracks.filter((t) => !isGuestAppearance(t.title, profile.name));
      // Never empty the shelf: an artist whose whole cached list reads as
      // guest spots keeps what we have rather than showing nothing.
      return dedupeTracks(own.length > 0 ? own : profile.topTracks).map((t) => ({
        ...t,
        genre: normalizeGenre(t.genre),
      }));
    })(),
    albums: cleanAlbums(profile.albums).slice(0, 12),
  };
  return NextResponse.json({ ...shown, ravibleFans } satisfies ArtistProfile);
}
