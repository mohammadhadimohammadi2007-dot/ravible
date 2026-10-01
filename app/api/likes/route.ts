import { NextRequest } from "next/server";
import { z } from "zod";
import { and, desc, eq } from "drizzle-orm";
import { db, tables } from "@/lib/db";
import { currentUser } from "@/lib/auth/user";
import { verifyCsrf } from "@/lib/auth/csrf";
import { rateLimit, rateLimits } from "@/lib/auth/rate-limit";
import { err, json } from "@/lib/http";
import type { Song } from "@/lib/mock-data";
import { warmFilePaths } from "@/lib/tg-stream";
import { buildStreamUrl } from "@/lib/stream-url";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Per-user liked songs, backed by Postgres.
 *
 *   GET    /api/likes            → list current user's likes (newest first)
 *   POST   /api/likes            → like a song (body: Song). Upserts track row
 *                                  so the metadata (title, artist, artwork,
 *                                  duration, preview) survives on the server.
 *   DELETE /api/likes?trackId=X  → unlike a song
 *
 * The `likes` table (user_id, track_id) is composite-PK'd, so a duplicate
 * POST is a no-op. Anonymous users get a 401 and the client falls back to
 * localStorage-only likes.
 */

// streamUrl is intentionally NOT accepted — it's always the relative path
// /api/tracks/stream?q=<title+artist>, so the server derives it in
// trackToSong() from the row it already owns. Requiring z.string().url() here
// used to reject every like because Zod's .url() rejects relative paths.
const songSchema = z.object({
  id: z.string().min(1).max(120),
  title: z.string().min(1).max(200),
  artist: z.string().min(1).max(160),
  album: z.string().max(160).optional().default(""),
  durationSec: z.number().int().nonnegative().max(24 * 60 * 60),
  genre: z.string().max(32).optional().default("Music"),
  artworkUrl: z.string().max(1024).optional(),
  previewUrl: z.string().max(1024).optional(),
});

function trackToSong(t: typeof tables.tracks.$inferSelect): Song {
  const isTgUpload = t.source === "tg";
  return {
    id: t.id,
    title: t.title,
    artist: t.artist,
    album: t.album ?? "",
    durationSec: Math.round(t.durationMs / 1000),
    genre: t.genre ?? "Music",
    artworkUrl: t.artworkUrl ?? undefined,
    // We stash the iTunes 30-sec preview in sourceUri when source="itunes"
    // so it's available as a fallback if the full-track stream fails.
    previewUrl: t.source === "itunes" ? (t.sourceUri ?? undefined) : undefined,
    streamUrl: isTgUpload
      ? `/api/tg-stream/${encodeURIComponent(t.id)}`
      : buildStreamUrl({ id: t.id, title: t.title, artist: t.artist, durationSec: t.durationMs / 1000 }),
  };
}

export async function GET(_req: NextRequest) {
  const user = await currentUser();
  if (!user) return err(401, "unauthenticated");

  const rows = await db
    .select({
      track: tables.tracks,
      createdAt: tables.likes.createdAt,
    })
    .from(tables.likes)
    .innerJoin(tables.tracks, eq(tables.tracks.id, tables.likes.trackId))
    .where(eq(tables.likes.userId, user.id))
    .orderBy(desc(tables.likes.createdAt));

  // Fire-and-forget: warm the Telegram file_path cache for any user
  // uploads in the list so the first play skips the ~270ms getFile hop.
  warmFilePaths(rows.filter((r) => r.track.source === "tg").map((r) => r.track.sourceUri ?? null));

  return json({ songs: rows.map((r) => trackToSong(r.track)) });
}

export async function POST(req: NextRequest) {
  if (!(await verifyCsrf(req.headers.get("x-csrf-token")))) return err(403, "bad_csrf");
  const user = await currentUser();
  if (!user) return err(401, "unauthenticated");

  const rl = await rateLimit(`likes:${user.id}`, rateLimits.api.max, rateLimits.api.windowMs);
  if (!rl.ok) return err(429, "rate_limited");

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return err(400, "invalid_json");
  }
  const parsed = songSchema.safeParse(body);
  if (!parsed.success) return err(400, "invalid_payload", parsed.error.message);
  const song = parsed.data;

  // Upsert track metadata first — the like row FKs into tracks.id, so the
  // track must exist before we can insert the like. onConflictDoUpdate keeps
  // metadata fresh (artwork URLs rotate, titles get corrected).
  await db
    .insert(tables.tracks)
    .values({
      id: song.id,
      title: song.title,
      artist: song.artist,
      album: song.album,
      durationMs: song.durationSec * 1000,
      genre: song.genre,
      artworkUrl: song.artworkUrl,
      source: song.previewUrl ? "itunes" : "search",
      sourceUri: song.previewUrl,
    })
    .onConflictDoUpdate({
      target: tables.tracks.id,
      set: {
        title: song.title,
        artist: song.artist,
        album: song.album,
        durationMs: song.durationSec * 1000,
        genre: song.genre,
        artworkUrl: song.artworkUrl,
        sourceUri: song.previewUrl,
      },
    });

  await db
    .insert(tables.likes)
    .values({ userId: user.id, trackId: song.id })
    .onConflictDoNothing();

  return json({ ok: true });
}

export async function DELETE(req: NextRequest) {
  if (!(await verifyCsrf(req.headers.get("x-csrf-token")))) return err(403, "bad_csrf");
  const user = await currentUser();
  if (!user) return err(401, "unauthenticated");

  const trackId = req.nextUrl.searchParams.get("trackId")?.trim();
  if (!trackId) return err(400, "missing_track_id");

  await db
    .delete(tables.likes)
    .where(and(eq(tables.likes.userId, user.id), eq(tables.likes.trackId, trackId)));

  return json({ ok: true });
}
