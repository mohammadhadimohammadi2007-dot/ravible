import { NextRequest, NextResponse } from "next/server";
import { setDefaultResultOrder } from "node:dns";
import { rateLimit, rateLimits } from "@/lib/auth/rate-limit";
import { clientIp, err } from "@/lib/http";

/**
 * Album detail — iTunes lookup by collection id. Returns the album header
 * + every track on it (each with a 30 s preview + full-duration metadata).
 *
 * The route accepts either a bare numeric id or the encoded id we use in
 * URLs (`itunes:album:12345`), so the album page can pass whichever it
 * happens to have.
 */

try {
  setDefaultResultOrder("ipv4first");
} catch {}

export const dynamic = "force-dynamic";
export const revalidate = 0;

type AlbumProfile = {
  id: string;
  title: string;
  artist: string;
  artistId: number | null;
  coverUrl: string | null;
  year: string | null;
  genre: string | null;
  trackCount: number;
  tracks: {
    id: string;
    title: string;
    trackNumber: number;
    durationSec: number;
    previewUrl: string | null;
    artworkUrl: string | null;
    album: string;
    artist: string;
  }[];
};

type ItAlbum = {
  wrapperType: string;
  collectionType?: string;
  collectionId?: number;
  collectionName?: string;
  artistId?: number;
  artistName?: string;
  artworkUrl100?: string;
  primaryGenreName?: string;
  releaseDate?: string;
  trackCount?: number;
};
type ItTrack = {
  wrapperType: string;
  trackId?: number;
  trackName?: string;
  trackNumber?: number;
  trackTimeMillis?: number;
  previewUrl?: string;
  artworkUrl100?: string;
  collectionName?: string;
  artistName?: string;
};

const CACHE = new Map<string, { at: number; body: AlbumProfile | null }>();
const TTL_MS = 6 * 60 * 60 * 1000;

/**
 * Bounded in-process cache.
 *
 * The map only ever grew: the TTL was checked when reading but an expired
 * entry was never removed, so one slot was held for every album id ever
 * requested — and a miss writes an entry too (as `body: null`), so a run of
 * nonsense ids grew it just as fast as real traffic. Sweeping on write keeps
 * it flat without a timer; the size cap is the backstop for a burst of unique
 * ids inside one TTL window.
 */
const CACHE_MAX_ENTRIES = 500;

function cacheSet(id: string, body: AlbumProfile | null) {
  const now = Date.now();
  for (const [k, v] of CACHE) {
    if (now - v.at > TTL_MS) CACHE.delete(k);
  }
  if (CACHE.size >= CACHE_MAX_ENTRIES) {
    // Map preserves insertion order, so the front is the oldest write.
    const oldest = CACHE.keys().next().value;
    if (oldest !== undefined) CACHE.delete(oldest);
  }
  CACHE.set(id, { at: now, body });
}

async function httpJson<T>(url: string): Promise<T | null> {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), 6000);
  try {
    const r = await fetch(url, {
      cache: "no-store",
      signal: ac.signal,
      headers: {
        Accept: "application/json",
        "User-Agent": "RavibleMusic/1.0 (+https://ravible.local)",
      },
    });
    if (!r.ok) return null;
    return (await r.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

function bumpArtwork(url: string | undefined | null, size = 600): string | null {
  if (!url) return null;
  return url.replace(/\/(\d+)x\1(bb)?(-\d+)?\.(jpg|png|jpeg)/i, `/${size}x${size}bb.$4`);
}

function parseId(raw: string): string | null {
  const decoded = decodeURIComponent(raw);
  // Accept either "12345" or "itunes:album:12345".
  const match = decoded.match(/(\d+)$/);
  return match ? match[1] : null;
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const ip = clientIp(req);
  const rl = await rateLimit(`album:${ip}`, rateLimits.search.max, rateLimits.search.windowMs);
  if (!rl.ok) return err(429, "rate_limited");

  const { id: raw } = await params;
  const id = parseId(raw);
  if (!id) {
    return NextResponse.json({ error: "bad_id" }, { status: 400 });
  }

  const cached = CACHE.get(id);
  if (cached && Date.now() - cached.at < TTL_MS) {
    if (!cached.body) return NextResponse.json({ error: "not_found" }, { status: 404 });
    return NextResponse.json(cached.body);
  }

  const url = new URL("https://itunes.apple.com/lookup");
  url.searchParams.set("id", id);
  url.searchParams.set("entity", "song");
  url.searchParams.set("limit", "200");

  const body = await httpJson<{ results: (ItAlbum | ItTrack)[] }>(url.toString());
  const results = body?.results ?? [];

  const album = results.find(
    (r): r is ItAlbum => (r as ItAlbum).wrapperType === "collection",
  );
  const rawTracks = results.filter(
    (r): r is ItTrack => (r as ItTrack).wrapperType === "track",
  );

  if (!album) {
    cacheSet(id, null);
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }

  const tracks = rawTracks
    .filter((t) => t.previewUrl && t.trackId && t.trackName)
    .sort((a, b) => (a.trackNumber ?? 0) - (b.trackNumber ?? 0))
    .map((t) => ({
      id: `itunes:${t.trackId}`,
      title: t.trackName ?? "Untitled",
      trackNumber: t.trackNumber ?? 0,
      durationSec: t.trackTimeMillis ? Math.round(t.trackTimeMillis / 1000) : 30,
      previewUrl: t.previewUrl ?? null,
      artworkUrl: bumpArtwork(t.artworkUrl100 ?? album.artworkUrl100, 300),
      album: t.collectionName ?? album.collectionName ?? "Album",
      artist: t.artistName ?? album.artistName ?? "Unknown",
    }));

  const profile: AlbumProfile = {
    id: `itunes:album:${album.collectionId}`,
    title: album.collectionName ?? "Album",
    artist: album.artistName ?? "Unknown",
    artistId: album.artistId ?? null,
    coverUrl: bumpArtwork(album.artworkUrl100, 600),
    year: album.releaseDate ? album.releaseDate.slice(0, 4) : null,
    genre: album.primaryGenreName ?? null,
    trackCount: album.trackCount ?? tracks.length,
    tracks,
  };

  cacheSet(id, profile);
  return NextResponse.json(profile);
}
