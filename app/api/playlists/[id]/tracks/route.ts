import type { NextRequest } from "next/server";
import { currentUser } from "@/lib/auth/user";
import { verifyCsrf } from "@/lib/auth/csrf";
import { err, json } from "@/lib/http";
import { addPlaylistTrackSchema } from "@/lib/validation";
import { addTrackToPlaylist, removeTrackFromPlaylist } from "@/lib/playlists";
import { db, tables } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/playlists/:id/tracks  → append a track to the playlist. Upserts
 * the track row from the payload first (same shape as /api/likes) so the
 * junction FK is satisfied even for tracks we haven't seen yet.
 * DELETE /api/playlists/:id/tracks?trackId=… → remove one.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  if (!(await verifyCsrf(req.headers.get("x-csrf-token")))) return err(403, "bad_csrf");
  const user = await currentUser();
  if (!user) return err(401, "unauthenticated");
  const { id } = await ctx.params;

  const body = await req.json().catch(() => null);
  const parsed = addPlaylistTrackSchema.safeParse(body);
  if (!parsed.success) return err(400, "invalid_input", parsed.error.message);
  const song = parsed.data.track;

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
        artworkUrl: song.artworkUrl,
        sourceUri: song.previewUrl,
      },
    });

  const res = await addTrackToPlaylist({
    playlistId: id,
    ownerId: user.id,
    trackId: song.id,
    addedBy: user.id,
  });
  if (!res.ok) {
    const status = res.error === "not_found" ? 404 : res.error === "playlist_full" ? 409 : 409;
    return err(status, res.error);
  }
  return json({ ok: true });
}

export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  if (!(await verifyCsrf(req.headers.get("x-csrf-token")))) return err(403, "bad_csrf");
  const user = await currentUser();
  if (!user) return err(401, "unauthenticated");
  const { id } = await ctx.params;

  const trackId = req.nextUrl.searchParams.get("trackId")?.trim();
  if (!trackId) return err(400, "missing_track_id");

  const ok = await removeTrackFromPlaylist({
    playlistId: id,
    ownerId: user.id,
    trackId,
  });
  if (!ok) return err(404, "not_found");
  return json({ ok: true });
}
