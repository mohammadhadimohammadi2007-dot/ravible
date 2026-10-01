import { eq } from "drizzle-orm";
import { db, tables } from "@/lib/db";
import { err, json } from "@/lib/http";

/**
 * Single track lookup.
 *
 * Returns an explicit DTO rather than the raw row. The `tracks` table carries
 * fields that are internal plumbing — `sourceUri` (a resolver URI that can
 * embed provider tokens) and `encoded` (the Lavalink track blob) — and
 * `SELECT *` would have published both. Adding a column to the table must
 * never silently add it to this response.
 */
export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!id || id.length > 200) return err(400, "invalid_id");

  const [row] = await db
    .select({
      id: tables.tracks.id,
      title: tables.tracks.title,
      artist: tables.tracks.artist,
      album: tables.tracks.album,
      durationMs: tables.tracks.durationMs,
      genre: tables.tracks.genre,
      artworkUrl: tables.tracks.artworkUrl,
      source: tables.tracks.source,
    })
    .from(tables.tracks)
    .where(eq(tables.tracks.id, id))
    .limit(1);
  if (!row) return err(404, "not_found");

  return json({
    song: {
      id: row.id,
      title: row.title,
      artist: row.artist,
      album: row.album ?? "",
      durationSec: Math.round(row.durationMs / 1000),
      genre: row.genre ?? "Music",
      artworkUrl: row.artworkUrl ?? undefined,
      streamUrl: `/api/tracks/stream?q=${encodeURIComponent(`${row.title} ${row.artist}`)}`,
    },
  });
}
