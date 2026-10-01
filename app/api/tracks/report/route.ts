/**
 * POST /api/tracks/report
 *
 * Listener-supplied feedback that the resolver picked the wrong upload
 * for a canonical track. Two side effects, gated by the reason:
 *
 *   1. Always: append a row to `track_reports` so operators can see the
 *      pattern later. The client's `trackId` is trusted; the current
 *      match (source, videoId) is read server-side from Redis so a
 *      stale client bundle can't mis-attribute the blame.
 *
 *   2. For `wrong_track` / `wrong_version`: invalidate
 *      `ravible:match:<trackId>` and add the offending `videoId` to the
 *      per-track rejected set (`ravible:rejected:<trackId>`, 30-day TTL,
 *      SADD). The candidate-matching layer reads this set BEFORE
 *      scoring, so the very next resolve on the same canonical track
 *      picks a different upload.
 *
 * NEVER a global ban. The rejected set is scoped to a single
 * (`trackId`, `videoId`) pair — a specific YouTube upload might be the
 * right match for one canonical track and the wrong one for a
 * different, similarly-named track, and we don't want to over-punish
 * on one report.
 *
 * Rate-limited on two axes:
 *   * per-user global: 20 reports per hour.
 *   * per-(user, trackId): 3 reports per 24 h — a stubborn user can't
 *     force the ladder to keep skipping to worse candidates by spamming
 *     the same track.
 *
 * If Redis or the DB is unavailable, the endpoint fails cleanly with
 * 503; playback / resolve stay untouched. Reports are a nice-to-have,
 * never on the critical path.
 */

import type { NextRequest } from "next/server";
import { z } from "zod";
import { db, tables } from "@/lib/db";
import { redis } from "@/lib/redis";
import { verifyCsrf } from "@/lib/auth/csrf";
import { rateLimit } from "@/lib/auth/rate-limit";
import { clientIp, err, json } from "@/lib/http";
import { currentUser } from "@/lib/auth/user";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const REASONS = [
  "wrong_track",
  "wrong_version",
  "wrong_duration",
  "playback_error",
  "wrong_metadata",
  "other",
] as const;

/** Which reasons invalidate the current match. `wrong_duration` and
 *  `wrong_metadata` are *catalog* problems — same upload, different
 *  iTunes fields — and don't warrant kicking the match. `playback_error`
 *  might be a transient network hiccup rather than a wrong-video
 *  problem; we log the report but don't kick the match. */
const REJECT_MATCH_ON = new Set<typeof REASONS[number]>(["wrong_track", "wrong_version"]);

const bodySchema = z.object({
  trackId: z.string().min(1).max(120),
  reason: z.enum(REASONS),
  message: z.string().max(500).optional(),
});

const REDIS_MATCH_PREFIX = "ravible:match:";
const REDIS_REJECTED_PREFIX = "ravible:rejected:";
const REJECTED_TTL_SECONDS = 30 * 24 * 60 * 60;

export async function POST(req: NextRequest) {
  if (!(await verifyCsrf(req.headers.get("x-csrf-token")))) return err(403, "bad_csrf");

  const user = await currentUser().catch(() => null);
  if (!user) return err(401, "unauthenticated");

  // Global rate limit — 20/hour per user total. A per-user daily cap on
  // the same track lives further down so a stubborn user can't spam a
  // single ID.
  const ip = clientIp(req);
  const globalRl = await rateLimit(`track_report:u:${user.id}`, 20, 60 * 60_000);
  if (!globalRl.ok) return err(429, "rate_limited");

  const body = await req.json().catch(() => null);
  const parsed = bodySchema.safeParse(body);
  if (!parsed.success) return err(400, "invalid_input");
  const { trackId, reason, message } = parsed.data;

  // 3 reports per 24 h on the same (user, track). Beyond that the same
  // user probably isn't reporting new information — they're insisting.
  const perTrackRl = await rateLimit(
    `track_report:u:${user.id}:t:${trackId}`,
    3,
    24 * 60 * 60_000,
  );
  if (!perTrackRl.ok) return err(429, "rate_limited");

  // Read the currently-cached match server-side. If Redis is down we
  // still accept the report (we just have no match snapshot to file
  // it under). Client input is IGNORED for these fields on purpose.
  let matchedSource: string | null = null;
  let matchedVideoId: string | null = null;
  if (redis) {
    try {
      const raw = await redis.get(REDIS_MATCH_PREFIX + trackId);
      if (raw) {
        const parsedMatch = JSON.parse(raw) as { videoId?: string; source?: string };
        matchedSource = typeof parsedMatch.source === "string" ? parsedMatch.source : null;
        matchedVideoId = typeof parsedMatch.videoId === "string" ? parsedMatch.videoId : null;
      }
    } catch {
      // Read failure: no snapshot; log without it.
    }
  }

  // Insert the report row. DB write failure is fatal — the report is
  // the thing the caller asked for. Redis side-effects still run below
  // even if this fails because the invalidation is the more urgent
  // half of the fix from the listener's perspective.
  try {
    await db.insert(tables.trackReports).values({
      userId: user.id,
      trackId,
      reason,
      message: message ?? null,
      matchedSource,
      matchedVideoId,
    });
  } catch (e) {
    console.warn(`[track-report] DB insert failed: ${(e as Error).message}`);
    return err(503, "storage_unavailable");
  }

  // Self-correction: for the two reasons that mean "you picked the wrong
  // upload", invalidate the match cache and record the reject so
  // candidate matching on the next resolve skips this videoId.
  if (REJECT_MATCH_ON.has(reason) && matchedVideoId) {
    if (redis) {
      try {
        await redis.del(REDIS_MATCH_PREFIX + trackId);
        await redis.sadd(REDIS_REJECTED_PREFIX + trackId, matchedVideoId);
        // Refresh TTL every time so a track that keeps getting corrected
        // holds its rejected set without administrative maintenance.
        await redis.expire(REDIS_REJECTED_PREFIX + trackId, REJECTED_TTL_SECONDS);
      } catch (e) {
        // Best-effort — the DB row is the source of truth for the operator
        // trail; missing a Redis invalidation just means the next play
        // MIGHT get the same wrong pick until the match TTL rolls over.
        console.warn(`[track-report] Redis invalidation failed: ${(e as Error).message}`);
      }
    }
    // Postgres L2 is authoritative now: a Redis wipe without this leaves
    // the reported pick to reappear on the next container's promote-back.
    try {
      const { dropPersistedMatch } = await import("@/lib/track-match-store");
      await dropPersistedMatch(trackId);
    } catch (e) {
      console.warn(`[track-report] Postgres invalidation failed: ${(e as Error).message}`);
    }
  }

  console.log(
    `[TRACK_REPORT] user=${user.id.slice(0, 8)} track=${trackId.slice(0, 40)} reason=${reason}` +
      ` match_video=${matchedVideoId ?? "-"} match_source=${matchedSource ?? "-"}` +
      ` invalidated=${REJECT_MATCH_ON.has(reason) && !!matchedVideoId} ip=${ip}`,
  );

  return json({ ok: true, invalidated: REJECT_MATCH_ON.has(reason) && !!matchedVideoId });
}
