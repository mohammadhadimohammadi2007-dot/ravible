/**
 * Silence-detection backfill.
 *
 * The live resolver kicks off intro-silence detection in the background
 * the first time a track is played AFTER 2026-09-16. Every match that
 * predates that (~all 800 rows written by `match:backfill`) still has
 * `intro_offset_ms` NULL, so the FIRST play of each one — no matter which
 * user — swaps the preview-first playback into whatever silence pad the
 * upload happens to have. This script front-loads the detection so every
 * play from day zero already has the correct swap offset.
 *
 * We skip channels the live resolver skips (`- Topic`, `VEVO`): those come
 * from label masters and never have leading silence, so ffmpeg on them
 * would just burn CPU for a zero.
 *
 * Resolution cost dominates over detection cost, so we pace by resolves
 * rather than by ffmpeg runs. Each iteration:
 *   1. warm-fetch the stream URL through /api/tracks/stream so the resolver
 *      does its yt-dlp work and cache-writes the direct CDN URL
 *   2. read the cached URL from Redis
 *   3. run silence-detect against that URL
 *   4. store the offset (or 0 if none found)
 *
 * Run:
 *     npm run silence:backfill                           # every unpadded row
 *     DRY_RUN=1 npm run silence:backfill                 # log without writing
 *     LIMIT=50 npm run silence:backfill                  # first N rows
 *     GAP_MS=2500 npm run silence:backfill               # slower pacing
 *     TRACK_ID=itunes:12345 npm run silence:backfill     # single row
 *     BASE_URL=http://localhost:3000 …                   # target another host
 */

import { spawn } from "node:child_process";
import { sql, eq } from "drizzle-orm";
import { db, tables } from "@/lib/db";
import { detectIntroSilence } from "@/lib/silence-detect";
import { setIntroOffset } from "@/lib/track-match-store";
import { redis } from "@/lib/redis";

const YT_DLP_BIN = process.env.YT_DLP_BIN || "yt-dlp";
const COOKIES_FILE = process.env.YT_DLP_COOKIES_FILE ?? "";
const YTDLP_POT_BASE_URL = process.env.YTDLP_POT_BASE_URL ?? "";
const STREAM_PROXY_URL = process.env.TANDEM_STREAM_PROXY_URL ?? "";
const YTDLP_TIMEOUT_MS = 45_000;

const DRY_RUN = process.env.DRY_RUN === "1";
const LIMIT = Number(process.env.LIMIT ?? 0) || null;
const GAP_MS = Number(process.env.GAP_MS ?? 2_000);
const ONLY_TRACK_ID = process.env.TRACK_ID ?? "";
const BASE_URL = process.env.BASE_URL ?? "http://127.0.0.1:3000";
const QUALITY = "high";

// Must match the constants inside app/api/tracks/stream/route.ts. Sharing
// values here so we read the SAME Redis entries the route writes. If the
// route ever renames these, this script needs the same rename.
const REDIS_RESOLVE_PREFIX = "ravible:resolve:";
const URL_TTL_MS = 10 * 60 * 1000;

type Row = {
  trackId: string;
  title: string;
  artist: string;
  channel: string;
  videoId: string;
};

function isTrustedAlignedChannel(channel: string): boolean {
  const c = (channel ?? "").toLowerCase().trim();
  if (!c) return false;
  return c.endsWith("- topic") || c.endsWith("vevo") || /vevo/.test(c);
}

async function pickTargets(): Promise<Row[]> {
  if (ONLY_TRACK_ID) {
    const rows = await db.execute<{
      track_id: string;
      title: string;
      channel: string;
      video_id: string;
      t_title: string;
      t_artist: string;
    }>(sql`
      SELECT m.track_id, m.title, m.channel, m.video_id,
             t.title AS t_title, t.artist AS t_artist
      FROM ${tables.trackMatches} m
      JOIN ${tables.tracks} t ON t.id = m.track_id
      WHERE m.track_id = ${ONLY_TRACK_ID}
      LIMIT 1
    `);
    return rows.map((r) => ({
      trackId: r.track_id,
      title: r.t_title,
      artist: r.t_artist,
      channel: r.channel,
      videoId: r.video_id,
    }));
  }
  const rows = await db.execute<{
    track_id: string;
    title: string;
    channel: string;
    video_id: string;
    t_title: string;
    t_artist: string;
  }>(sql`
    SELECT m.track_id, m.title, m.channel, m.video_id,
           t.title AS t_title, t.artist AS t_artist
    FROM ${tables.trackMatches} m
    JOIN ${tables.tracks} t ON t.id = m.track_id
    WHERE m.intro_offset_ms IS NULL
    ORDER BY m.resolved_at ASC
    ${LIMIT ? sql`LIMIT ${LIMIT}` : sql``}
  `);
  return rows.map((r) => ({
    trackId: r.track_id,
    title: r.t_title,
    artist: r.t_artist,
    channel: r.channel,
    videoId: r.video_id,
  }));
}

/**
 * Resolve a direct audio URL for a videoId by spawning yt-dlp with
 * `--get-url`. Same egress + cookies + pot-token setup as the route
 * uses in production, so URLs come back in the same form the live
 * resolver would hand out. Not routed through the /api/tracks/stream
 * endpoint because that requires an authenticated session and the
 * script has none.
 */
async function resolveViaYtdlp(videoId: string): Promise<string | null> {
  const args = [
    "--no-warnings",
    "--no-check-certificate",
    "--socket-timeout",
    "15",
    "-f",
    "bestaudio[abr<=200][ext=m4a]/bestaudio[abr<=200]/bestaudio[ext=m4a]/bestaudio",
    "--get-url",
  ];
  if (STREAM_PROXY_URL) args.push("--proxy", STREAM_PROXY_URL);
  if (YTDLP_POT_BASE_URL) {
    args.push("--extractor-args", `youtubepot-bgutilhttp:base_url=${YTDLP_POT_BASE_URL}`);
  }
  const fs = await import("node:fs");
  if (COOKIES_FILE && fs.existsSync(COOKIES_FILE)) args.push("--cookies", COOKIES_FILE);
  args.push(`https://www.youtube.com/watch?v=${videoId}`);

  return new Promise((resolve) => {
    const proc = spawn(YT_DLP_BIN, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const deadline = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { proc.kill("SIGKILL"); } catch { /* already gone */ }
      resolve(null);
    }, YTDLP_TIMEOUT_MS);
    proc.stdout.on("data", (b: Buffer) => (stdout += b.toString()));
    proc.stderr.on("data", (b: Buffer) => (stderr += b.toString()));
    proc.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      if (code !== 0) {
        console.warn(`  yt-dlp exit ${code} for ${videoId}: ${stderr.slice(-120).replace(/\s+/g, " ")}`);
        return resolve(null);
      }
      // yt-dlp prints one URL per format on separate lines. Take the first.
      const url = stdout.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
      resolve(url ?? null);
    });
    proc.on("error", () => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      resolve(null);
    });
  });
}

async function backfillOne(row: Row): Promise<"detected" | "skipped" | "error"> {
  if (isTrustedAlignedChannel(row.channel)) {
    // Trusted-aligned channels get 0 written directly so the next round
    // of this script doesn't retry them, and so the `IS NULL` filter
    // above eventually empties out.
    if (!DRY_RUN) await setIntroOffset(row.trackId, 0);
    return "skipped";
  }

  const url = await resolveViaYtdlp(row.videoId);
  if (!url) {
    console.warn(`  no resolved url for ${row.trackId} (${row.title})`);
    return "error";
  }

  try {
    const probe = await detectIntroSilence(url);
    console.log(
      `  ${probe.introOffsetMs > 0 ? "◆" : "·"} ${row.trackId} → ${probe.introOffsetMs}ms (probed ${probe.probedBytes}B in ${probe.durationMs.toFixed(0)}ms)`,
    );
    if (!DRY_RUN) await setIntroOffset(row.trackId, probe.introOffsetMs);
    return "detected";
  } catch (e) {
    console.warn(`  detect ${row.trackId} → ${(e as Error).message}`);
    return "error";
  }
}

async function main() {
  const rows = await pickTargets();
  console.log(
    `[silence-backfill] ${rows.length} row(s) to process` +
      (DRY_RUN ? " (dry run — no writes)" : "") +
      ` — pacing ${GAP_MS}ms between calls, base ${BASE_URL}`,
  );
  let detected = 0;
  let skipped = 0;
  let err = 0;
  let padded = 0;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    process.stdout.write(`[${i + 1}/${rows.length}] ${r.title} — ${r.artist}${isTrustedAlignedChannel(r.channel) ? " (trusted, will write 0)" : ""}\n`);
    try {
      const outcome = await backfillOne(r);
      if (outcome === "detected") detected++;
      else if (outcome === "skipped") skipped++;
      else err++;
    } catch (e) {
      err++;
      console.warn(`  error: ${(e as Error).message}`);
    }
    if (i + 1 < rows.length) await new Promise((r) => setTimeout(r, GAP_MS));
  }
  console.log(`\n[silence-backfill] done — detected=${detected} trusted-skipped=${skipped} errors=${err}`);
  void padded;
  process.exit(0);
}

main().catch((e) => {
  console.error("[silence-backfill] fatal:", e);
  process.exit(1);
});
