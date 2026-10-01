/**
 * Backfill the track_matches L2 cache.
 *
 * The cache warms on its own — every play that misses writes its winning
 * pick — but at deploy time the site's cold-play rate is ~100%. This script
 * front-loads that work: for every `tracks` row that doesn't already have a
 * match, run the YouTube Music search + candidate scoring pipeline once and
 * store the pick.
 *
 * Pacing:
 *   - YouTube Music's Innertube backend rate-limits per IP. Empirically 20
 *     req/minute is safe; 30+ starts returning 429s. Pace at 3.5 s between
 *     requests by default (17 rpm) so a run can leave the site's live
 *     resolves untouched.
 *   - The score threshold matches the runtime `pickCandidates` filter, so
 *     a row we can't confidently match is left unwritten — the next real
 *     play sees a cache miss, runs its own search, and writes the pick
 *     with the up-to-date scoring rubric.
 *
 * Run:
 *     npm run match:backfill                     # every unmapped row, paced
 *     DRY_RUN=1 npm run match:backfill           # log picks without writing
 *     LIMIT=50 npm run match:backfill            # first N unmapped rows
 *     GAP_MS=5000 npm run match:backfill         # slower pacing
 *     TRACK_ID=itunes:12345 npm run match:backfill  # single row (bypasses skip)
 *
 * The `TRACK_ID` mode is for spot-fixing one bad match by hand after a
 * report has invalidated it and before the next natural play warms it.
 */

import { and, isNull, isNotNull, eq, notInArray, sql } from "drizzle-orm";
import { db, tables } from "@/lib/db";
import { searchYouTubeMusic } from "@/lib/yt-music-search";
import { searchYouTubeCandidates, pickCandidates } from "@/lib/candidate-matching";
import type { Canonical } from "@/lib/candidate-matching";
import { setPersistedMatch } from "@/lib/track-match-store";

const DRY_RUN = process.env.DRY_RUN === "1";
const LIMIT = Number(process.env.LIMIT ?? 0) || null;
const GAP_MS = Number(process.env.GAP_MS ?? 3_500);
const ONLY_TRACK_ID = process.env.TRACK_ID ?? "";

type Row = {
  id: string;
  title: string;
  artist: string;
  durationMs: number;
};

async function pickTargets(): Promise<Row[]> {
  if (ONLY_TRACK_ID) {
    return db
      .select({
        id: tables.tracks.id,
        title: tables.tracks.title,
        artist: tables.tracks.artist,
        durationMs: tables.tracks.durationMs,
      })
      .from(tables.tracks)
      .where(eq(tables.tracks.id, ONLY_TRACK_ID))
      .limit(1);
  }
  // Left-anti-join: pull every track that doesn't already have a match row.
  // On a fresh deploy this is the whole catalog; on subsequent runs it is
  // the trickle of new tracks and rows whose match was invalidated.
  const rows = await db.execute<{ id: string; title: string; artist: string; duration_ms: number }>(sql`
    SELECT t.id, t.title, t.artist, t.duration_ms
    FROM ${tables.tracks} t
    LEFT JOIN ${tables.trackMatches} m ON m.track_id = t.id
    WHERE m.track_id IS NULL
    ORDER BY t.created_at DESC
    ${LIMIT ? sql`LIMIT ${LIMIT}` : sql``}
  `);
  return rows.map((r) => ({
    id: r.id,
    title: r.title,
    artist: r.artist,
    durationMs: r.duration_ms,
  }));
}

async function backfillOne(row: Row): Promise<"written" | "skipped" | "error"> {
  const canonical: Canonical = {
    trackId: row.id,
    title: row.title,
    artist: row.artist,
    durationSec: row.durationMs ? Math.round(row.durationMs / 1000) : undefined,
  };
  const query = `${row.title} ${row.artist}`.trim();
  let candidates;
  try {
    candidates = await searchYouTubeMusic(query);
    if (candidates.length === 0) {
      candidates = await searchYouTubeCandidates(query);
    }
  } catch (e) {
    // Fall through to yt-dlp for this single row rather than aborting the
    // whole run. yt-dlp is slow but usually works when Innertube 429s us.
    console.warn(`  ytmusic failed (${(e as Error).message}); trying yt-dlp`);
    try {
      candidates = await searchYouTubeCandidates(query);
    } catch (e2) {
      console.warn(`  both failed: ${(e2 as Error).message}`);
      return "error";
    }
  }

  const survivors = pickCandidates(candidates, canonical);
  if (survivors.length === 0) {
    console.log(`  no surviving candidate for "${query}" (${candidates.length} raw); skipping`);
    return "skipped";
  }

  const best = survivors[0];
  console.log(
    `  ✓ ${row.id} → ${best.cand.videoId} score=${best.break.score.toFixed(2)} "${best.cand.title.slice(0, 60)}" / ${best.cand.channel.slice(0, 30)}`,
  );
  if (DRY_RUN) return "written";

  await setPersistedMatch({
    trackId: row.id,
    videoId: best.cand.videoId,
    // Distinguishes cache entries the backfill wrote from those the live
    // resolver wrote (which record the strategy — ytdefault / android_vr /
    // web_safari). A future report reasoning about picks can filter on it.
    source: "backfill",
    title: best.cand.title,
    channel: best.cand.channel,
    durationSec: best.cand.durationSec,
    matchScore: best.break.score,
    resolvedAt: Date.now(),
    // Backfill only picks the videoId — leading-silence detection is a
    // separate probe (needs the resolved audio URL, which we don't have
    // here). Left null so the live resolver / a dedicated silence-detect
    // pass fills it in later.
    introOffsetMs: null,
  });
  return "written";
}

async function main() {
  const rows = await pickTargets();
  console.log(
    `[match-backfill] ${rows.length} row(s) to process` +
      (DRY_RUN ? " (dry run — no writes)" : "") +
      ` — pacing ${GAP_MS}ms between calls`,
  );
  let ok = 0;
  let skipped = 0;
  let err = 0;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    process.stdout.write(`[${i + 1}/${rows.length}] ${r.title} — ${r.artist}\n`);
    try {
      const outcome = await backfillOne(r);
      if (outcome === "written") ok++;
      else if (outcome === "skipped") skipped++;
      else err++;
    } catch (e) {
      err++;
      console.warn(`  error: ${(e as Error).message}`);
    }
    if (i + 1 < rows.length) await new Promise((r) => setTimeout(r, GAP_MS));
  }
  console.log(`\n[match-backfill] done — written=${ok} skipped=${skipped} error=${err}`);
  process.exit(0);
}

main().catch((e) => {
  console.error("[match-backfill] fatal:", e);
  process.exit(1);
});
