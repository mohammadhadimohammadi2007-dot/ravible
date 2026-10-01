import type { NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { currentUser } from "@/lib/auth/user";
import { verifyCsrf } from "@/lib/auth/csrf";
import { err, json, clientIp } from "@/lib/http";
import { rateLimit } from "@/lib/auth/rate-limit";
import { importPlaylistSchema } from "@/lib/validation";
import {
  coverToDataUrl,
  fetchPlaylist,
  parsePlaylistId,
  resolveSpotifyTrack,
  spotifyConfigured,
} from "@/lib/spotify";
import {
  lavalinkConfigured,
  loadPlaylistUrl,
  upsertLavalinkTrack,
} from "@/lib/lavalink";
import { db, tables } from "@/lib/db";
import {
  createPlaylist,
  POSITION_STEP,
  PlaylistError,
  MAX_TRACKS_PER_PLAYLIST,
} from "@/lib/playlists";
import { audit } from "@/lib/audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Spotify pagination + N track resolutions → this can run for a while.
export const maxDuration = 60;

/**
 * POST /api/playlists/import  { source: "spotify" | "soundcloud", url: "..." }
 *
 * Idempotent per (owner, source, sourceId): re-importing the same playlist
 * updates the existing row and replaces its track set. This is what a user
 * would expect from a "sync" button anyway.
 *
 * All exceptions are caught and returned as JSON error bodies so the client
 * never gets a bare http_500. Raw exception text stays server-side — it can
 * carry upstream URLs, credentials in query strings and library internals —
 * and is logged for `docker logs modify-web | grep [playlist-import]`. The
 * client receives a stable error code plus, where useful, copy we wrote.
 */
export async function POST(req: NextRequest) {
  try {
    return await handle(req);
  } catch (e) {
    console.error("[playlist-import] unhandled:", e);
    return err(500, "import_failed");
  }
}

async function handle(req: NextRequest) {
  if (!(await verifyCsrf(req.headers.get("x-csrf-token")))) return err(403, "bad_csrf");
  const user = await currentUser();
  if (!user) return err(401, "unauthenticated");

  const ip = clientIp(req);
  const rl = await rateLimit(`playlist-import:${user.id}:${ip}`, 10, 60 * 60 * 1000);
  if (!rl.ok) return err(429, "rate_limited");

  const body = await req.json().catch(() => null);
  const parsed = importPlaylistSchema.safeParse(body);
  if (!parsed.success) return err(400, "invalid_input");

  if (parsed.data.source === "spotify") return importSpotify(user.id, parsed.data.url);
  if (parsed.data.source === "soundcloud") return importSoundCloud(user.id, parsed.data.url);
  return err(400, "unsupported_source");
}

/* ─── Spotify ─────────────────────────────────────────────────────── */

async function importSpotify(userId: string, url: string) {
  // No credential gate here any more: fetchPlaylist falls back to the public
  // embed page, which needs no token at all. Credentials still give the
  // better path (full pagination) when they work, so their absence is worth
  // a log line but not a refusal.
  if (!spotifyConfigured()) {
    console.warn("[playlist-import][spotify] no credentials — embed path only");
  }

  const spotifyId = parsePlaylistId(url);
  if (!spotifyId) return err(400, "unrecognised_url", "That doesn't look like a Spotify playlist URL.");

  const t0 = Date.now();
  let playlist;
  try {
    playlist = await fetchPlaylist(spotifyId);
  } catch (e) {
    const msg = (e as Error).message;
    console.error("[playlist-import][spotify] fetch failed:", msg);
    if (msg === "spotify_not_found")
      return err(
        404,
        "spotify_not_found",
        "Spotify says this playlist doesn't exist or isn't public. Make sure the playlist is set to Public.",
      );
    if (msg === "spotify_unauthorized")
      return err(500, "spotify_auth", "Spotify rejected the credentials — double-check SPOTIFY_CLIENT_ID/SECRET.");
    return err(502, "spotify_upstream", "Spotify didn't respond as expected. Try again in a moment.");
  }
  console.log(`[playlist-import][spotify] fetched ${playlist.tracks.length} tracks in ${Date.now() - t0}ms`);

  const tracks = playlist.tracks.slice(0, MAX_TRACKS_PER_PLAYLIST);

  // Upserts are DB-only (no external network) — one big Promise.all is
  // safe and finishes in <1s for a ~500-track playlist. Audio resolution
  // happens lazily on first play via /api/tracks/stream?q=…
  const t1 = Date.now();
  const resolved: (string | null)[] = await Promise.all(
    tracks.map((t) =>
      resolveSpotifyTrack(t).catch((e) => {
        console.warn("[playlist-import][spotify] track upsert failed:", (e as Error).message);
        return null;
      }),
    ),
  );
  console.log(`[playlist-import][spotify] upserted tracks in ${Date.now() - t1}ms`);

  const t2 = Date.now();
  let coverData: string | null = null;
  if (playlist.coverUrl) {
    coverData = await coverToDataUrl(playlist.coverUrl).catch(() => null);
  }
  console.log(`[playlist-import][spotify] cover in ${Date.now() - t2}ms (${coverData ? "hit" : "miss"})`);

  return commitImport({
    userId,
    source: "spotify",
    sourceId: spotifyId,
    name: playlist.name,
    description: playlist.description,
    coverData,
    trackIds: resolved,
    requested: tracks.length,
  });
}

/* ─── SoundCloud (via Lavalink) ────────────────────────────────────── */

async function importSoundCloud(userId: string, url: string) {
  if (!lavalinkConfigured()) {
    return err(
      501,
      "lavalink_not_configured",
      "SoundCloud import needs Lavalink up — set LAVALINK_URL + LAVALINK_PASSWORD.",
    );
  }

  const clean = url.trim();
  if (!/^https?:\/\/(www\.|m\.|on\.)?soundcloud\.com\//i.test(clean)) {
    return err(400, "unrecognised_url", "Paste a full soundcloud.com/... URL for a set/playlist.");
  }

  let loaded;
  try {
    loaded = await loadPlaylistUrl(clean, MAX_TRACKS_PER_PLAYLIST);
  } catch (e) {
    console.error("[playlist-import][soundcloud] load failed:", (e as Error).message);
    return err(502, "lavalink_upstream", "Couldn't reach SoundCloud. Try again in a moment.");
  }
  if (!loaded) {
    return err(404, "not_a_playlist", "That URL didn't resolve to a SoundCloud playlist / set.");
  }

  const resolved: string[] = [];
  for (const t of loaded.tracks) {
    try {
      resolved.push(await upsertLavalinkTrack(t));
    } catch (e) {
      console.warn("[playlist-import][soundcloud] upsert failed:", (e as Error).message);
    }
  }

  // SoundCloud sets don't ship a stable id we can extract from the URL —
  // we key the upsert on the URL itself, capped to fit the column.
  const sourceId = clean.slice(0, 128);

  return commitImport({
    userId,
    source: "soundcloud",
    sourceId,
    name: loaded.name,
    description: "",
    coverData: null,
    trackIds: resolved,
    requested: loaded.tracks.length,
  });
}

/* ─── Shared commit ────────────────────────────────────────────────── */

async function commitImport(input: {
  userId: string;
  source: "spotify" | "soundcloud";
  sourceId: string;
  name: string;
  description: string;
  coverData: string | null;
  trackIds: (string | null)[];
  requested: number;
}) {
  const uniq: string[] = [];
  const seen = new Set<string>();
  for (const id of input.trackIds) {
    if (!id || seen.has(id)) continue;
    seen.add(id);
    uniq.push(id);
  }

  const [existing] = await db
    .select({ id: tables.playlists.id })
    .from(tables.playlists)
    .where(
      and(
        eq(tables.playlists.ownerId, input.userId),
        eq(tables.playlists.importSource, input.source),
        eq(tables.playlists.importSourceId, input.sourceId),
      ),
    )
    .limit(1);

  let playlistId: string;
  if (existing) {
    playlistId = existing.id;
    await db
      .update(tables.playlists)
      .set({
        name: input.name.slice(0, 120),
        description: (input.description ?? "").slice(0, 2000),
        coverData: input.coverData ?? undefined,
        updatedAt: new Date(),
      })
      .where(eq(tables.playlists.id, playlistId));
    await db.delete(tables.playlistTracks).where(eq(tables.playlistTracks.playlistId, playlistId));
  } else {
    try {
      const row = await createPlaylist({
        ownerId: input.userId,
        name: input.name,
        description: input.description,
        coverData: input.coverData,
        visibility: "private",
        importSource: input.source,
        importSourceId: input.sourceId,
      });
      playlistId = row.id;
    } catch (e) {
      if (e instanceof PlaylistError) return err(409, e.code, e.message);
      throw e;
    }
  }

  if (uniq.length > 0) {
    await db.insert(tables.playlistTracks).values(
      uniq.map((trackId, i) => ({
        playlistId,
        trackId,
        addedByUserId: input.userId,
        position: (i + 1) * POSITION_STEP,
      })),
    );
  }

  await audit("playlist.imported", {
    userId: input.userId,
    metadata: {
      playlistId,
      source: input.source,
      sourceId: input.sourceId,
      imported: uniq.length,
      requested: input.requested,
    },
  });

  console.log(`[playlist-import] ${input.source} ok: ${uniq.length}/${input.requested} tracks → ${playlistId}`);

  return json({
    ok: true,
    playlistId,
    imported: uniq.length,
    requested: input.requested,
    skipped: input.requested - uniq.length,
  });
}
