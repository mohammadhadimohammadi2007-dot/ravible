/**
 * Candidate-matching layer for the YouTube resolver.
 *
 * Replaces the classic `ytsearch1:<query>` blind-first-match with:
 *
 *   1. `ytsearch10:<query>` + `--flat-playlist` → 5-10 candidate video ids
 *      with title / channel / duration, in ONE yt-dlp invocation (~1-2 s).
 *   2. Score each candidate against the canonical (title, artist,
 *      durationSec) using a weighted rubric.
 *   3. Drop candidates that would fail duration sanity (`> 20 s` off),
 *      score below `0.70`, or match a clearly-wrong keyword pattern
 *      (`live`, `remix`, `cover`, `karaoke`, …).
 *   4. Return the surviving candidates sorted best-first; the caller
 *      resolves them one-by-one with the classic yt-dlp strategies using
 *      the DIRECT video URL, so we never spend a second search step.
 *
 * Nothing in this module talks to Redis, disk, or the browser — the
 * caller wires the winning candidate into the existing resolve/probe
 * pipeline. Kept as its own file so the scoring is unit-testable and the
 * huge route.ts doesn't grow by another 200 lines of self-contained
 * matching logic.
 */

import { spawn } from "node:child_process";

const YT_DLP_BIN = process.env.YT_DLP_BIN || "yt-dlp";
const COOKIES_FILE = process.env.YT_DLP_COOKIES_FILE ?? "";
const YTDLP_POT_BASE_URL = process.env.YTDLP_POT_BASE_URL ?? "";
const STREAM_PROXY_URL = process.env.TANDEM_STREAM_PROXY_URL ?? "";

export type Canonical = {
  trackId?: string;
  title: string;
  artist: string;
  durationSec?: number;
};

export type Candidate = {
  videoId: string;
  title: string;
  channel: string;
  durationSec: number | null;
  url: string;
};

export type ScoreBreakdown = {
  titleScore: number;
  artistScore: number;
  durationScore: number;
  quality: number;
  penalty: number;
  score: number;
  reject: boolean;
  rejectReason?: string;
};

const CANDIDATE_SEARCH_TIMEOUT_MS = 12_000;
/**
 * How many candidates to pull from YouTube per search. Fewer = faster
 * (search time is proportional), more = better chance the right upload
 * is in the list. Ten is the sweet spot in practice: the correct upload
 * is almost always in the top five for a canonical (title, artist)
 * query, and the extra five cover niche cases like a live cover ranking
 * higher than the studio original for a track with a viral remix.
 */
const CANDIDATE_COUNT = 10;

/**
 * Kick off a flat-playlist search against YouTube. Returns immediately-
 * usable candidate metadata WITHOUT extracting per-video player state
 * — that's the expensive step we're deferring until scoring picks the
 * winner.
 */
export async function searchYouTubeCandidates(
  query: string,
  opts?: { queryVariant?: string },
): Promise<Candidate[]> {
  const searchTerm = opts?.queryVariant ?? query;
  const args = [
    "--flat-playlist",
    "--skip-download",
    "--no-warnings",
    "--socket-timeout",
    "15",
    "--print",
    // `%(...)j` produces JSON-quoted values so we can wrap the whole
    // record in a JSON string and parse per line. `duration` may be
    // null (yt-dlp emits `NA` when unknown); we handle both below.
    '{"id":%(id)j,"title":%(title)j,"channel":%(channel)j,"duration":%(duration)j}',
  ];
  if (STREAM_PROXY_URL) args.push("--proxy", STREAM_PROXY_URL);
  if (YTDLP_POT_BASE_URL) {
    args.push("--extractor-args", `youtubepot-bgutilhttp:base_url=${YTDLP_POT_BASE_URL}`);
  }
  const fs = await import("node:fs");
  if (COOKIES_FILE && fs.existsSync(COOKIES_FILE)) args.push("--cookies", COOKIES_FILE);
  args.push(`ytsearch${CANDIDATE_COUNT}:${searchTerm}`);

  return new Promise<Candidate[]>((resolve, reject) => {
    const proc = spawn(YT_DLP_BIN, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const deadline = setTimeout(() => {
      if (settled) return;
      try { proc.kill("SIGKILL"); } catch { /* already gone */ }
      settled = true;
      reject(new Error(`candidate search timed out after ${CANDIDATE_SEARCH_TIMEOUT_MS}ms`));
    }, CANDIDATE_SEARCH_TIMEOUT_MS);
    proc.stdout.on("data", (b: Buffer) => (stdout += b.toString()));
    proc.stderr.on("data", (b: Buffer) => (stderr += b.toString()));
    proc.on("error", (e) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      reject(new Error(`candidate search spawn error: ${e.message}`));
    });
    proc.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      if (code !== 0) {
        return reject(new Error(`candidate search exit ${code}: ${stderr.slice(-160) || "(no stderr)"}`));
      }
      const lines = stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      const out: Candidate[] = [];
      for (const line of lines) {
        try {
          const p = JSON.parse(line) as { id?: string; title?: string; channel?: string; duration?: number | string | null };
          if (!p.id) continue;
          const durationSec =
            typeof p.duration === "number"
              ? p.duration
              : typeof p.duration === "string" && p.duration !== "NA" && !Number.isNaN(Number(p.duration))
                ? Number(p.duration)
                : null;
          out.push({
            videoId: p.id,
            title: p.title || "",
            channel: p.channel || "",
            durationSec,
            url: `https://www.youtube.com/watch?v=${p.id}`,
          });
        } catch {
          // Ignore malformed lines — they're usually the odd extractor
          // note that gets to stdout instead of stderr and are strictly
          // not our candidate JSON.
        }
      }
      resolve(out);
    });
  });
}

/* ─── Scoring ────────────────────────────────────────────────────── */

/**
 * Break a title/artist string into comparable tokens. Lower-case, strip
 * combining marks (so "sāhil" and "sahil" match), collapse punctuation
 * to spaces so hyphens and brackets don't sink an otherwise-perfect
 * match, keep Persian ranges intact.
 */
function tokenize(s: string): string[] {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9؀-ۿ\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 1);
}

/**
 * Overlap coefficient — `|A ∩ B| / min(|A|, |B|)`. We deliberately do
 * NOT use Jaccard here: YouTube titles come with a lot of decoration
 * tokens ("official video", "remastered", "HD", uploader tag). Jaccard
 * punishes the extra tokens on the candidate side by inflating the
 * union, so "Bohemian Rhapsody" against "Queen - Bohemian Rhapsody
 * (Official Video Remastered)" scores 2 / 6 ≈ 0.33 and gets rejected
 * even though every canonical token is present. Overlap gives us
 * "canonical is a subset of candidate ⇒ 1.0", which is the right
 * answer for our matching intent.
 */
function overlap(a: string, b: string): number {
  const A = new Set(tokenize(a));
  const B = new Set(tokenize(b));
  if (A.size === 0 || B.size === 0) return 0;
  let inter = 0;
  for (const t of A) if (B.has(t)) inter += 1;
  return inter / Math.min(A.size, B.size);
}

/**
 * Keywords that mean "this is a different version of the song" — a live
 * take, a cover, a lofi rework, the sped-up TikTok edit. Matching any
 * one of these in the candidate title is a strong penalty because the
 * canonical iTunes record refers to the studio version 95%+ of the time.
 */
const NEGATIVE_TITLE_PATTERN =
  /\b(live|remix|cover|karaoke|instrumental|sped\s*up|slowed|nightcore|reverb|bass\s*boost|reaction|mashup|acoustic\s*version|8[\s-]?d|extended|guitar\s*solo|piano\s*version)\b/i;

const POSITIVE_TITLE_PATTERN = /official\s*(audio|music\s*video|video|track|lyric[s]?\s*video)/i;

/**
 * Break a duration match into a bucketed score. Under 3 s off is
 * "definitely the same audio object"; under 8 s survives edits like a
 * fade-out; over 20 s off is a different upload entirely (extended
 * versions, live encores). The rubric matches the spec.
 */
function durationBucket(delta: number): { score: number; reject: boolean } {
  if (delta <= 3) return { score: 1.0, reject: false };
  if (delta <= 8) return { score: 0.75, reject: false };
  if (delta <= 20) return { score: 0.4, reject: false };
  return { score: 0, reject: true };
}

export function scoreCandidate(cand: Candidate, canonical: Canonical): ScoreBreakdown {
  const title = cand.title || "";
  const channel = cand.channel || "";

  // Title similarity — canonical title vs candidate title.
  const titleScore = overlap(canonical.title, title);

  // Artist similarity — try channel AND the candidate title (many
  // channels are the label rather than the artist, and the artist name
  // is embedded in the title).
  const artistFromChannel = overlap(canonical.artist, channel);
  const artistFromTitle = overlap(canonical.artist, title);
  const artistScore = Math.max(artistFromChannel, artistFromTitle);

  // Duration — canonical from iTunes (rounded seconds) vs YouTube's own
  // seconds. If either is missing, credit a neutral 0.5 so a candidate
  // isn't unfairly rejected on a metadata hole.
  let durationScore = 0.5;
  let rejectReason: string | undefined;
  if (canonical.durationSec && cand.durationSec) {
    const bucket = durationBucket(Math.abs(canonical.durationSec - cand.durationSec));
    durationScore = bucket.score;
    if (bucket.reject) rejectReason = `duration_off_by_${Math.abs(canonical.durationSec - cand.durationSec)}s`;
  }

  // Channel quality signal. Auto-generated `<Artist> - Topic` channels
  // and `<Artist>VEVO` publish the studio audio directly from labels;
  // that's the highest confidence we can get without a paid metadata
  // service. Below that, "records" / "music" channels are usually the
  // artist's own upload.
  let quality = 0.5;
  const chLower = channel.toLowerCase().trim();
  if (chLower.endsWith("- topic") || chLower.endsWith("vevo") || /vevo/.test(chLower)) quality = 0.95;
  else if (/(official|records|music)/i.test(channel)) quality = 0.8;
  if (POSITIVE_TITLE_PATTERN.test(title)) quality = Math.min(1, quality + 0.15);

  // A "live"/"remix"/… keyword only counts against the candidate when the
  // canonical title doesn't carry it too — "Hotel California (Live)" from
  // iTunes SHOULD match the live upload.
  const penalty =
    NEGATIVE_TITLE_PATTERN.test(title) && !NEGATIVE_TITLE_PATTERN.test(canonical.title) ? 0.20 : 0;
  const raw =
    0.35 * titleScore + 0.35 * artistScore + 0.20 * durationScore + 0.10 * quality;
  const score = Math.max(0, raw - penalty);

  let reject = false;
  if (rejectReason) reject = true;
  else if (score < 0.70) {
    reject = true;
    rejectReason = `low_score_${score.toFixed(2)}`;
  }

  return { titleScore, artistScore, durationScore, quality, penalty, score, reject, rejectReason };
}

/**
 * Score every candidate, drop rejects, return the survivors sorted
 * best-first with their score attached. An empty return means the
 * caller should fall back to the classic ladder (Audius, SoundCloud).
 */
export function pickCandidates(
  candidates: Candidate[],
  canonical: Canonical,
): Array<{ cand: Candidate; break: ScoreBreakdown }> {
  const scored = candidates.map((c) => ({ cand: c, break: scoreCandidate(c, canonical) }));
  return scored.filter((s) => !s.break.reject).sort((a, b) => b.break.score - a.break.score);
}

/* ─── Innertube ranking ─────────────────────────────────────────── */

/**
 * Pick the best of Innertube's top search results.
 *
 * Innertube's WEB search used to be taken blind (first result), which is how
 * live concerts, one-hour loops, TV episodes and other songs by the same
 * artist got played (~20-25% wrong picks in the 2026-10-01 test). This
 * reuses scoreCandidate() but is deliberately LENIENT: the only hard
 * rejection is a duration that is far off, because title/artist overlap is
 * often 0 for perfectly good Persian uploads (iTunes says "Ebi", YouTube
 * says "ابی"). Low-scoring candidates just rank lower; YouTube's own order
 * is kept as a small tiebreak bonus.
 *
 * Returns null only when every candidate is implausible; the caller then
 * decides whether to fall back.
 */
export function rankInnertubeCandidates(
  candidates: Candidate[],
  canonical: Canonical | undefined,
): { cand: Candidate; score: number; rank: number; detail: string } | null {
  const n = candidates.length;
  let best: { cand: Candidate; score: number; rank: number; detail: string } | null = null;
  candidates.forEach((cand, i) => {
    const rankBonus = n > 1 ? 0.06 * (1 - i / (n - 1)) : 0.06;
    let score: number;
    let detail: string;
    if (canonical?.title && canonical.artist) {
      const canonDur = canonical.durationSec ?? 0;
      if (canonDur > 30 && cand.durationSec) {
        const delta = Math.abs(cand.durationSec - canonDur);
        if (delta > Math.max(45, canonDur * 0.35)) return;
      }
      const b = scoreCandidate(cand, canonical);
      const raw = 0.35 * b.titleScore + 0.35 * b.artistScore + 0.20 * b.durationScore + 0.10 * b.quality;
      score = Math.max(0, raw - b.penalty) + rankBonus;
      detail = `t=${b.titleScore.toFixed(2)} a=${b.artistScore.toFixed(2)} d=${b.durationScore.toFixed(2)} q=${b.quality.toFixed(2)} p=${b.penalty.toFixed(2)}`;
    } else {
      // No canonical record: only steer away from compilations and loops.
      if (cand.durationSec && cand.durationSec > 15 * 60) return;
      score = rankBonus;
      detail = "no_canonical";
    }
    if (!best || score > best.score) best = { cand, score, rank: i + 1, detail };
  });
  return best;
}
