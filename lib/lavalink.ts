/**
 * Lavalink v4 REST client.
 *
 * Lavalink's audio pipeline sends Opus/UDP frames to Discord voice endpoints
 * and is not consumable by a browser. This client uses ONLY the resolution
 * layer (loadtracks + decodetrack) to fetch searchable metadata. Actual
 * browser playback is handled by our audio bridge (lib/audio-bridge.ts) which
 * takes the resolved source URI and streams audio directly to <audio>.
 */

import { db, tables } from "@/lib/db";
import { eq } from "drizzle-orm";
import { env } from "./env";

export type LavalinkTrack = {
  encoded: string;
  info: {
    identifier: string;
    isSeekable: boolean;
    author: string;
    length: number; // ms
    isStream: boolean;
    position: number;
    title: string;
    uri?: string;
    artworkUrl?: string;
    isrc?: string | null;
    sourceName?: string;
  };
};

type LoadResponse =
  | { loadType: "track"; data: LavalinkTrack }
  | { loadType: "search"; data: LavalinkTrack[] }
  | { loadType: "playlist"; data: { info: unknown; tracks: LavalinkTrack[] } }
  | { loadType: "empty"; data: null }
  | { loadType: "error"; data: { message: string; severity: string; cause?: string } };

export function lavalinkConfigured() {
  return !!env.LAVALINK_URL && !!env.LAVALINK_PASSWORD;
}

async function lavalinkFetch(path: string, init?: RequestInit) {
  if (!lavalinkConfigured()) throw new Error("lavalink_not_configured");
  const url = env.LAVALINK_URL!.replace(/\/$/, "");
  const res = await fetch(`${url}${path}`, {
    ...init,
    headers: {
      Authorization: env.LAVALINK_PASSWORD!,
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
    cache: "no-store",
  });
  if (!res.ok) {
    throw new Error(`lavalink ${res.status}: ${res.statusText}`);
  }
  return res;
}

/**
 * Search or resolve. `query` can be a URL (direct load) or free text (search).
 * When free text, we prefix with the configured search source.
 */
export async function loadTracks(query: string): Promise<LavalinkTrack[]> {
  if (!lavalinkConfigured()) return [];
  const looksLikeUrl = /^https?:\/\//i.test(query);
  const identifier = looksLikeUrl ? query : `${env.LAVALINK_SEARCH_PREFIX}:${query}`;
  const res = await lavalinkFetch(`/v4/loadtracks?identifier=${encodeURIComponent(identifier)}`);
  const body = (await res.json()) as LoadResponse;
  switch (body.loadType) {
    case "search":
      return body.data.slice(0, 25);
    case "track":
      return [body.data];
    case "playlist":
      return body.data.tracks.slice(0, 100);
    case "empty":
      return [];
    case "error":
      console.warn("[lavalink] load error:", body.data);
      return [];
    default:
      return [];
  }
}

/**
 * Direct-load a playlist URL (SoundCloud sets, YouTube playlists, ...).
 * Returns the playlist info + tracks (uncapped), or null if the URL didn't
 * resolve to a playlist. `loadTracks` intentionally trims tracks to keep
 * search responses small — this variant keeps them all for the import
 * pipeline. Cap the raw upstream to protect us from hostile inputs.
 */
export type PlaylistLoad = {
  name: string;
  tracks: LavalinkTrack[];
};

export async function loadPlaylistUrl(url: string, hardCap = 2000): Promise<PlaylistLoad | null> {
  if (!lavalinkConfigured()) throw new Error("lavalink_not_configured");
  const res = await lavalinkFetch(`/v4/loadtracks?identifier=${encodeURIComponent(url)}`);
  const body = (await res.json()) as LoadResponse;
  if (body.loadType !== "playlist") return null;
  const info = body.data.info as { name?: string } | undefined;
  return {
    name: info?.name ?? "Imported playlist",
    tracks: body.data.tracks.slice(0, hardCap),
  };
}

/**
 * Insert-or-update a single Lavalink-resolved track. Returns the row id.
 * Same shape as the inner loop of `searchAndCache`, extracted so callers
 * that resolve tracks one-by-one (playlist import) can reuse it.
 */
export async function upsertLavalinkTrack(t: LavalinkTrack): Promise<string> {
  const id = `ll:${t.info.sourceName ?? "src"}:${t.info.identifier}`;
  await db
    .insert(tables.tracks)
    .values({
      id,
      title: t.info.title.slice(0, 200),
      artist: (t.info.author ?? "Unknown").slice(0, 160),
      album: (t.info.sourceName ?? "").slice(0, 160),
      durationMs: t.info.length,
      genre: labelForSource(t.info.sourceName),
      artworkUrl: t.info.artworkUrl ?? null,
      source: (t.info.sourceName ?? "unknown").toLowerCase(),
      sourceUri: t.info.uri ?? null,
      encoded: t.encoded,
    })
    .onConflictDoUpdate({
      target: tables.tracks.id,
      set: {
        title: t.info.title.slice(0, 200),
        artist: (t.info.author ?? "Unknown").slice(0, 160),
        durationMs: t.info.length,
        artworkUrl: t.info.artworkUrl ?? null,
        sourceUri: t.info.uri ?? null,
        encoded: t.encoded,
      },
    });
  return id;
}

export async function decodeTrack(encoded: string): Promise<LavalinkTrack | null> {
  if (!lavalinkConfigured()) return null;
  const res = await lavalinkFetch(`/v4/decodetrack?encodedTrack=${encodeURIComponent(encoded)}`);
  return res.json();
}

/**
 * Search + cache to DB. Returns rows that mirror the `tracks` table so the
 * frontend gets stable IDs it can use in queues / likes.
 */
export type CachedTrack = typeof tables.tracks.$inferSelect;

export async function searchAndCache(query: string): Promise<CachedTrack[]> {
  const tracks = await loadTracks(query);
  if (tracks.length === 0) return [];

  const rows: CachedTrack[] = [];
  for (const t of tracks) {
    const id = `ll:${t.info.sourceName ?? "src"}:${t.info.identifier}`;
    const [row] = await db
      .insert(tables.tracks)
      .values({
        id,
        title: t.info.title.slice(0, 200),
        artist: (t.info.author ?? "Unknown").slice(0, 160),
        album: (t.info.sourceName ?? "").slice(0, 160),
        durationMs: t.info.length,
        genre: labelForSource(t.info.sourceName),
        artworkUrl: t.info.artworkUrl ?? null,
        source: (t.info.sourceName ?? "unknown").toLowerCase(),
        sourceUri: t.info.uri ?? null,
        encoded: t.encoded,
      })
      .onConflictDoUpdate({
        target: tables.tracks.id,
        set: {
          title: t.info.title.slice(0, 200),
          artist: (t.info.author ?? "Unknown").slice(0, 160),
          durationMs: t.info.length,
          artworkUrl: t.info.artworkUrl ?? null,
          sourceUri: t.info.uri ?? null,
          encoded: t.encoded,
        },
      })
      .returning();
    rows.push(row);
  }
  return rows;
}

export async function getCachedTrack(id: string): Promise<CachedTrack | null> {
  const [row] = await db.select().from(tables.tracks).where(eq(tables.tracks.id, id)).limit(1);
  return row ?? null;
}

function labelForSource(source?: string) {
  switch ((source || "").toLowerCase()) {
    case "youtube":
    case "youtubemusic":
      return "YouTube";
    case "soundcloud":
      return "SoundCloud";
    case "spotify":
      return "Spotify";
    case "deezer":
      return "Deezer";
    case "bandcamp":
      return "Bandcamp";
    default:
      return "Search";
  }
}
