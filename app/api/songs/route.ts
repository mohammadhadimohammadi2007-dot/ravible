import { NextRequest, NextResponse } from "next/server";
import type { Song } from "@/lib/mock-data";
import { rateLimit, rateLimits } from "@/lib/auth/rate-limit";
import { clientIp, err, json } from "@/lib/http";

/**
 * iTunes Search API — free, no auth, ~500ms latency, and every music result
 * ships with a legal 30-second `previewUrl` that plays directly in a browser
 * <audio> element. Perfect for a listening-together prototype without
 * fighting YouTube's ToS.
 *
 * Docs: https://developer.apple.com/library/archive/documentation/AudioVideo/Conceptual/iTuneSearchAPI/
 */

type ItunesResult = {
  trackId?: number;
  wrapperType?: string;
  kind?: string;
  trackName?: string;
  artistName?: string;
  collectionName?: string;
  trackTimeMillis?: number;
  primaryGenreName?: string;
  artworkUrl100?: string;
  artworkUrl60?: string;
  previewUrl?: string;
};

function toSong(r: ItunesResult): Song | null {
  if (!r.previewUrl || !r.trackId || !r.trackName || !r.artistName) return null;
  const artwork =
    r.artworkUrl100?.replace(/\/(\d+)x\1bb?\.(jpg|png)/i, "/600x600bb.$2") ??
    r.artworkUrl60;
  // Full-track duration comes from iTunes metadata; the actual audio is
  // resolved through /api/tracks/stream (YouTube) with the 30-sec iTunes
  // preview kept as a fallback if resolution fails.
  const fullDuration = r.trackTimeMillis ? Math.round(r.trackTimeMillis / 1000) : 30;
  const query = `${r.trackName} ${r.artistName}`;
  const trackId = `itunes:${r.trackId}`;
  return {
    id: trackId,
    title: r.trackName,
    artist: r.artistName,
    album: r.collectionName ?? "Single",
    durationSec: fullDuration,
    genre: r.primaryGenreName ?? "Music",
    artworkUrl: artwork,
    previewUrl: r.previewUrl,
    // Canonical metadata rides along so the server-side candidate
    // matching layer (Pass 8) can score YouTube hits against the real
    // (title, artist, duration) instead of blindly taking `ytsearch1:`'s
    // first result. Pre-Pass-8 callers that don't send these still work
    // — the resolver falls back to the classic ladder.
    streamUrl:
      `/api/tracks/stream?q=${encodeURIComponent(query)}` +
      `&t=${encodeURIComponent(trackId)}` +
      `&title=${encodeURIComponent(r.trackName)}` +
      `&artist=${encodeURIComponent(r.artistName)}` +
      `&d=${fullDuration}`,
  };
}

async function searchItunes(term: string): Promise<Song[]> {
  const url = new URL("https://itunes.apple.com/search");
  url.searchParams.set("term", term);
  url.searchParams.set("media", "music");
  url.searchParams.set("entity", "song");
  url.searchParams.set("limit", "30");
  // iTunes' CDN caches aggressively; a short TTL keeps searches fresh.
  const res = await fetch(url.toString(), {
    next: { revalidate: 60 },
    headers: { Accept: "application/json" },
  });
  if (!res.ok) return [];
  const body = (await res.json()) as { results: ItunesResult[] };
  return body.results.map(toSong).filter((s): s is Song => s !== null);
}

const CURATED_FALLBACK = [
  "midnight electronic",
  "indie chill",
  "alt pop 2020s",
  "lofi study",
];

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  // Cap query length so we never round-trip absurd strings to iTunes / spend
  // memory on a hostile 4KB search term.
  const q = (searchParams.get("q") ?? "").trim().slice(0, 120);
  const genre = (searchParams.get("genre") ?? "").trim().slice(0, 32);

  const ip = clientIp(req);
  const rl = await rateLimit(`search:${ip}`, rateLimits.search.max, rateLimits.search.windowMs);
  if (!rl.ok) return err(429, "rate_limited");

  const term = q || (genre && genre !== "All" ? genre : CURATED_FALLBACK[Math.floor(Math.random() * CURATED_FALLBACK.length)]);

  try {
    const songs = await searchItunes(term);
    const res = json({ songs, total: songs.length, source: "itunes", query: term });
    // Browser + shared-cache hint. Same term → served from cache for a minute,
    // then revalidated in the background. iTunes catalog is stable so a stale
    // hit for a search result is fine.
    res.headers.set(
      "Cache-Control",
      "public, max-age=60, s-maxage=300, stale-while-revalidate=3600",
    );
    return res;
  } catch (e) {
    console.warn("[/api/songs] iTunes fetch failed:", (e as Error).message);
    return json({ songs: [], total: 0, source: "error", query: term });
  }
}
