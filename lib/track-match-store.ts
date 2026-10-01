/**
 * Postgres-backed persistence for the candidate-matching layer's L2 cache.
 *
 * The route module owns the Redis L1 and the in-process concurrency logic;
 * this file is intentionally narrow — read / write / delete rows in the
 * `track_matches` table. Keeping DB access out of the giant route file also
 * lets the backfill script and any future ops tooling share the same helpers
 * without pulling in stream-resolver dependencies.
 */

import { db, tables } from "@/lib/db";
import { eq } from "drizzle-orm";
import { sql } from "drizzle-orm";

export type PersistedMatch = {
  trackId: string;
  videoId: string;
  source: string;
  title: string;
  channel: string;
  durationSec: number | null;
  matchScore: number; // 0..1
  resolvedAt: number; // epoch ms — the timestamp the route module uses
  introOffsetMs: number | null; // leading silence on the stream side, if detected
};

export async function getPersistedMatch(trackId: string): Promise<PersistedMatch | null> {
  if (!trackId) return null;
  try {
    const rows = await db
      .select()
      .from(tables.trackMatches)
      .where(eq(tables.trackMatches.trackId, trackId))
      .limit(1);
    const r = rows[0];
    if (!r) return null;
    return {
      trackId: r.trackId,
      videoId: r.videoId,
      source: r.source,
      title: r.title,
      channel: r.channel,
      durationSec: r.durationSec,
      matchScore: (r.matchScore ?? 0) / 100,
      resolvedAt: r.resolvedAt.getTime(),
      introOffsetMs: r.introOffsetMs ?? null,
    };
  } catch (e) {
    console.warn(`[track-match-store] get failed for ${trackId}: ${(e as Error).message}`);
    return null;
  }
}

export async function setPersistedMatch(m: PersistedMatch): Promise<void> {
  if (!m.trackId || !m.videoId) return;
  const score = Math.max(0, Math.min(100, Math.round(m.matchScore * 100)));
  try {
    await db
      .insert(tables.trackMatches)
      .values({
        trackId: m.trackId,
        videoId: m.videoId,
        source: m.source,
        title: (m.title ?? "").slice(0, 200),
        channel: (m.channel ?? "").slice(0, 160),
        durationSec: m.durationSec ?? null,
        matchScore: score,
        resolvedAt: new Date(m.resolvedAt),
        updatedAt: new Date(),
      })
      // Upsert: a later successful resolve for the same trackId overwrites
      // the row. This is how a Report Track flow's re-resolve replaces a
      // reported pick — the report handler wipes Redis and calls
      // `dropPersistedMatch`, the next play writes the new choice here.
      .onConflictDoUpdate({
        target: tables.trackMatches.trackId,
        set: {
          videoId: sql`excluded.video_id`,
          source: sql`excluded.source`,
          title: sql`excluded.title`,
          channel: sql`excluded.channel`,
          durationSec: sql`excluded.duration_sec`,
          matchScore: sql`excluded.match_score_x100`,
          resolvedAt: sql`excluded.resolved_at`,
          updatedAt: sql`now()`,
        },
      });
  } catch (e) {
    console.warn(`[track-match-store] set failed for ${m.trackId}: ${(e as Error).message}`);
  }
}

/**
 * Update just the intro-offset column for one match. Used by the silence-
 * detect worker so a full row upsert isn't needed. Silent no-op when the
 * row doesn't exist (a race with a report/invalidation).
 */
export async function setIntroOffset(trackId: string, introOffsetMs: number): Promise<void> {
  if (!trackId) return;
  const clamped = Math.max(0, Math.min(60_000, Math.round(introOffsetMs)));
  try {
    await db
      .update(tables.trackMatches)
      .set({ introOffsetMs: clamped, updatedAt: new Date() })
      .where(eq(tables.trackMatches.trackId, trackId));
  } catch (e) {
    console.warn(`[track-match-store] setIntroOffset failed for ${trackId}: ${(e as Error).message}`);
  }
}

export async function dropPersistedMatch(trackId: string): Promise<void> {
  if (!trackId) return;
  try {
    await db.delete(tables.trackMatches).where(eq(tables.trackMatches.trackId, trackId));
  } catch (e) {
    console.warn(`[track-match-store] drop failed for ${trackId}: ${(e as Error).message}`);
  }
}
