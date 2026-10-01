import { NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { db, tables } from "@/lib/db";
import { rateLimit, rateLimits } from "@/lib/auth/rate-limit";
import { clientIp, err, json } from "@/lib/http";
import { currentUser } from "@/lib/auth/user";

/**
 * Persistent per-user resume point.
 *
 *   GET /api/me/playback  → returns { track, progressSec, updatedAt } or null
 *   POST /api/me/playback body: { track, progressSec }
 *
 * The audio engine fires POST every ~10 s while playback is active AND
 * whenever the current track changes. On mount, if there's a saved row
 * within RESUME_MAX_AGE, we quietly seat the track into the store and
 * seek to `progressSec` — the user just presses play.
 *
 * Payloads are trusted lightly: we validate types + cap sizes, but the
 * track_data blob is user-scoped and only ever read back to the same
 * user, so injecting bad values here only breaks their own session.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// After this many days, we treat a saved bookmark as stale and stop
// surfacing it — nobody wants "resume where you left off" for a song
// they were listening to last month.
const RESUME_MAX_AGE_DAYS = 30;
const MAX_TRACK_JSON_BYTES = 8_192;

type Song = {
  id: string;
  title: string;
  artist: string;
  album: string;
  durationSec: number;
  genre: string;
  artworkUrl?: string;
  previewUrl?: string;
  streamUrl?: string;
};

function isSong(v: unknown): v is Song {
  if (!v || typeof v !== "object") return false;
  const t = v as Record<string, unknown>;
  return (
    typeof t.id === "string" &&
    t.id.length > 0 &&
    typeof t.title === "string" &&
    typeof t.artist === "string" &&
    typeof t.album === "string" &&
    typeof t.durationSec === "number"
  );
}

export async function GET(req: NextRequest) {
  const ip = clientIp(req);
  const rl = await rateLimit(`playback-get:${ip}`, rateLimits.search.max * 4, rateLimits.search.windowMs);
  if (!rl.ok) return err(429, "rate_limited");
  const user = await currentUser().catch(() => null);
  if (!user) return err(401, "authentication_required");

  try {
    const rows = await db.execute<{
      track_id: string;
      track_data: unknown;
      progress_sec: number;
      // The raw-SQL path returns timestamptz as a string, not a Date —
      // typing it as Date and calling toISOString() threw on every read, so
      // the catch below answered `null` and resume never worked.
      updated_at: Date | string;
    }>(sql`
      SELECT track_id, track_data, progress_sec, updated_at
      FROM ${tables.userPlaybackState}
      WHERE user_id = ${user.id}
        AND updated_at > NOW() - (${RESUME_MAX_AGE_DAYS} * INTERVAL '1 day')
      LIMIT 1
    `);
    const r = rows[0];
    if (!r) return json({ state: null });
    if (!isSong(r.track_data)) return json({ state: null });
    return json({
      state: {
        track: r.track_data,
        progressSec: Math.max(0, Math.floor(r.progress_sec ?? 0)),
        updatedAt: new Date(r.updated_at).toISOString(),
      },
    });
  } catch (e) {
    console.warn("[/api/me/playback] GET failed:", (e as Error).message);
    return json({ state: null });
  }
}

export async function POST(req: NextRequest) {
  const ip = clientIp(req);
  const rl = await rateLimit(`playback-set:${ip}`, rateLimits.search.max * 4, rateLimits.search.windowMs);
  if (!rl.ok) return err(429, "rate_limited");
  const user = await currentUser().catch(() => null);
  if (!user) return err(401, "authentication_required");

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return err(400, "bad_json");
  }
  if (!body || typeof body !== "object") return err(400, "bad_body");
  const { track, progressSec } = body as { track?: unknown; progressSec?: unknown };
  if (!isSong(track)) return err(400, "bad_track");
  const progress = Math.max(0, Math.min(24 * 60 * 60, Math.floor(Number(progressSec) || 0)));

  // Cap the serialized blob so a hostile client can't fill our table with
  // multi-megabyte payloads. 8 KB is plenty for legitimate Song objects.
  const json_blob = JSON.stringify(track);
  if (json_blob.length > MAX_TRACK_JSON_BYTES) return err(400, "track_too_large");

  try {
    await db.execute(sql`
      INSERT INTO ${tables.userPlaybackState} (user_id, track_id, track_data, progress_sec, updated_at)
      VALUES (${user.id}, ${track.id}, ${json_blob}::jsonb, ${progress}, NOW())
      ON CONFLICT (user_id) DO UPDATE SET
        track_id = EXCLUDED.track_id,
        track_data = EXCLUDED.track_data,
        progress_sec = EXCLUDED.progress_sec,
        updated_at = EXCLUDED.updated_at
    `);
  } catch (e) {
    console.warn("[/api/me/playback] POST failed:", (e as Error).message);
    return err(500, "storage_failed");
  }
  return json({ ok: true });
}

export async function DELETE(req: NextRequest) {
  const ip = clientIp(req);
  const rl = await rateLimit(`playback-del:${ip}`, rateLimits.search.max, rateLimits.search.windowMs);
  if (!rl.ok) return err(429, "rate_limited");
  const user = await currentUser().catch(() => null);
  if (!user) return err(401, "authentication_required");
  try {
    await db.execute(sql`DELETE FROM ${tables.userPlaybackState} WHERE user_id = ${user.id}`);
  } catch (e) {
    console.warn("[/api/me/playback] DELETE failed:", (e as Error).message);
  }
  return json({ ok: true });
}
