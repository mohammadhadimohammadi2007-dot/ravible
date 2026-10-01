import { NextRequest } from "next/server";
import { spawn } from "node:child_process";
import { PassThrough, Readable } from "node:stream";
import { createReadStream, createWriteStream, promises as fs, statSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import os from "node:os";
import { redis } from "@/lib/redis";
import { rateLimit, rateLimits } from "@/lib/auth/rate-limit";
import { clientIp, err } from "@/lib/http";
import { currentUser } from "@/lib/auth/user";
import { slugify } from "@/lib/utils";
import type { Candidate, Canonical } from "@/lib/candidate-matching";
import { pickCandidates, rankInnertubeCandidates, searchYouTubeCandidates } from "@/lib/candidate-matching";
import { searchYouTubeMusic } from "@/lib/yt-music-search";
import { resolveInnertubePlayer } from "@/lib/yt-innertube-player";
import { getXrayDispatcher } from "@/lib/xray-dispatcher";
import {
  getPersistedMatch,
  setPersistedMatch,
  dropPersistedMatch,
  setIntroOffset,
} from "@/lib/track-match-store";
import { detectIntroSilence } from "@/lib/silence-detect";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

/**
 * Full-track audio resolver.
 *
 * The old model spawned yt-dlp to download the whole file THROUGH us before
 * serving. That gave zero seek support during first play. The new model
 * splits it in two:
 *
 *   1. Metadata phase (~500 ms) — `yt-dlp --print-json --skip-download`
 *      returns the DIRECT audio URL, mime, and filesize. The URL is
 *      pre-signed by YouTube/SoundCloud/etc so it accepts Range requests
 *      natively.
 *   2. Proxy phase — we forward the browser's request (including its Range
 *      header) to the direct URL, stream the upstream response body back
 *      to the browser, and — if this is a full-file request — tee a copy
 *      to disk so the next play is a cache hit.
 *
 * Result: first play starts in ~1 s, seeks anywhere immediately (browser
 * sends Range, we ask YouTube for the same Range, done). Subsequent plays
 * hit the disk cache and are instant.
 *
 * Direct URLs are pre-signed and expire (usually 6 h). We memoise them for
 * 10 min so a burst of Range requests during scrubbing doesn't re-spawn
 * yt-dlp on every seek.
 *
 * Fallback ladder (tried in order until one produces a working URL):
 *   1. yt-dlp / YouTube  (android_vr)
 *   2. yt-dlp / YouTube  (web_safari)
 *   3. yt-dlp / YouTube  (tv_embedded)
 *   4. Audius API        (indie / electronic, unblocked, direct mp3)
 *   5. yt-dlp / SoundCloud
 */

const YT_DLP_BIN = process.env.YT_DLP_BIN || "yt-dlp";
const COOKIES_FROM = process.env.YT_DLP_COOKIES_FROM ?? "";

/**
 * Path to a Netscape-format cookies.txt inside the container.
 *
 * `--cookies-from-browser` (above) only works where a real browser profile
 * exists, so it is a dev-machine affordance. On a server the equivalent is a
 * exported cookie jar — see `scripts/export-chrome-cookies.py`. Supplying one
 * is currently the only reliable way past YouTube's "Sign in to confirm
 * you're not a bot" check on a datacenter IP, which no player-client choice
 * or PO token alone gets around.
 *
 * Unset means "no cookies" — the resolver still works, it just falls through
 * to the non-YouTube sources more often.
 */
const COOKIES_FILE = process.env.YT_DLP_COOKIES_FILE ?? "";
const CACHE_DIR = process.env.TANDEM_TRACK_CACHE || path.join(os.tmpdir(), "ravible-tracks");
const AUDIUS_APP = "Ravible";
const YTDLP_POT_BASE_URL = process.env.YTDLP_POT_BASE_URL ?? "";

/**
 * Outbound proxy for every upstream hop — yt-dlp's own traffic AND the
 * media fetches in `proxy()`. Needed wherever YouTube's API and CDN are
 * network-blocked: without it the ladder below resolves URLs it can never
 * download. Accepts an http:// CONNECT proxy (e.g. an Xray client's HTTP
 * inbound, `http://127.0.0.1:10809`).
 */
const STREAM_PROXY_URL = process.env.TANDEM_STREAM_PROXY_URL ?? "";

/**
 * Which egress yt-dlp's metadata call should use.
 *
 * YouTube bot-checks per IP, and which of our two addresses it currently
 * trusts flips without warning. Both halves have been observed failing:
 * the Iranian VPS address gets 403 on googlevideo, and the proxy exit has
 * been flagged with "Sign in to confirm you're not a bot" on the metadata
 * call — while, at the same moment, a URL resolved directly downloaded fine
 * THROUGH the proxy. So the two phases are decoupled: metadata picks whichever
 * egress works, media transfer always goes through the proxy dispatcher.
 *
 * The winner is remembered so the steady state costs one attempt, and it
 * re-flips on its own the next time YouTube changes its mind.
 */
type Egress = "proxy" | "direct";
let preferredEgress: Egress = "proxy";

// Shared with `lib/yt-innertube-player.ts` and `lib/yt-music-search.ts` so
// the fast-path preconnect from resolveInnertubePlayer warms the same
// CONNECT tunnel that initialUpstream then reuses (this was the whole
// point of consolidating dispatchers into `xray-dispatcher.ts`).
const getDispatcher = getXrayDispatcher;

// Pre-signed CDN URLs are technically valid for hours, but YouTube in
// particular sometimes invalidates them early under load. Keep the memo
// long enough to make repeat plays instant, but short enough that a
// stale-URL miss self-heals quickly through the retry-on-proxy-failure
// path. `dropResolved()` invalidates the entry on any downstream 4xx,
// so the practical risk of a longer TTL is bounded — 10 minutes covers
// a full listen of the average track plus scrubbing without re-resolve.
const URL_TTL_MS = 10 * 60 * 1000;

type Quality = "low" | "high" | "auto";
const QUALITY_ABR: Record<Quality, number | null> = { low: 96, high: 200, auto: 200 };

function parseQuality(input: string | null): Quality {
  if (input === "low" || input === "high" || input === "auto") return input;
  return "high";
}

function formatSelectorFor(q: Quality): string {
  const ceiling = QUALITY_ABR[q];
  if (ceiling == null) return "bestaudio[ext=m4a]/bestaudio";
  return `bestaudio[abr<=${ceiling}][ext=m4a]/bestaudio[abr<=${ceiling}]/bestaudio[ext=m4a]/bestaudio`;
}

function hashKey(query: string, q: Quality): string {
  return createHash("sha256").update(`${q}|${query.toLowerCase().trim()}`).digest("hex").slice(0, 32);
}

function cachePathFor(query: string, q: Quality): string {
  return path.join(CACHE_DIR, `${hashKey(query, q)}.m4a`);
}

/**
 * Longest accepted `q`. Real "<title> <artist>" pairs are well under this;
 * anything longer is someone probing the resolver.
 */
const MAX_QUERY_LEN = 300;

/**
 * Ceiling on concurrent yt-dlp resolves across the whole process. Each one is
 * a Python interpreter plus an outbound connection, so this — not the
 * per-caller rate limit — is what actually bounds CPU and upstream load.
 */
const MAX_CONCURRENT_RESOLVES = Number(process.env.TANDEM_MAX_RESOLVES ?? 4);
let activeResolves = 0;

/**
 * Hard ceiling on one yt-dlp invocation.
 *
 * yt-dlp's own --socket-timeout only bounds waits on a socket it owns. It does
 * nothing for a process wedged elsewhere — a POT request to bgutil that never
 * answers, a TLS handshake half-open through the proxy, an extractor spinning.
 * Such a process never emits 'close', so the promise below never settled, and
 * three things followed: the caller's request hung, the `finally` that frees
 * a concurrency slot never ran, and the inflight-dedup entry for that query
 * was never cleared. Four wedged resolves exhausted MAX_CONCURRENT_RESOLVES
 * and the whole site stopped resolving audio until the container restarted.
 *
 * 45s is generous: a healthy resolve is 0.5-4s, and the slowest legitimate
 * path (four strategies, each retrying) still finishes well inside it.
 */
const RESOLVE_TIMEOUT_MS = Number(process.env.TANDEM_RESOLVE_TIMEOUT_MS ?? 45_000);

/**
 * Ceiling on the whole fallback ladder — six strategies, each of which may
 * spawn a process and probe a URL. Larger than one invocation's deadline
 * because several run in sequence, and smaller than any sane client timeout.
 */
const RESOLVE_LADDER_TIMEOUT_MS = Number(
  process.env.TANDEM_RESOLVE_LADDER_TIMEOUT_MS ?? 120_000,
);

function acquireResolveSlot(): boolean {
  if (activeResolves >= MAX_CONCURRENT_RESOLVES) return false;
  activeResolves += 1;
  return true;
}

function releaseResolveSlot() {
  activeResolves = Math.max(0, activeResolves - 1);
}

/* ─── Cache size cap ───────────────────────────────────────────────── */

/**
 * Soft cap for this cache directory, in GB. Distinct from `lib/audio-cache`'s
 * cap — that module governs the bridge's cache, this route writes to its own
 * directory and previously had no eviction at all, so a stream of unique
 * queries could fill the disk unbounded.
 */
const CACHE_MAX_BYTES = Number(process.env.TANDEM_TRACK_CACHE_MAX_GB ?? 20) * 1024 ** 3;
const CACHE_SWEEP_MS = 15 * 60 * 1000;
let sweepTimer: NodeJS.Timeout | null = null;

/**
 * Delete least-recently-used cache files until the directory is under the cap.
 * Ranked by atime, falling back to mtime on `noatime` mounts.
 */
async function sweepCache(): Promise<void> {
  let names: string[];
  try {
    names = await fs.readdir(CACHE_DIR);
  } catch {
    return;
  }

  const files: { path: string; size: number; usedAt: number }[] = [];
  let total = 0;
  for (const name of names) {
    if (!name.endsWith(".m4a")) continue;
    const p = path.join(CACHE_DIR, name);
    try {
      const st = await fs.stat(p);
      files.push({ path: p, size: st.size, usedAt: Math.max(st.atimeMs, st.mtimeMs) });
      total += st.size;
    } catch {
      // Vanished between readdir and stat — fine.
    }
  }
  if (total <= CACHE_MAX_BYTES) return;

  files.sort((a, b) => a.usedAt - b.usedAt); // oldest first
  for (const f of files) {
    if (total <= CACHE_MAX_BYTES) break;
    await fs.rm(f.path, { force: true }).catch(() => {});
    total -= f.size;
  }
  console.log(`[/api/tracks/stream] cache swept to ${(total / 1024 ** 3).toFixed(2)} GB`);
}

async function ensureCacheDir() {
  await fs.mkdir(CACHE_DIR, { recursive: true }).catch(() => {});
  if (!sweepTimer) {
    sweepTimer = setInterval(() => {
      sweepCache().catch((e) =>
        console.warn("[/api/tracks/stream] sweep failed:", (e as Error).message),
      );
    }, CACHE_SWEEP_MS);
    sweepTimer.unref?.();
    // Run once now so a process that restarts into an over-cap directory
    // doesn't wait 15 minutes to reclaim it.
    sweepCache().catch(() => {});
  }
}

function mimeFor(file: string): string {
  const ext = path.extname(file).toLowerCase();
  if (ext === ".m4a" || ext === ".mp4") return "audio/mp4";
  if (ext === ".webm") return "audio/webm";
  if (ext === ".mp3") return "audio/mpeg";
  if (ext === ".ogg" || ext === ".opus") return "audio/ogg";
  return "application/octet-stream";
}

function parseRange(range: string, total: number): [number, number] | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec(range);
  if (!m) return null;
  const start = m[1] ? parseInt(m[1], 10) : 0;
  const end = m[2] ? parseInt(m[2], 10) : total - 1;
  if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= total) return null;
  return [start, Math.min(end, total - 1)];
}

/* ─── Metadata resolution ──────────────────────────────────────────── */

type Resolved = {
  url: string;
  mime: string;
  filesize: number;
  sourceName: string;
  resolvedAt: number;
  /**
   * True for URLs (Innertube-signed IOS URLs, so far) that YouTube's CDN
   * rejects with 403 unless a Range header is present. yt-dlp URLs happily
   * serve a full-file GET; IOS URLs REQUIRE `Range: bytes=X-Y`. When the
   * client didn't send a Range of its own, `initialUpstream()` synthesises
   * `Range: bytes=0-` so the CDN answers 206.
   */
  requiresRange?: boolean;
  /**
   * Real audio duration (seconds) reported by the upstream extractor.
   * Distinct from the client-supplied `canonicalDurationSec` (which
   * comes from the iTunes catalog and often differs from the YouTube
   * upload's actual length). The route surfaces this as the
   * `X-Ravible-Duration` response header so the player can prefer it
   * over the canonical value when drawing the progress bar — the bug
   * that shipped a "2:01 / 1:45" progress overshoot.
   */
  resolvedDurationSec?: number;
  /** yt-dlp / extractor's own title for the resolved video. Cached with
   *  the match entry so the UI can surface "actually playing …" text
   *  when it visibly differs from the catalog title (a bootleg, a
   *  radio edit). */
  resolvedTitle?: string;
  /** Stable video id for the winning YouTube (or SoundCloud) candidate.
   *  Cached under `ravible:match:<trackId>` so a repeat play skips the
   *  ytsearch10 step and points yt-dlp straight at the same upload. */
  videoId?: string;
};

/**
 * Memoise resolved (url, filesize) per cache-key so scrubbing doesn't re-run
 * yt-dlp on every Range request.
 *
 * Two tiers. The in-process Map answers the burst of Range requests from a
 * single scrubbing client without a network hop. Redis backs it so the work
 * is shared: a cold resolve costs ~8 s through the gateway, and without a
 * shared tier every restart and every other instance paid that again for a
 * song someone had already resolved. Redis is optional — with no REDIS_URL
 * this degrades to exactly the old in-memory behaviour.
 */
const resolvedCache = new Map<string, Resolved>();

const REDIS_RESOLVE_PREFIX = "ravible:resolve:";

/* Cache instrumentation shapes. Everything here is safe to log: no URLs,
   no credentials, no proxy strings — the key is a hash, the source name is
   a slug, TTLs are integers. */
export type CacheLookup = {
  resolved: Resolved | null;
  memory: "hit" | "miss";
  redis: "hit" | "miss" | "error" | "unconfigured";
  ttlMs: number | null;
  latencyMs: number;
  redisError?: string;
};

export type CacheStore = {
  memory: "ok";
  redis: "ok" | "error" | "unconfigured";
  redisError?: string;
  ttlMs: number;
  latencyMs: number;
};

// Short, safe id for grep. Never the full key — 8 hex chars are enough to
// disambiguate ten thousand simultaneous entries but reveal nothing.
function keyId(key: string): string {
  return key.slice(0, 8);
}

async function cachedResolved(key: string): Promise<CacheLookup> {
  const t0 = performance.now();
  const local = resolvedCache.get(key);
  if (local) {
    if (Date.now() - local.resolvedAt <= URL_TTL_MS) {
      return {
        resolved: local,
        memory: "hit",
        redis: "unconfigured", // didn't consult Redis; not an error
        ttlMs: URL_TTL_MS - (Date.now() - local.resolvedAt),
        latencyMs: performance.now() - t0,
      };
    }
    resolvedCache.delete(key);
  }
  if (!redis) {
    return { resolved: null, memory: "miss", redis: "unconfigured", ttlMs: null, latencyMs: performance.now() - t0 };
  }
  try {
    const raw = await redis.get(REDIS_RESOLVE_PREFIX + key);
    if (!raw) {
      return { resolved: null, memory: "miss", redis: "miss", ttlMs: null, latencyMs: performance.now() - t0 };
    }
    const r = JSON.parse(raw) as Resolved;
    if (Date.now() - r.resolvedAt > URL_TTL_MS) {
      return { resolved: null, memory: "miss", redis: "miss", ttlMs: 0, latencyMs: performance.now() - t0 };
    }
    // Promote into the local tier so the rest of this scrub is hop-free.
    resolvedCache.set(key, r);
    return {
      resolved: r,
      memory: "miss",
      redis: "hit",
      ttlMs: URL_TTL_MS - (Date.now() - r.resolvedAt),
      latencyMs: performance.now() - t0,
    };
  } catch (e) {
    // Redis errors used to be swallowed silently, which turned an outage
    // into a rain of anonymous cache misses. Surface the code so it appears
    // in the same log stream a playback trace does — the caller decides
    // whether to fall back or fail.
    const code = (e as NodeJS.ErrnoException).code ?? (e as Error).message.slice(0, 40);
    return { resolved: null, memory: "miss", redis: "error", ttlMs: null, latencyMs: performance.now() - t0, redisError: code };
  }
}

async function storeResolved(key: string, r: Resolved): Promise<CacheStore> {
  const t0 = performance.now();
  resolvedCache.set(key, r);
  if (!redis) {
    return { memory: "ok", redis: "unconfigured", ttlMs: URL_TTL_MS, latencyMs: performance.now() - t0 };
  }
  try {
    // PX so the key disappears on its own; the resolvedAt check above still
    // guards against a clock that drifted between writer and reader.
    await redis.set(REDIS_RESOLVE_PREFIX + key, JSON.stringify(r), "PX", URL_TTL_MS);
    return { memory: "ok", redis: "ok", ttlMs: URL_TTL_MS, latencyMs: performance.now() - t0 };
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code ?? (e as Error).message.slice(0, 40);
    return { memory: "ok", redis: "error", ttlMs: URL_TTL_MS, latencyMs: performance.now() - t0, redisError: code };
  }
}

async function dropResolved(key: string): Promise<void> {
  resolvedCache.delete(key);
  if (!redis) return;
  try {
    await redis.del(REDIS_RESOLVE_PREFIX + key);
  } catch (e) {
    // Best-effort drop. Log so a Redis outage doesn't hide silently — a
    // stale URL that outlives its Redis-side TTL is safer than an outage
    // we don't notice, but we still want to know.
    const code = (e as NodeJS.ErrnoException).code ?? (e as Error).message.slice(0, 40);
    console.warn(`[RESOLVED_CACHE] drop redis_error code=${code} key=${keyId(key)}`);
  }
}

/**
 * Result of `resolveDedup`. `sharedInflight` distinguishes a caller that
 * joined an existing single-flight resolve (paying only the wait) from
 * the one that started fresh (paying the yt-dlp cost). The old return
 * shape lost this distinction and the second caller looked, in
 * `[PLAYBACK]`, like it also did a cold resolve — the observation that
 * kicked off Pass 2 in the first place.
 */
type DedupResult = { resolved: Resolved; sharedInflight: boolean };

// Dedup parallel resolves for the same key. If ten users click play on the
// same fresh song at once we spawn ONE yt-dlp process and share its Resolved
// with all callers instead of hammering YouTube with ten simultaneous
// metadata requests (which is the fastest way to earn a datacenter ban).
const resolveInflight = new Map<string, Promise<Resolved>>();

/**
 * Wrap a promise so it always settles.
 *
 * Belt to the per-process deadline's braces: the ladder awaits several things
 * that are not yt-dlp — Audius over the network, `probe()` — and a single
 * one of them hanging is enough to strand the caller, leak a concurrency slot
 * and poison the dedup map, because none of the cleanup here runs on a promise
 * that never resolves.
 */
function withDeadline<T>(work: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout;
  const bell = new Promise<never>((_, rej) => {
    timer = setTimeout(() => rej(new Error(`${label} exceeded ${ms}ms`)), ms);
  });
  return Promise.race([work, bell]).finally(() => clearTimeout(timer)) as Promise<T>;
}

/**
 * Sentinel error thrown when the resolve slot is exhausted. The handler
 * translates it into 503; callers deeper in the stack (streamWithResume)
 * treat it as any other resolve failure and back off.
 */
const BUSY_ERROR = "busy";

async function resolveDedup(
  key: string,
  query: string,
  quality: Quality,
  trace?: Trace,
  canonical?: Canonical,
): Promise<DedupResult> {
  // Innertube-primary path is DIFFERENT from yt-dlp under load: yt-dlp
  // URLs happily serve many concurrent connections; YouTube's IOS URLs
  // reject the 2nd, 3rd, … concurrent GET to the same URL with 403.
  // Twenty listeners on the same fresh track therefore need twenty
  // fresh URLs, not one shared URL. Innertube resolve is cheap (~700 ms
  // in-process, no yt-dlp slot), so the cost of skipping the inflight
  // dedup is small: twenty parallel search+info calls, one URL each.
  //
  // For the yt-dlp fallback path we still dedup; that's where a naked
  // burst would fork twenty Python interpreters and light the CPU on
  // fire. See `backgroundYtdlpResolve()` for the tail path that keeps
  // yt-dlp single-flighted separately.
  if (innertubeEnabled() && !inCooldown(key)) {
    // Immediately mark the cooldown — success OR failure means the next
    // caller for this key inside the cooldown window skips Innertube and
    // goes straight to yt-dlp. This is the mitigation for Pass 5B's
    // per-video-per-egress throttle observation.
    markCooldown(key);
    try {
      const rec: MutableStrategyRecord = {
        name: "innertube", spawnMs: null, ytdlpMs: null, searchMs: null, extractMs: null,
      };
      const attemptStart = performance.now();
      const resolved = await resolveInnertube(query, quality, rec, canonical);
      trace?.addStrategy({
        name: rec.name,
        attemptMs: performance.now() - attemptStart,
        spawnMs: rec.spawnMs,
        ytdlpMs: rec.ytdlpMs,
        searchMs: rec.searchMs,
        extractMs: rec.extractMs,
        probeMs: null,
        probeSkipped: true,
        result: "ok",
      });
      return { resolved, sharedInflight: false };
    } catch (e) {
      console.warn(`[/api/tracks/stream] "${query}" — inline innertube failed (${(e as Error).message}); falling through to yt-dlp ladder`);
      // Fall through to the classic dedup-then-yt-dlp path below.
    }
  } else if (innertubeEnabled() && inCooldown(key)) {
    trace?.add("innertubeCooldown", true);
  }

  const existing = resolveInflight.get(key);
  if (existing) {
    // Joined an in-flight resolve — this caller pays the wait but not the
    // yt-dlp cost, and CRUCIALLY does not consume a resolve slot. Before
    // Pass 3 the handler acquired a slot before this check, so twenty
    // waiters on the same track exhausted MAX_CONCURRENT_RESOLVES=4 even
    // though only one process was actually running.
    const resolved = await existing;
    return { resolved, sharedInflight: true };
  }
  // Only the caller that will actually spawn yt-dlp acquires a slot; the
  // slot represents "I'm about to run a Python interpreter", not "I'm
  // touching the resolve code path". Cache-hit callers, having short-
  // circuited above, never reach this line at all.
  if (!acquireResolveSlot()) throw new Error(BUSY_ERROR);
  // The whole ladder gets a ceiling, not just each yt-dlp call, so a query can
  // never occupy the dedup slot longer than one caller could reasonably wait.
  // Skip Innertube here because we just tried it inline above (either it
  // worked and we returned, or it threw and we don't want to try it again).
  //
  // Pass 8: when the client supplied canonical (title, artist, duration,
  // trackId), take the candidate-matching path first — it turns the
  // fuzzy `ytsearch1:` blind pick into a scored, cached, correct pick,
  // and on failure (search timed out, all candidates rejected, no
  // survivor resolved) it throws with one of the sentinel messages
  // below so we still fall through to the classic ladder.
  const useCandidatePath =
    !!canonical && !!canonical.title && !!canonical.artist;
  const CANDIDATE_ERRORS = new Set([
    "candidate_search_failed",
    "no_matched_candidate",
    "all_candidates_failed",
  ]);
  const p = withDeadline(
    useCandidatePath
      ? resolveWithCandidates(query, quality, canonical!, trace).catch((e: Error) => {
          if (CANDIDATE_ERRORS.has(e.message)) {
            // Deliberate fall-through to classic ladder. Trace it so the
            // [PLAYBACK] line makes clear which lane satisfied the request.
            trace?.add("candidateFallback", e.message);
            return resolve(query, quality, trace, { skipInnertube: true });
          }
          throw e;
        })
      : resolve(query, quality, trace, { skipInnertube: true }),
    RESOLVE_LADDER_TIMEOUT_MS,
    `resolve("${query}")`,
  ).finally(() => {
    resolveInflight.delete(key);
    releaseResolveSlot();
  });
  resolveInflight.set(key, p);
  const resolved = await p;
  return { resolved, sharedInflight: false };
}

/* ─── Instrumentation ──────────────────────────────────────────────── */

/**
 * Single-line playback timing report.
 *
 * We used to sprinkle `console.log`s at each hop and try to correlate them
 * by hand from grep. On a busy server those interleave with everyone
 * else's requests and become useless. A `Trace` accumulates timings in
 * one object, tagged with a short id, and `.done()` prints exactly one
 * line so you can `grep '\[PLAYBACK\]' | sort -k` to rank slow requests.
 *
 * Marks are milliseconds since the request arrived, so subtracting two
 * marks gives the wall time of the phase between them.
 */
/**
 * Structured record of one strategy attempt inside `resolve()`. Emitted
 * as `[STRATEGY]` at attempt completion so we can attribute the ~6 s cold
 * floor to a specific phase without having to correlate scattered log
 * lines from a busy container.
 */
export type StrategyRecord = {
  name: string;                 // "yt:default", "innertube", "audius", ...
  attemptMs: number;            // wall time from resolve() picking this to it returning
  spawnMs: number | null;       // yt-dlp only: process.spawn -> first stdout data
  ytdlpMs: number | null;       // yt-dlp only: spawn -> close
  searchMs: number | null;      // innertube only: yt.search() duration
  extractMs: number | null;     // innertube only: yt.getBasicInfo() duration
  probeMs: number | null;       // ranged HEAD-like GET on the resolved URL
  probeSkipped: boolean;        // set when the strategy short-circuited before probing
  result: "ok" | "yt_error" | "probe_failed" | "bot_check" | "network" | "unknown";
  errorMsg?: string;
};

class Trace {
  readonly id: string;
  readonly startedAt: number;
  private marks: Record<string, number> = {};
  private extras: Record<string, string | number | boolean> = {};
  private strategies: StrategyRecord[] = [];

  constructor() {
    // Six hex characters — enough to disambiguate concurrent requests in a
    // log window, short enough not to dominate the line.
    this.id = Math.random().toString(16).slice(2, 8);
    this.startedAt = performance.now();
  }

  now(): number {
    return performance.now();
  }

  mark(name: string): number {
    const t = performance.now() - this.startedAt;
    this.marks[name] = t;
    return t;
  }

  add(key: string, value: string | number | boolean) {
    this.extras[key] = value;
  }

  addStrategy(rec: StrategyRecord) {
    this.strategies.push(rec);
    // Emit per-strategy on its own line so the summary [PLAYBACK] can stay
    // one-line-per-request. `spawn`/`ytdlp`/`probe` are optional — missing
    // ones print `-` rather than a bogus zero so the reader isn't misled.
    const spawn = rec.spawnMs === null ? "-" : `${rec.spawnMs.toFixed(0)}ms`;
    const ytdlp = rec.ytdlpMs === null ? "-" : `${rec.ytdlpMs.toFixed(0)}ms`;
    const search = rec.searchMs === null ? "-" : `${rec.searchMs.toFixed(0)}ms`;
    const extract = rec.extractMs === null ? "-" : `${rec.extractMs.toFixed(0)}ms`;
    const probe = rec.probeSkipped ? "skipped" : rec.probeMs === null ? "-" : `${rec.probeMs.toFixed(0)}ms`;
    console.log(
      `[STRATEGY] id=${this.id} name=${rec.name} attempt=${rec.attemptMs.toFixed(0)}ms` +
        ` spawn=${spawn} ytdlp=${ytdlp} search=${search} extract=${extract} probe=${probe} result=${rec.result}` +
        (rec.errorMsg ? ` err="${rec.errorMsg.slice(0, 80).replace(/\s+/g, " ")}"` : ""),
    );
  }

  done(query: string, outcome: string) {
    const parts: string[] = [`total=${this.marks.done?.toFixed(0) ?? "?"}ms`];
    for (const [k, v] of Object.entries(this.marks)) {
      if (k === "done") continue;
      parts.push(`${k}=${v.toFixed(0)}ms`);
    }
    for (const [k, v] of Object.entries(this.extras)) parts.push(`${k}=${v}`);
    if (this.strategies.length > 0) {
      parts.push(`strategies=${this.strategies.length}`);
    }
    // Query is truncated so a giant paste doesn't blow up the log; it is
    // also a cache key so exposing the first 60 chars is fine, but any
    // resolved CDN URL (a real secret while the signature is fresh)
    // stays out — we never put one in `add()`.
    console.log(
      `[PLAYBACK] id=${this.id} q="${query.slice(0, 60)}" ${outcome} ${parts.join(" ")}`,
    );
  }
}

/* ─── Handler ──────────────────────────────────────────────────────── */

export async function GET(req: NextRequest) {
  const trace = new Trace();
  const q = (req.nextUrl.searchParams.get("q") ?? "").trim();
  if (!q) return err(400, "missing_query");
  // Bound the search term. It is interpolated into a yt-dlp `ytsearch1:` URL
  // and used as a cache key; an unbounded string is both a memory and a
  // process-argument hazard.
  if (q.length > MAX_QUERY_LEN) return err(400, "query_too_long");
  const quality = parseQuality(req.nextUrl.searchParams.get("quality"));

  // Guests in a public room may listen along, so this endpoint stays reachable
  // without a session — but only for work that is already paid for. See the
  // cache-miss branch below.
  const user = await currentUser().catch(() => null);
  const ip = clientIp(req);

  const bucket = user
    ? { key: `stream:u:${user.id}`, ...rateLimits.stream }
    : { key: `stream:anon:${ip}`, ...rateLimits.streamAnon };
  const rl = await rateLimit(bucket.key, bucket.max, bucket.windowMs);
  if (!rl.ok) return err(429, "rate_limited");

  const target = cachePathFor(q, quality);
  const key = hashKey(q, quality);
  const range = req.headers.get("range");
  // Canonical metadata from the discovery layer (usually iTunes). Present
  // when the client's `streamUrl` was built by songs / playlists /
  // recommend with the Pass 8 extras — falls back to the pre-Pass-8
  // "q only" shape when missing, and the classic ladder handles it.
  const rawTrackId = (req.nextUrl.searchParams.get("t") ?? "").trim().slice(0, 80) || undefined;
  const rawTitle = (req.nextUrl.searchParams.get("title") ?? "").trim().slice(0, 200) || undefined;
  const rawArtist = (req.nextUrl.searchParams.get("artist") ?? "").trim().slice(0, 200) || undefined;
  const rawDurationSec = Number(req.nextUrl.searchParams.get("d") ?? 0) || undefined;
  const canonical: Canonical | undefined =
    rawTitle && rawArtist
      ? {
          trackId: rawTrackId,
          title: rawTitle,
          artist: rawArtist,
          durationSec: rawDurationSec,
        }
      : undefined;
  // Two fields common to every cache/playback log line for this request.
  // Emitting them everywhere makes cross-correlating [RESOLVED_CACHE] with
  // [PLAYBACK] a single grep.
  trace.add("keyId", keyId(key));
  trace.add("quality", quality);

  // Pre-fetch the match cache entry (Redis L1 → Postgres L2). Used for
  // BOTH the response's intro-offset header (so preview-first swap seeks
  // to the right position) and later to decide whether we need to trigger
  // background silence detection after resolve. Free lookup — a Redis GET
  // when warm, a single Postgres select otherwise.
  const cachedMatch =
    canonical?.trackId ? await getCachedMatch(canonical.trackId) : null;
  const introOffsetMs = cachedMatch?.introOffsetMs ?? null;
  const attachIntroHeader = (res: Response): Response => {
    if (introOffsetMs != null) {
      res.headers.set("X-Ravible-Intro-Offset-Ms", String(introOffsetMs));
    }
    return res;
  };

  // 1. Full cache hit — instant, seek works natively, costs us a file read.
  if (existsSync(target) && statSync(target).size > 0) {
    trace.mark("diskCacheHit");
    trace.mark("done");
    trace.done(q, "outcome=disk_cache");
    return attachIntroHeader(serveFile(req, target, range));
  }

  // 2. Cache miss. Everything past this point spawns yt-dlp, opens an outbound
  //    connection and writes to disk. That is exactly the "anonymous compute
  //    gateway" an unauthenticated caller must not be handed: without this
  //    check, anyone could drive unlimited yt-dlp invocations and fill the
  //    disk with a stream of unique queries. Signed-in users warm the cache;
  //    guests ride along on what's already there.
  if (!user) return err(401, "authentication_required");

  // Warm probe (`Range: bytes=0-0`) from the client's prewarm — the next
  // queue tracks and the top search results. It used to go through the full
  // path: an Innertube resolve that marked the 60 s per-key cooldown, a hybrid
  // stream the client dropped after one byte (so nothing was cached), and then
  // the REAL play inside that minute found Innertube in cooldown and fell to a
  // cold yt-dlp resolve (4-9 s). Prewarming made the next song slower.
  // Now a warm answers at once and, in the background, resolves the yt-dlp URL
  // into the URL cache without touching Innertube; the real play is then a
  // URL-cache hit served by `proxy()` (Range-capable, tees to disk).
  if (range?.trim() === "bytes=0-0") {
    const look = await cachedResolved(key);
    if (!look.resolved && bgYtdlpInflight.size < WARM_MAX_INFLIGHT) {
      void backgroundYtdlpResolve(key, q, quality, cachedMatch?.videoId)
        .then((r) => (r ? storeResolved(key, r) : undefined))
        .catch(() => 0);
      console.log(`[WARM] id=${trace.id} keyId=${keyId(key)} q="${q.slice(0, 50)}" videoId=${cachedMatch?.videoId ?? "-"}`);
    }
    return attachIntroHeader(
      new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } }),
    );
  }

  await ensureCacheDir();
  const partial = target + ".part";

  // 2. Resolve + proxy with one automatic retry. YouTube pre-signed URLs can
  //    expire earlier than our memoised TTL suggests — first user's cached
  //    URL still looks fresh in our Map, but upstream 403s the second user's
  //    proxy call. On any proxy failure, drop the memoised URL, re-resolve
  //    from scratch, and try again. Two-attempt cap prevents runaway loops
  //    if the actual source is broken.
  //
  // Slot acquisition lives inside `resolveDedup` now (Pass 3): only the
  // caller that will actually spawn yt-dlp takes a slot. Cache hits and
  // single-flight waiters never reach that path, so under a 20-user burst
  // on one fresh track we spawn one process, share it with 19 waiters,
  // and refuse no one at the gate. The BUSY_ERROR path below turns a
  // genuinely full slot budget into 503 for the caller that would have
  // been the resolver.

  let lastErr: Error | null = null;
  {
  // Track which lane satisfied this request. Set once per attempt; the last
  // value wins, which is what we want when the retry loop cycles through
  // stale URLs before landing on a fresh one.
  let sourceLane: "url_cache_local" | "url_cache_redis" | "inflight_wait" | "cold_resolve" = "cold_resolve";
  for (let attempt = 0; attempt < 2; attempt++) {
    // Only try the URL cache on the first attempt — the second attempt is
    // reached because the URL we held turned out to be dead, and
    // `dropResolved` has already invalidated it. Going back to the cache
    // now would just re-fetch the same corpse.
    let resolved: Resolved | null = null;
    if (attempt === 0) {
      const look = await cachedResolved(key);
      console.log(
        `[RESOLVED_CACHE] id=${trace.id} keyId=${keyId(key)} quality=${quality} memory=${look.memory} redis=${look.redis}` +
          (look.ttlMs !== null ? ` ttl=${look.ttlMs}ms` : "") +
          ` latency=${look.latencyMs.toFixed(1)}ms` +
          (look.redisError ? ` redis_error=${look.redisError}` : ""),
      );
      if (look.resolved) {
        resolved = look.resolved;
        sourceLane = look.memory === "hit" ? "url_cache_local" : "url_cache_redis";
        trace.mark("urlCacheHit");
        trace.add("source", resolved.sourceName);
      }
    }
    if (!resolved) {
      try {
        trace.mark("resolveStart");
        const dr = await resolveDedup(key, q, quality, trace, canonical);
        resolved = dr.resolved;
        trace.mark("resolveEnd");
        trace.add("source", resolved.sourceName);
        if (dr.sharedInflight) {
          // We joined an in-flight resolve — the resolver already writes
          // its own store, so re-writing is redundant. Label the outcome
          // so the log doesn't lie about a wait being cold work.
          sourceLane = "inflight_wait";
          trace.add("sharedInflight", true);
        } else if (resolved.sourceName === "innertube") {
          // Do NOT cache the Innertube URL — it only serves the first
          // 1 MB. The hybrid driver writes the yt-dlp URL (once the
          // background resolve returns) into the URL cache instead, so
          // future plays skip Innertube entirely and hit the fast
          // yt-dlp URL cache path.
          sourceLane = "cold_resolve";
          trace.add("hybrid", true);
        } else {
          sourceLane = "cold_resolve";
          const store = await storeResolved(key, resolved);
          console.log(
            `[RESOLVED_CACHE] id=${trace.id} keyId=${keyId(key)} op=set memory=${store.memory} redis=${store.redis}` +
              ` ttl=${store.ttlMs}ms latency=${store.latencyMs.toFixed(1)}ms` +
              (store.redisError ? ` redis_error=${store.redisError}` : ""),
          );
        }
      } catch (e) {
        lastErr = e as Error;
        // A truly-full slot budget is a real backpressure signal — return
        // 503 so the caller retries. The old top-of-handler path did the
        // same thing; we just fire it here so cache hits and inflight
        // waiters can proceed above without ever hitting the gate.
        if (lastErr.message === BUSY_ERROR) {
          trace.mark("done");
          trace.done(q, "outcome=busy");
          return err(503, "busy");
        }
        console.warn(`[/api/tracks/stream] "${q}" — resolve (attempt ${attempt + 1}) failed:`, lastErr.message);
        continue;
      }
    }
    try {
      trace.mark("proxyStart");
      const useHybrid =
        resolved.sourceName === "innertube" && hybridSupportsRange(range);
      let res: Response;
      if (useHybrid) {
        res = await proxyHybrid(resolved, range, key, target, partial, q, quality, trace);
        // proxyHybrid marks `firstByte` itself the moment the first
        // 256 KB response header lands — sourceLane already reflects
        // cold_resolve / inflight_wait for the tracing summary.
      } else {
        if (resolved.sourceName === "innertube") {
          // Innertube URL but the request is a mid-file seek — the 1 MB
          // window can't cover it. Drop the URL and force the ladder to
          // give us a yt-dlp URL on the retry loop's next attempt.
          await dropResolved(key);
          throw new Error("innertube_unsupported_range");
        }
        res = await proxy(resolved, range, key, target, partial, q, quality);
        trace.mark("firstByte");
      }
      trace.mark("done");
      trace.done(q, `outcome=${sourceLane}`);
      // If we have a match cache entry with no intro-offset yet, kick off
      // background silence detection so the NEXT play of this track can
      // seek the preview→stream swap into the correct position. Skip for
      // channels we treat as trusted-aligned (Topic, VEVO) — the offset
      // there is essentially always 0 and running ffmpeg on every one
      // would just waste CPU. Fire-and-forget: never blocks the client.
      if (
        canonical?.trackId &&
        cachedMatch &&
        cachedMatch.introOffsetMs == null &&
        !isTrustedAlignedChannel(cachedMatch.channel)
      ) {
        void backgroundDetectIntroOffset(canonical.trackId, resolved.url).catch(() => 0);
      }
      return attachIntroHeader(res);
    } catch (e) {
      lastErr = e as Error;
      await dropResolved(key);
      console.warn(`[/api/tracks/stream] "${q}" — proxy (attempt ${attempt + 1}, ${resolved.sourceName}) failed:`, lastErr.message);
    }
  }
  trace.mark("done");
  trace.done(q, "outcome=fail");
  // Upstream failure details (yt-dlp stderr, internal paths, URLs) stay in the
  // server log; the client gets the code only.
  return err(502, "resolve_failed");
  }
}

/* ─── Cache hit ────────────────────────────────────────────────────── */

function serveFile(req: NextRequest, file: string, rangeHeader: string | null): Response {
  const stat = statSync(file);
  const total = stat.size;
  const type = mimeFor(file);

  if (rangeHeader) {
    const parsed = parseRange(rangeHeader, total);
    if (!parsed) {
      return new Response("Invalid Range", {
        status: 416,
        headers: { "Content-Range": `bytes */${total}` },
      });
    }
    const [start, end] = parsed;
    const chunk = createReadStream(file, { start, end });
    return new Response(Readable.toWeb(chunk) as ReadableStream, {
      status: 206,
      headers: {
        "Content-Type": type,
        "Content-Length": String(end - start + 1),
        "Content-Range": `bytes ${start}-${end}/${total}`,
        "Accept-Ranges": "bytes",
        "Cache-Control": "public, max-age=3600",
        "X-Ravible-Source": "cache",
      },
    });
  }

  const full = createReadStream(file);
  return new Response(Readable.toWeb(full) as ReadableStream, {
    status: 200,
    headers: {
      "Content-Type": type,
      "Content-Length": String(total),
      "Accept-Ranges": "bytes",
      "Cache-Control": "public, max-age=3600",
      "X-Ravible-Source": "cache",
    },
  });
}

/* ─── Proxy phase ──────────────────────────────────────────────────── */

/**
 * Parse a request Range header, returning [start, end?] where end is
 * undefined for open-ended (`bytes=X-`). Any malformed input treated as
 * "no range".
 */
function parseRequestRange(header: string | null): { start: number; end?: number } {
  if (!header) return { start: 0 };
  const m = /^bytes=(\d+)-(\d+)?$/.exec(header.trim());
  if (!m) return { start: 0 };
  const start = parseInt(m[1], 10) || 0;
  const end = m[2] ? parseInt(m[2], 10) : undefined;
  return { start, end };
}

/**
 * Do the initial upstream fetch to size things up (Content-Length, mime,
 * total size). Returns the initial response — we don't consume it here;
 * the caller passes its body straight into streamWithResume so we don't
 * lose the first chunk of bytes.
 */
async function initialUpstream(url: string, rangeHeader: string | null, requiresRange = false) {
  const headers: Record<string, string> = {};
  if (rangeHeader) {
    headers.Range = rangeHeader;
  } else if (requiresRange) {
    // IOS-signed URLs (currently only what Innertube returns) reject full-
    // file GETs with 403. Adding an open-ended Range makes YouTube's CDN
    // treat it as a progressive-download request and answer 206.
    headers.Range = "bytes=0-";
  }
  const upstream = await fetch(url, { headers, ...(await getDispatcher()) });
  if (!upstream.ok && upstream.status !== 206) {
    throw new Error(`upstream ${upstream.status}`);
  }
  if (!upstream.body) throw new Error("upstream has no body");
  return upstream;
}

/* ─── Background yt-dlp resolve (for hybrid handoff) ──────────────── */

// Distinct dedup map for background yt-dlp resolves. Kept separate from
// `resolveInflight` because the ladder-based inflight tracks whatever
// strategy fired first, whereas the hybrid tail specifically wants a
// yt-dlp URL and shouldn't get an Innertube URL back if a same-key
// caller happens to already be waiting on the ladder.
const bgYtdlpInflight = new Map<string, Promise<Resolved | null>>();
/** Cap on concurrent background yt-dlp resolves a warm probe may start, so a
 *  burst of prewarms can't pile Python processes onto the VPS. Tails for real
 *  plays are not counted against this — they always run. */
const WARM_MAX_INFLIGHT = 3;

/**
 * Kick off — or join — a background resolve that supplies the tail of a
 * hybrid stream once the Innertube 1 MB window is exhausted. Never throws:
 * on any failure it resolves to `null`, which the hybrid driver treats as
 * "close gracefully after the Innertube 1 MB".
 *
 * When `videoId` is known (i.e. the primary resolve was resolveInnertubePlayer,
 * which is now the default fast-path), we ask Innertube again for a fresh
 * URL — 200-400 ms and no Python spawn — and by construction the returned
 * format has the same mime + total size, so the `sameFile` handoff check
 * inside `driveHybrid` succeeds. This was the fix for the "song stops at
 * about 1 minute" bug: the old path went straight to yt-dlp, which on our
 * datacenter IP frequently 403s / "Requested format is not available" — the
 * handoff then failed and the stream ended at 1 MB, and 1 MB of ~128 kbps
 * audio is ~65 s, which is exactly what listeners saw.
 *
 * If the Innertube re-resolve fails (or no videoId is available) we fall
 * through to the classic yt-dlp ladder, so reliability is unchanged.
 *
 * Slot accounting for the yt-dlp path is left to `resolveDedup` inside
 * `resolve()`: this function calls the ladder with `skipInnertube: true`,
 * so it acquires exactly one resolve slot when it actually spawns yt-dlp
 * and releases it in the same finally() as any other resolver.
 */
function backgroundYtdlpResolve(
  key: string,
  query: string,
  quality: Quality,
  videoId?: string,
): Promise<Resolved | null> {
  const existing = bgYtdlpInflight.get(key);
  if (existing) return existing;
  const p: Promise<Resolved | null> = (async () => {
    // Innertube tail re-resolve is gated: on the current VPS it returns
    // IOS URLs that ALSO hit the 512 KB cap, so calling it here just
    // wastes a round trip before failing over to yt-dlp anyway. Enable
    // with TANDEM_INNERTUBE_PLAYER=true where the direct player API is
    // known to return uncapped URLs.
    if (videoId && process.env.TANDEM_INNERTUBE_PLAYER === "true") {
      try {
        const fresh = await resolveInnertubePlayer(videoId, quality);
        return { ...fresh, videoId };
      } catch (e) {
        console.warn(`[/api/tracks/stream] "${query}" — bg innertube re-resolve failed (${(e as Error).message}); falling back to yt-dlp`);
      }
    }
    // Resolve the SAME video Innertube picked, so the tail splices onto the
    // head byte-for-byte. A fresh `ytsearch1:` can land on a different upload
    // with a different content_length; the hybrid then fails its sameFile
    // check (format_mismatch) and the song stops at the handoff.
    if (videoId) {
      const directUrl = `https://www.youtube.com/watch?v=${videoId}`;
      for (const strat of [YT_STRATS.ytdefault, YT_STRATS.android_vr, YT_STRATS.web_safari]) {
        try {
          const rec: MutableStrategyRecord = { name: strat.name, spawnMs: null, ytdlpMs: null, searchMs: null, extractMs: null };
          const r = await withDeadline(
            resolveYtdlpAnyEgress(strat, query, quality, rec, directUrl),
            RESOLVE_TIMEOUT_MS,
            `bg-ytdlp-vid(${videoId})`,
          );
          return { ...r, videoId };
        } catch {
          /* try the next client, then fall back to a search */
        }
      }
    }
    try {
      // We don't hold a Trace here — the outer request's Trace is done
      // with the strategy line by the time this settles.
      return await withDeadline(
        resolve(query, quality, undefined, { skipInnertube: true }),
        RESOLVE_LADDER_TIMEOUT_MS,
        `bg-ytdlp("${query}")`,
      );
    } catch (e) {
      console.warn(`[/api/tracks/stream] "${query}" — background yt-dlp for hybrid tail failed: ${(e as Error).message}`);
      return null;
    }
  })().finally(() => bgYtdlpInflight.delete(key));
  bgYtdlpInflight.set(key, p);
  return p;
}

/* ─── Hybrid Innertube → yt-dlp streamer ───────────────────────────── */

/**
 * When the resolver returned an Innertube URL, we take a distinct path
 * from `proxy()`:
 *
 *   1. Kick off a background yt-dlp resolve immediately (fire-and-forget
 *      but promise-tracked; joins the bg dedup map).
 *   2. Return the client Response NOW, driving bytes into `clientPass`
 *      from a chain of 256 KB Range requests against the Innertube URL.
 *      The first chunk lands in ~700 ms, matching Pass 5A's TTFA figure.
 *   3. When our byte cursor reaches `INNERTUBE_HANDOFF_BYTE`, await the
 *      background yt-dlp URL, then continue streaming with
 *      `Range: bytes=<cursor>-` against it. `teeToCache` writes the
 *      continuous byte stream to disk as it goes, so a future play hits
 *      `disk_cache` at ~10 ms.
 *
 * Only supported for full-file requests (no client Range, or `bytes=0-`).
 * For a mid-file seek (`bytes=X-` with X > 0 or arbitrary `X-Y`), the
 * caller in the handler routes through the classic `proxy()` path with
 * a yt-dlp URL instead — Innertube can only serve the first 1 MB.
 */
function hybridSupportsRange(rangeHeader: string | null): boolean {
  if (!rangeHeader) return true;
  const trimmed = rangeHeader.trim();
  return trimmed === "bytes=0-" || trimmed === "bytes=0-0";
}

async function proxyHybrid(
  innertube: Resolved,
  rangeHeader: string | null,
  key: string,
  target: string,
  partial: string,
  query: string,
  quality: Quality,
  trace: Trace,
): Promise<Response> {
  // Start the background yt-dlp resolve BEFORE we write a single byte —
  // by the time the four Innertube chunks land, yt-dlp usually has too.
  const bgStart = performance.now();
  const ytdlpPromise = backgroundYtdlpResolve(key, query, quality, innertube.videoId);

  const isFull = !rangeHeader || rangeHeader.trim() === "bytes=0-";
  const alreadyDownloading = existsSync(partial);
  const shouldCache = isFull && !alreadyDownloading;

  const totalSize = innertube.filesize;
  const clientPass = new PassThrough();
  const cacheOut = shouldCache ? createWriteStream(partial) : null;

  // Fetch the first chunk INLINE — this is what defines TTFA. Any error
  // here is a real failure; we throw before opening the response so the
  // handler can fall through to the ladder retry.
  const firstEnd = Math.min(INNERTUBE_CHUNK_BYTES - 1, INNERTUBE_HANDOFF_BYTE - 1, totalSize - 1);
  const first = await fetchInnertubeChunk(innertube.url, 0, firstEnd);
  if (!first.ok || !first.body) {
    throw new Error(`hybrid: first chunk status ${first.status}`);
  }
  trace.mark("firstByte");
  trace.add("hybridFirstChunk", true);

  const responseHeaders = new Headers({
    "Content-Type": innertube.mime,
    "Cache-Control": "no-store",
    "X-Ravible-Source": `live:hybrid:innertube+yt-dlp`,
  });
  // Advertise seekability so the browser enables the scrub bar. The hybrid
  // body itself is a plain 200 stream and can't serve an arbitrary Range,
  // but when the listener actually seeks the browser opens a FRESH request
  // with `Range: bytes=X-`; that request no longer matches
  // hybridSupportsRange(), so the handler resolves the (now-cached) yt-dlp
  // URL and serves the seek through `proxy()`, which supports Range. For the
  // browser to map a seek position to a byte offset it needs the total size,
  // which we know exactly (the spliced stream is exactly `filesize` bytes —
  // Innertube and yt-dlp resolve the same m4a itag). Without Content-Length +
  // Accept-Ranges the scrub bar is dead, which is the "can't seek" report.
  if (totalSize > 0) {
    responseHeaders.set("Content-Length", String(totalSize));
    responseHeaders.set("Accept-Ranges", "bytes");
  } else {
    responseHeaders.set("Accept-Ranges", "none");
  }

  // Fire and forget — writes the rest of the file to clientPass (and, if
  // shouldCache, to disk) in the background, waiting for the yt-dlp
  // handoff when the first 1 MB is exhausted. Client aborts / errors
  // land in the catch below.
  const ac = new AbortController();
  clientPass.on("close", () => ac.abort());
  driveHybrid({
    innertube,
    firstChunkBody: first.body,
    firstChunkEnd: firstEnd,
    totalSize,
    key,
    query,
    quality,
    ytdlpPromise,
    bgStart,
    clientPass,
    cacheOut,
    partial,
    target,
    trace,
    signal: ac.signal,
  }).catch((e) => {
    console.warn(`[/api/tracks/stream] hybrid driver error: ${(e as Error).message}`);
    if (!clientPass.destroyed) clientPass.end();
    if (cacheOut && !cacheOut.destroyed) cacheOut.destroy();
    fs.rm(partial, { force: true }).catch(() => {});
  });

  return new Response(Readable.toWeb(clientPass) as ReadableStream, {
    status: 200,
    headers: responseHeaders,
  });
}

async function fetchInnertubeChunk(
  url: string,
  start: number,
  end: number,
  signal?: AbortSignal,
): Promise<{ ok: boolean; status: number; body?: ReadableStream<Uint8Array> }> {
  const timeout = AbortSignal.timeout(INNERTUBE_CHUNK_TIMEOUT_MS);
  const composite = signal ? AbortSignal.any([timeout, signal]) : timeout;
  const res = await fetch(url, {
    headers: { Range: `bytes=${start}-${end}` },
    signal: composite,
    ...(await getDispatcher()),
  });
  const ok = res.status === 206 || res.status === 200;
  if (!ok) {
    await res.body?.cancel();
    return { ok: false, status: res.status };
  }
  return { ok: true, status: res.status, body: res.body as ReadableStream<Uint8Array> };
}

async function drainInto(
  body: ReadableStream<Uint8Array>,
  clientPass: PassThrough,
  cacheOut: ReturnType<typeof createWriteStream> | null,
): Promise<number> {
  let written = 0;
  const reader = body.getReader();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value);
      if (!clientPass.destroyed) {
        if (!clientPass.write(chunk)) {
          // Backpressure — wait for drain before pulling more.
          await new Promise<void>((r) => clientPass.once("drain", r));
        }
      }
      if (cacheOut && !cacheOut.destroyed) cacheOut.write(chunk);
      written += chunk.length;
    }
  } finally {
    reader.releaseLock();
  }
  return written;
}

type HybridOpts = {
  innertube: Resolved;
  firstChunkBody: ReadableStream<Uint8Array>;
  firstChunkEnd: number;
  totalSize: number;
  key: string;
  query: string;
  quality: Quality;
  ytdlpPromise: Promise<Resolved | null>;
  bgStart: number;
  clientPass: PassThrough;
  cacheOut: ReturnType<typeof createWriteStream> | null;
  partial: string;
  target: string;
  trace: Trace;
  signal: AbortSignal;
};

async function driveHybrid(opts: HybridOpts): Promise<void> {
  // Phase 1: drain first chunk (already fetched inline for TTFA).
  let cursor = await drainInto(opts.firstChunkBody, opts.clientPass, opts.cacheOut);
  const targetCursor = Math.min(INNERTUBE_HANDOFF_BYTE, opts.totalSize);

  // Phase 2: keep pulling 256 KB chunks from Innertube until 1 MB.
  while (cursor < targetCursor) {
    if (opts.signal.aborted) throw new Error("client_abort");
    const end = Math.min(cursor + INNERTUBE_CHUNK_BYTES - 1, targetCursor - 1);
    const chunk = await fetchInnertubeChunk(opts.innertube.url, cursor, end, opts.signal);
    if (!chunk.ok || !chunk.body) {
      throw new Error(`hybrid: innertube chunk status ${chunk.status} at byte ${cursor}`);
    }
    cursor += await drainInto(chunk.body, opts.clientPass, opts.cacheOut);
  }
  opts.trace.add("bytesFromInnertube", cursor);

  // Phase 3: handoff. If the file was entirely inside the Innertube
  // window, close cleanly — no yt-dlp needed.
  if (cursor >= opts.totalSize) {
    opts.clientPass.end();
    if (opts.cacheOut) opts.cacheOut.end();
    await commitCache(opts, cursor);
    logHybrid(opts, cursor, /* handoffUsed */ false, /* handoffOk */ true, 0, null);
    return;
  }

  const waitStart = performance.now();
  let ytdlpResolved = await Promise.race([
    opts.ytdlpPromise,
    new Promise<null>((r) => setTimeout(() => r(null), HANDOFF_WAIT_TIMEOUT_MS)),
  ]);

  // Never-truncate: if the first background resolve did not land in time,
  // do NOT end the stream (that fires `ended` on the client and skips the
  // track mid-song — the "queue stalls / jumps on mobile" report). Instead
  // hold the connection open — the browser simply buffers — and keep
  // re-resolving yt-dlp until it succeeds or we hit the hard deadline. The
  // inflight-dedup in `backgroundYtdlpResolve` means concurrent listeners on
  // the same track still share one resolve per attempt.
  let handoffRetries = 0;
  const deadline = Date.now() + HANDOFF_HARD_DEADLINE_MS;
  while (!ytdlpResolved && Date.now() < deadline) {
    if (opts.signal.aborted) throw new Error("client_abort");
    await new Promise((r) => setTimeout(r, HANDOFF_RETRY_PAUSE_MS));
    if (opts.signal.aborted) throw new Error("client_abort");
    handoffRetries++;
    const retry = backgroundYtdlpResolve(opts.key, opts.query, opts.quality, opts.innertube.videoId);
    ytdlpResolved = await Promise.race([
      retry,
      new Promise<null>((r) => setTimeout(() => r(null), HANDOFF_WAIT_TIMEOUT_MS)),
    ]);
  }
  const waitMs = performance.now() - waitStart;
  opts.trace.add("handoffWaitMs", Math.round(waitMs));
  if (handoffRetries > 0) opts.trace.add("handoffRetries", handoffRetries);

  if (!ytdlpResolved) {
    // Only reached after the hard deadline — the tail source is genuinely
    // unavailable. End gracefully with what we delivered so the browser
    // fires `ended` (not `error`) and advances. Do NOT commit a truncated
    // cache entry.
    opts.clientPass.end();
    if (opts.cacheOut) opts.cacheOut.destroy();
    fs.rm(opts.partial, { force: true }).catch(() => {});
    logHybrid(opts, cursor, /* handoffUsed */ true, /* handoffOk */ false, waitMs, "yt_dlp_unavailable");
    return;
  }

  // Byte continuity: only splice from yt-dlp bytes[1MB..end] onto the
  // Innertube prefix if we are confident the two are the SAME file. The
  // Innertube URL and yt-dlp URL are separately-signed views of some
  // YouTube adaptive format; if the two clients happened to pick
  // different itags (e.g. Innertube=140 aac vs yt-dlp=251 opus), byte
  // 1048576 in one is a different position in the other and the resulting
  // clientPass would be an invalid MP4/WebM. `mime` + `filesize` is a
  // best-effort proxy for "same file" — same MIME and same total length
  // together are enough of a fingerprint for the audio itag we ship.
  const sameFile =
    opts.innertube.mime === ytdlpResolved.mime &&
    (ytdlpResolved.filesize === 0 || ytdlpResolved.filesize === opts.totalSize);
  if (!sameFile) {
    // End gracefully with just the Innertube prefix; drop the partial
    // because we can't append safely and we've already committed those
    // bytes to the client's ear. The next play will resolve fresh via
    // the cached yt-dlp URL and cache the correct full file to disk.
    opts.clientPass.end();
    if (opts.cacheOut) opts.cacheOut.destroy();
    fs.rm(opts.partial, { force: true }).catch(() => {});
    logHybrid(opts, cursor, true, false, waitMs, `format_mismatch:mime=${opts.innertube.mime}/${ytdlpResolved.mime},size=${opts.totalSize}/${ytdlpResolved.filesize}`);
    return;
  }

  // Store the yt-dlp URL in the resolve cache so a future play of this
  // track skips both Innertube AND yt-dlp. Innertube URLs themselves are
  // never cached (1 MB cap makes them nearly worthless as URL-cache
  // entries).
  await storeResolved(opts.key, ytdlpResolved);

  // Phase 4: fetch the tail from yt-dlp starting at our current cursor.
  const tailUpstream = await fetch(ytdlpResolved.url, {
    headers: { Range: `bytes=${cursor}-` },
    signal: opts.signal,
    ...(await getDispatcher()),
  });
  if (!tailUpstream.ok && tailUpstream.status !== 206) {
    console.warn(`[/api/tracks/stream] hybrid: yt-dlp tail status ${tailUpstream.status}`);
    opts.clientPass.end();
    if (opts.cacheOut) opts.cacheOut.destroy();
    fs.rm(opts.partial, { force: true }).catch(() => {});
    logHybrid(opts, cursor, true, false, waitMs, "yt_dlp_range_status_" + tailUpstream.status);
    return;
  }
  if (!tailUpstream.body) throw new Error("hybrid: yt-dlp tail no body");
  cursor += await drainInto(tailUpstream.body as ReadableStream<Uint8Array>, opts.clientPass, opts.cacheOut);

  opts.clientPass.end();
  if (opts.cacheOut) opts.cacheOut.end();
  await commitCache(opts, cursor);
  logHybrid(opts, cursor, true, true, waitMs, null);
}

async function commitCache(opts: HybridOpts, cursor: number): Promise<void> {
  if (!opts.cacheOut) return;
  // The `.end()` on `cacheOut` returned control before Node actually flushed
  // the last buffered chunk to disk — Pass 5B's Test P saw two full-song
  // successes where the audio reached the client but the disk file was
  // still `.part` when we tried to rename. `finished()` waits for the
  // write stream to be closed AND drained, so rename happens exactly once
  // the bytes are on disk.
  try {
    const { finished } = await import("node:stream/promises");
    await finished(opts.cacheOut);
  } catch {
    // If waiting fails (already destroyed, etc.) treat as an aborted
    // write — drop the partial rather than promoting truncated bytes.
    await fs.rm(opts.partial, { force: true }).catch(() => {});
    return;
  }
  if (cursor === opts.totalSize) {
    try {
      await fs.rename(opts.partial, opts.target);
      console.log(`[/api/tracks/stream] cached ${opts.target} via hybrid (${cursor} bytes)`);
    } catch (e) {
      console.warn("[/api/tracks/stream] rename failed:", (e as Error).message);
    }
  } else {
    await fs.rm(opts.partial, { force: true }).catch(() => {});
  }
}

function logHybrid(
  opts: HybridOpts,
  bytesTotal: number,
  handoffUsed: boolean,
  handoffOk: boolean,
  waitMs: number,
  failureReason: string | null,
): void {
  console.log(
    `[HYBRID] id=${opts.trace.id} bytes=${bytesTotal}/${opts.totalSize} handoff=${handoffUsed ? (handoffOk ? "ok" : "fail") : "skipped"}` +
      ` handoffWaitMs=${Math.round(waitMs)} ytdlpBg=${Math.round(performance.now() - opts.bgStart)}ms` +
      (failureReason ? ` reason=${failureReason}` : ""),
  );
}

async function proxy(
  resolved: Resolved,
  rangeHeader: string | null,
  key: string,
  target: string,
  partial: string,
  // Carried purely so a mid-song resume can re-resolve. Without them the
  // resume path could only retry the URL it already had, so a genuinely
  // expired link ended the song early.
  query: string,
  quality: Quality,
): Promise<Response> {
  const upstream = await initialUpstream(resolved.url, rangeHeader, resolved.requiresRange);

  // Total content size (for progress bar, seek bar). Not set as
  // Content-Length in the response — keeping it chunked lets us end
  // gracefully on upstream cut without triggering the browser's
  // "premature EOF" error path (which used to bounce us to the 30-sec
  // iTunes fallback mid-song).
  //
  // Duration for m4a comes from the moov atom, which YouTube puts near
  // the start of the file, so the seek bar still shows the right length
  // after a few kilobytes are buffered.
  const isFull = !rangeHeader || rangeHeader.trim() === "bytes=0-";
  const alreadyDownloading = existsSync(partial);
  const shouldCache = isFull && !alreadyDownloading;

  const responseHeaders = new Headers({
    "Content-Type": resolved.mime,
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-store",
    "X-Ravible-Source": `live:${resolved.sourceName}`,
  });
  // Real audio length as reported by the upstream extractor, when we
  // have it. The player uses this to override iTunes' catalog duration
  // so the progress bar doesn't overshoot the shown total.
  if (resolved.resolvedDurationSec && resolved.resolvedDurationSec > 0) {
    responseHeaders.set("X-Ravible-Duration", String(Math.round(resolved.resolvedDurationSec)));
  }
  const upstreamRange = upstream.headers.get("content-range");
  if (upstreamRange) responseHeaders.set("Content-Range", upstreamRange);

  const requestedRange = parseRequestRange(rangeHeader);
  const startAt = requestedRange.start;

  const clientPass = new PassThrough();
  const cacheOut = shouldCache ? createWriteStream(partial) : null;

  // Fire and forget — the writer keeps pushing bytes to clientPass (and
  // optionally to cache) even after the Response is returned. Resumes on
  // upstream disconnect by re-resolving + Range-fetching from where we
  // left off, so mid-song cuts recover transparently.
  streamWithResume({
    initialUpstream: upstream,
    resolved,
    key,
    query,
    quality,
    startAt,
    requestedEnd: requestedRange.end,
    clientPass,
    cacheOut,
    partial,
    target,
  }).catch((e) => {
    console.warn(`[/api/tracks/stream] unrecoverable stream error: ${(e as Error).message}`);
    if (!clientPass.destroyed) clientPass.end();
    if (cacheOut && !cacheOut.destroyed) cacheOut.destroy();
    fs.rm(partial, { force: true }).catch(() => {});
  });

  return new Response(Readable.toWeb(clientPass) as ReadableStream, {
    status: upstream.status,
    headers: responseHeaders,
  });
}

/**
 * Consume `initialUpstream` into `clientPass` (and optionally `cacheOut`),
 * tracking absolute byte position via `startAt + delivered`. If the
 * upstream stream errors or ends short of `requestedEnd` (or short of
 * `resolved.filesize` when we know the total), transparently re-resolve
 * the URL and fetch a fresh Range covering `[position, requestedEnd]`.
 * Retries up to MAX_RESUME_ATTEMPTS times before giving up.
 *
 * "Giving up" ends `clientPass` GRACEFULLY (`.end()`, not `.destroy()`)
 * so the browser fires `ended` rather than `error` — the user hears the
 * portion we managed to fetch and playback moves cleanly to the next
 * track instead of falling back to a 30-second preview.
 */
const MAX_RESUME_ATTEMPTS = 3;

async function streamWithResume(opts: {
  initialUpstream: Response;
  resolved: Resolved;
  key: string;
  /** Needed to re-resolve on resume; see the note on proxy(). */
  query: string;
  quality: Quality;
  startAt: number;
  requestedEnd?: number;
  clientPass: PassThrough;
  cacheOut: ReturnType<typeof createWriteStream> | null;
  partial: string;
  target: string;
}) {
  let currentResolved = opts.resolved;
  let bytesDelivered = 0;
  let cacheErrored = false;
  let firstPass = true;

  if (opts.cacheOut) {
    opts.cacheOut.on("error", (e) => {
      cacheErrored = true;
      console.warn("[/api/tracks/stream] cache write failed:", e.message);
    });
  }

  const targetTotal = opts.requestedEnd !== undefined
    ? opts.requestedEnd - opts.startAt + 1
    : currentResolved.filesize > 0
      ? currentResolved.filesize - opts.startAt
      : Number.POSITIVE_INFINITY;

  const consumeOne = (upstream: Response): Promise<{ ended: boolean; error: Error | null }> => {
    return new Promise((resolve) => {
      const stream = Readable.fromWeb(upstream.body as never);
      stream.on("data", (chunk: Buffer) => {
        bytesDelivered += chunk.length;
        if (!opts.clientPass.destroyed) {
          if (!opts.clientPass.write(chunk)) stream.pause();
        }
        if (opts.cacheOut && !cacheErrored && !opts.cacheOut.destroyed) {
          opts.cacheOut.write(chunk);
        }
      });
      opts.clientPass.on("drain", () => stream.resume());
      stream.on("end", () => resolve({ ended: true, error: null }));
      stream.on("error", (e) => resolve({ ended: false, error: e }));
    });
  };

  for (let attempt = 0; attempt < MAX_RESUME_ATTEMPTS; attempt++) {
    let upstream: Response;
    if (firstPass) {
      upstream = opts.initialUpstream;
      firstPass = false;
    } else {
      // Resume from where we left off. Try the URL we already hold first —
      // an upstream that merely hiccuped will serve the rest of it, and that
      // costs one request instead of a fresh ~8 s resolve. Only when that URL
      // is genuinely dead do we re-resolve from the query.
      const resumeRange = opts.requestedEnd !== undefined
        ? `bytes=${opts.startAt + bytesDelivered}-${opts.requestedEnd}`
        : `bytes=${opts.startAt + bytesDelivered}-`;
      const fetchRange = (url: string) =>
        getDispatcher().then((d) => fetch(url, { headers: { Range: resumeRange }, ...d }));

      let ok = false;
      try {
        upstream = await fetchRange(currentResolved.url);
        ok = upstream.ok || upstream.status === 206;
        if (!ok) throw new Error(`resume ${upstream.status}`);
      } catch (e) {
        console.warn(
          `[/api/tracks/stream] resume ${attempt} on held url failed (${(e as Error).message}); re-resolving`,
        );
        // The held URL expired. Drop it from both cache tiers and resolve the
        // query again, then range-fetch the remainder from the fresh URL.
        await dropResolved(opts.key);
        try {
          const dr = await resolveDedup(opts.key, opts.query, opts.quality);
          currentResolved = dr.resolved;
          // Only the caller that ran the fresh resolve owns the write; the
          // shared-inflight branch is served by whoever started it.
          if (!dr.sharedInflight) await storeResolved(opts.key, currentResolved);
          upstream = await fetchRange(currentResolved.url);
          if (!upstream.ok && upstream.status !== 206) {
            throw new Error(`resume after re-resolve ${upstream.status}`);
          }
        } catch (e2) {
          console.warn(
            `[/api/tracks/stream] re-resolve for resume failed: ${(e2 as Error).message}; giving up`,
          );
          break;
        }
      }
      console.log(
        `[/api/tracks/stream] resume attempt ${attempt} via ${currentResolved.sourceName} from byte ${opts.startAt + bytesDelivered}`,
      );
    }

    const result = await consumeOne(upstream);
    if (result.ended) {
      // Reached upstream EOF. If we have a byte target and undershot, try
      // another resume; otherwise we're done cleanly.
      if (targetTotal !== Number.POSITIVE_INFINITY && bytesDelivered < targetTotal) {
        console.warn(
          `[/api/tracks/stream] short upstream: got ${bytesDelivered} of ${targetTotal} — resuming`,
        );
        continue;
      }
      break;
    }
    console.warn(
      `[/api/tracks/stream] upstream cut at byte ${opts.startAt + bytesDelivered}: ${result.error?.message}`,
    );
    if (attempt >= MAX_RESUME_ATTEMPTS - 1) break;
    // small backoff before retry
    await new Promise((r) => setTimeout(r, 300));
  }

  // GRACEFUL end — never destroy — so the browser fires `ended` instead of
  // `error`. Whatever we delivered plays out; the next click resolves fresh.
  opts.clientPass.end();
  if (opts.cacheOut) opts.cacheOut.end();

  // Commit or discard the cache file. Only rename to `target` if we got
  // the whole thing; otherwise drop it so the next full request re-fetches.
  if (opts.cacheOut && !cacheErrored && bytesDelivered > 0) {
    const complete =
      targetTotal === Number.POSITIVE_INFINITY
        ? false // no known total → don't commit as "complete"
        : bytesDelivered >= targetTotal;
    if (complete) {
      try {
        await fs.rename(opts.partial, opts.target);
        console.log(`[/api/tracks/stream] cached ${opts.target} via ${currentResolved.sourceName} (${bytesDelivered} bytes)`);
      } catch (e) {
        console.warn("[/api/tracks/stream] rename failed:", (e as Error).message);
      }
    } else {
      await fs.rm(opts.partial, { force: true }).catch(() => {});
    }
  } else if (opts.cacheOut) {
    await fs.rm(opts.partial, { force: true }).catch(() => {});
  }
}

/* ─── Resolution: try strategies until one gives us a working URL ──── */

/**
 * Cheap reachability check on a resolved URL.
 *
 * Load-bearing: a strategy can hand back a perfectly well-formed URL that
 * this host cannot actually reach — YouTube's `tv_embedded` client resolves
 * fine on a network where `googlevideo.com` is blocked, so without this
 * probe the ladder "succeeds" on a dead URL and never falls through to
 * SoundCloud or Audius. One 1-byte Range request settles it.
 */
/**
 * Probe timeout ceiling.
 *
 * The old 8 s value was picked to survive a slow-but-healthy round trip
 * through the proxy. In practice a URL that isn't going to work fails much
 * faster than that — DNS refuses, TLS resets, or 4xx come back well inside
 * a second. What eight seconds bought us was a long tail of hung waits
 * during a bot-check squall, and each fallback strategy paid it in turn,
 * so a fully-blocked cold resolve stacked minutes of probes. Two seconds
 * is enough for a normal-latency answer through the proxy and short enough
 * that a broken strategy exits promptly.
 */
const PROBE_TIMEOUT_MS = 2000;

async function probe(url: string): Promise<{ ok: boolean; durationMs: number }> {
  const t0 = performance.now();
  try {
    const res = await fetch(url, {
      headers: { Range: "bytes=0-0" },
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
      ...(await getDispatcher()),
    });
    // 206 is the expected answer; 200 means the server ignored Range but
    // is still serving. Anything else (403 expired, 404, 5xx) is a miss.
    const ok = res.status === 206 || res.status === 200;
    await res.body?.cancel();
    return { ok, durationMs: performance.now() - t0 };
  } catch {
    // DNS failure, TLS reset, timeout — all mean "can't fetch this here".
    return { ok: false, durationMs: performance.now() - t0 };
  }
}

/**
 * "Sign in to confirm you're not a bot" — YouTube's blanket rejection for
 * a client it has decided is automated. When one YouTube extractor gets
 * this, every other YouTube extractor called from the same egress IP in
 * the same window will get it too: the check is on IP, not on which
 * player_client we asked for. Falling through android_vr, web_safari,
 * and tv_embedded after ytdefault already saw this is 12 s of pure loss.
 * Recognise the signature and jump straight to non-YouTube sources.
 */
function isBotCheckError(err: Error): boolean {
  const m = err.message.toLowerCase();
  return m.includes("confirm you") || m.includes("not a bot") || m.includes("sign in to confirm");
}

/**
 * Byte at which we hand off from Innertube to yt-dlp. YouTube's IOS
 * URLs (currently the only Innertube-sourced URLs we ship) return 403
 * for byte offsets ≥ 1,048,576 — measured across 10 tracks in the
 * Pass 5A feasibility bench. So we serve the first 1 MB via Innertube
 * (TTFA ≈ 1.4 s, four 256 KB chunks) and rely on yt-dlp for the tail.
 * Env override kept minimal so we can retune without a code change if
 * YouTube shifts the limit.
 */
// Hand off from Innertube to yt-dlp after the FIRST 256 KB chunk. Measured
// on the production VPS (2026-09-24): the IOS Innertube URL serves the first
// 256 KB chunk (bytes 0-262143) fine, but the SECOND chunk request
// (bytes=262144-) returns 403 — the per-URL byte window is one 256 KB chunk,
// not the ~512 KB the earlier comment assumed. Setting the handoff at 262144
// means Phase 2's chunk loop never fires a second Innertube request, so we
// skip straight to the yt-dlp handoff. The tail splices cleanly: Innertube
// (IOS) and yt-dlp both resolve the same m4a itag (139 for low, 140 for high)
// with identical content_length, so the byte streams are continuous —
// verified by ffmpeg-decoding a real splice end-to-end with zero errors.
// Still env-overridable for hosts where the window differs.
const INNERTUBE_HANDOFF_BYTE = Number(process.env.TANDEM_INNERTUBE_HANDOFF_BYTE ?? 262_144);
/** Range size per Innertube chunk. 256 KB is inside the empirical
 *  ceiling — 512 KB tips into the same 403 wall as full-file GETs. */
const INNERTUBE_CHUNK_BYTES = 262_144;
/** Deadline on ONE chunk request through the xray proxy. Real chunks
 *  measured 130-2000 ms; the outlier defines the ceiling with headroom. */
const INNERTUBE_CHUNK_TIMEOUT_MS = 8_000;
/** How long the handoff phase waits for the background yt-dlp resolve
 *  after the Innertube chunks are drained. yt-dlp typically returns
 *  well before we finish sending 1 MB, so this is a safety valve. */
const HANDOFF_WAIT_TIMEOUT_MS = 20_000;
/** Hard deadline for the whole handoff phase. While the background yt-dlp
 *  resolve keeps failing, the driver STALLS (keeps the client connection
 *  open so the browser buffers) and re-tries rather than ending the stream
 *  early — a short buffering pause is far better UX than a truncated song
 *  that fires `ended` and skips the track mid-play. Only after this deadline
 *  do we give up and end gracefully. Env-overridable. */
const HANDOFF_HARD_DEADLINE_MS = Number(process.env.TANDEM_HANDOFF_HARD_DEADLINE_MS ?? 90_000);
/** Pause between yt-dlp re-tries during a stalled handoff. */
const HANDOFF_RETRY_PAUSE_MS = 2_000;

/* ─── Candidate-matching (Pass 8) ─────────────────────────────────── */

/**
 * Match cache — Redis-only, long TTL. Keyed on the CANONICAL trackId,
 * so a repeat play of `itunes:1234567` uses the same YouTube upload we
 * chose the first time even if the signed CDN URL expired. Stores the
 * winning videoId + provider + resolved metadata; the signed URL still
 * lives in the shorter-TTL URL cache above.
 */
const REDIS_MATCH_PREFIX = "ravible:match:";
const MATCH_TTL_MS = 7 * 24 * 60 * 60 * 1000;
type MatchEntry = {
  videoId: string;
  source: string;
  title: string;
  channel: string;
  durationSec: number | null;
  matchScore: number;
  resolvedAt: number;
  introOffsetMs?: number | null;
};

async function getCachedMatch(trackId: string): Promise<MatchEntry | null> {
  if (!trackId) return null;
  // L1: Redis. Sub-millisecond when warm — same shape as before.
  if (redis) {
    try {
      const raw = await redis.get(REDIS_MATCH_PREFIX + trackId);
      if (raw) {
        const e = JSON.parse(raw) as MatchEntry;
        if (Date.now() - e.resolvedAt <= MATCH_TTL_MS) return e;
      }
    } catch {
      /* fall through to L2 */
    }
  }
  // L2: Postgres. Survives Redis restarts and deploys, so a freshly-booted
  // container serves warm matches from day zero. On hit we promote back into
  // Redis so the next play on the same instance is L1-fast again.
  const persisted = await getPersistedMatch(trackId);
  if (!persisted) return null;
  const entry: MatchEntry = {
    videoId: persisted.videoId,
    source: persisted.source,
    title: persisted.title,
    channel: persisted.channel,
    durationSec: persisted.durationSec,
    matchScore: persisted.matchScore,
    resolvedAt: persisted.resolvedAt,
    introOffsetMs: persisted.introOffsetMs,
  };
  if (redis) {
    // Fire-and-forget: the caller doesn't wait on the promote, and a Redis
    // outage here is exactly the case Postgres was added to survive.
    redis.set(REDIS_MATCH_PREFIX + trackId, JSON.stringify(entry), "PX", MATCH_TTL_MS).catch(() => 0);
  }
  return entry;
}

async function setCachedMatch(trackId: string, entry: MatchEntry): Promise<void> {
  if (!trackId) return;
  if (redis) {
    try {
      await redis.set(REDIS_MATCH_PREFIX + trackId, JSON.stringify(entry), "PX", MATCH_TTL_MS);
    } catch {
      /* best effort */
    }
  }
  // Write-through to Postgres so the L2 outlives Redis. Awaited so the caller
  // knows the persistence happened before it moves on — the extra ~1-3 ms is
  // negligible next to the yt-dlp extract that just produced the entry.
  await setPersistedMatch({
    trackId,
    videoId: entry.videoId,
    source: entry.source,
    title: entry.title,
    channel: entry.channel,
    durationSec: entry.durationSec,
    matchScore: entry.matchScore,
    resolvedAt: entry.resolvedAt,
    introOffsetMs: entry.introOffsetMs ?? null,
  });
}

/**
 * `- Topic` and `VEVO` channels are auto-populated by labels from the
 * mastered audio — the file starts on the first sample of the song, no
 * black-frame intro pad. Skipping silence detection on those saves ffmpeg
 * CPU and the outbound bandwidth of a probe fetch. Everything else (fan
 * uploads, music videos, live cuts) gets probed.
 */
function isTrustedAlignedChannel(channel: string): boolean {
  const c = (channel ?? "").toLowerCase().trim();
  if (!c) return false;
  return c.endsWith("- topic") || c.endsWith("vevo") || /vevo/.test(c);
}

// Dedup so a burst of plays on the same fresh track doesn't spawn ten
// ffmpeg probes. First caller wins, everyone else joins its promise.
const introDetectInflight = new Map<string, Promise<void>>();

async function backgroundDetectIntroOffset(trackId: string, url: string): Promise<void> {
  if (introDetectInflight.has(trackId)) return introDetectInflight.get(trackId)!;
  const p = (async () => {
    try {
      const probe = await detectIntroSilence(url);
      await setIntroOffset(trackId, probe.introOffsetMs);
      // Also write through the L1 so the very next play on this instance
      // reads the new offset without another Postgres hop.
      if (redis) {
        try {
          const raw = await redis.get(REDIS_MATCH_PREFIX + trackId);
          if (raw) {
            const entry = JSON.parse(raw) as MatchEntry;
            entry.introOffsetMs = probe.introOffsetMs;
            await redis.set(REDIS_MATCH_PREFIX + trackId, JSON.stringify(entry), "PX", MATCH_TTL_MS);
          }
        } catch { /* best-effort */ }
      }
      console.log(
        `[intro-detect] ${trackId} offset=${probe.introOffsetMs}ms probed=${probe.probedBytes}B took=${probe.durationMs.toFixed(0)}ms`,
      );
    } catch (e) {
      console.warn(`[intro-detect] ${trackId} failed: ${(e as Error).message}`);
    }
  })().finally(() => introDetectInflight.delete(trackId));
  introDetectInflight.set(trackId, p);
  return p;
}

async function invalidateCachedMatch(trackId: string): Promise<void> {
  if (!trackId) return;
  if (redis) redis.del(REDIS_MATCH_PREFIX + trackId).catch(() => 0);
  await dropPersistedMatch(trackId);
}

/**
 * Rejected-match set (Pass 9). A listener's Report Track dialog can
 * flag the current pick as `wrong_track` / `wrong_version`; the report
 * handler adds that videoId to `ravible:rejected:<trackId>` and deletes
 * the match cache entry. The candidate-matching layer reads this set
 * BEFORE scoring so the next resolve on the same canonical track never
 * re-selects the offending upload. Empty set on Redis error — a report
 * outage must not cause a matching regression, only a missed
 * correction.
 */
const REDIS_REJECTED_PREFIX = "ravible:rejected:";
async function getRejectedVideoIds(trackId: string | undefined): Promise<Set<string>> {
  if (!redis || !trackId) return new Set();
  try {
    const members = await redis.smembers(REDIS_REJECTED_PREFIX + trackId);
    return new Set(members);
  } catch {
    return new Set();
  }
}

/**
 * Candidate-matching resolve.
 *
 * When the client provided enough canonical metadata (title, artist,
 * ideally durationSec), we don't do `ytsearch1:` blind — the old failure
 * mode where iTunes said 1:45 and YouTube served 2:01 was exactly the
 * "first result was the wrong upload" problem. Instead:
 *
 *   1. Check `ravible:match:<trackId>` — if we've resolved this canonical
 *      track before, jump straight to the previously-chosen video.
 *   2. Else run `ytsearch10:` once, score every candidate, drop rejects.
 *   3. Try each surviving candidate through the yt-dlp ladder using
 *      a DIRECT video URL — no per-attempt search. On success, cache
 *      the pick so the next play skips step 2.
 *   4. On total candidate failure, fall through to the classic
 *      `resolve()` — that still tries Audius / SoundCloud and, if all
 *      of those miss, gives up and lets the client show its 30-sec
 *      iTunes preview.
 *
 * Returns the same `Resolved` shape as the classic path so nothing
 * downstream needs to change.
 */
async function resolveWithCandidates(
  query: string,
  quality: Quality,
  canonical: Canonical,
  trace?: Trace,
): Promise<Resolved> {
  const attemptStrategies = [YT_STRATS.ytdefault, YT_STRATS.android_vr, YT_STRATS.web_safari];

  // Pull the rejected set once — used for BOTH the cache-hit path (in
  // case the cached pick was reported since it was written) AND the
  // candidate-search path below. Empty set on Redis error, which is
  // the correct fallback: better to occasionally re-serve a reported
  // pick than to miss the fast path because the report Redis blipped.
  const rejected = await getRejectedVideoIds(canonical.trackId);
  if (rejected.size > 0) trace?.add("rejectedSize", rejected.size);

  // ── Fast path: cached match → straight to yt-dlp with the same video.
  //     Skipped when the cached videoId has been rejected via /report.
  const cached = canonical.trackId ? await getCachedMatch(canonical.trackId) : null;
  if (cached && rejected.has(cached.videoId)) {
    // Someone reported this pick after it was cached; drop it (both tiers)
    // so we fall through to a fresh candidate search below.
    if (canonical.trackId) {
      invalidateCachedMatch(canonical.trackId).catch(() => 0);
    }
    trace?.add("matchCache", "rejected");
  } else if (cached) {
    trace?.add("matchCache", "hit");
    trace?.add("matchVideoId", cached.videoId);
    const directUrl = `https://www.youtube.com/watch?v=${cached.videoId}`;
    let lastErr: Error | null = null;

    // Innertube-player fast path is gated behind an env flag. Reason: on
    // the Iranian VPS the direct IOS/MEDIA_CONNECT/TVHTML5 endpoints all
    // return either 403 or short-cap URLs (IOS is capped at 512 KB per
    // URL). yt-dlp works because it carries cookies + PO tokens via bgutil,
    // which we don't replicate from Node. Set TANDEM_INNERTUBE_PLAYER=true
    // in an environment where direct player calls work (dev machine, non-
    // blocked egress) to re-enable the fast path.
    if (process.env.TANDEM_INNERTUBE_PLAYER === "true") {
      try {
        const t0 = performance.now();
        const fast = await resolveInnertubePlayer(cached.videoId, quality);
        trace?.addStrategy({
          name: "innertube-player[match]",
          attemptMs: performance.now() - t0,
          spawnMs: null, ytdlpMs: null,
          searchMs: null, extractMs: null,
          probeMs: null, probeSkipped: true,
          result: "ok",
        });
        return { ...fast, videoId: cached.videoId };
      } catch (e) {
        trace?.add("innertubePlayerFail", (e as Error).message.slice(0, 60));
      }
    }

    for (const strat of attemptStrategies) {
      const rec: MutableStrategyRecord = { name: strat.name, spawnMs: null, ytdlpMs: null, searchMs: null, extractMs: null };
      const attemptStart = performance.now();
      try {
        const resolved = await resolveYtdlpAnyEgress(strat, query, quality, rec, directUrl);
        const probeRes = await probe(resolved.url);
        trace?.addStrategy({
          name: `${strat.name}[match]`,
          attemptMs: performance.now() - attemptStart,
          spawnMs: rec.spawnMs, ytdlpMs: rec.ytdlpMs,
          searchMs: null, extractMs: null,
          probeMs: probeRes.durationMs,
          probeSkipped: false,
          result: probeRes.ok ? "ok" : "probe_failed",
        });
        if (!probeRes.ok) throw new Error("probe_failed");
        return {
          ...resolved,
          videoId: cached.videoId,
        };
      } catch (e) {
        lastErr = e as Error;
      }
    }
    // Cached video no longer resolves. Drop both tiers so we re-search
    // next time, and fall through to a fresh candidate search below.
    if (canonical.trackId) invalidateCachedMatch(canonical.trackId).catch(() => 0);
    console.warn(`[match] cached video ${cached.videoId} for ${canonical.trackId} no longer resolvable: ${lastErr?.message ?? "?"}`);
  }

  // ── Slow path: search + score + try in order.
  trace?.add("matchCache", cached ? "stale" : "miss");
  const searchT0 = performance.now();
  let candidates;
  let searchSource: "ytmusic" | "yt-dlp" = "ytmusic";
  try {
    // Prefer YouTube Music's Songs shelf — 150-500 ms, curated to real
    // tracks. Empty shelf is a legitimate "no such song" answer, but the
    // catch below still falls back to yt-dlp on any exception (proxy hiccup,
    // 429, malformed response) so a bad day at music.youtube.com doesn't
    // regress cold-play latency past what it was before this file existed.
    candidates = await searchYouTubeMusic(query);
    if (candidates.length === 0) {
      // Songs shelf really was empty — the query is likely obscure enough
      // that yt-dlp's site-wide search is the only hope. This mirrors the
      // classic path's "search everything, filter later" semantics.
      trace?.add("ytmusicEmpty", true);
      searchSource = "yt-dlp";
      candidates = await searchYouTubeCandidates(query);
    }
  } catch (e) {
    console.warn(`[match] ytmusic search failed (${(e as Error).message}); falling back to yt-dlp ytsearch10`);
    trace?.add("ytmusicError", (e as Error).message.slice(0, 60));
    searchSource = "yt-dlp";
    try {
      candidates = await searchYouTubeCandidates(query);
    } catch (e2) {
      console.warn(`[match] both searches failed: ${(e2 as Error).message}; falling through to classic ladder`);
      throw new Error("candidate_search_failed");
    }
  }
  const searchMs = performance.now() - searchT0;
  trace?.add("candidateSearchMs", Math.round(searchMs));
  trace?.add("candidateSource", searchSource);
  trace?.add("candidateCount", candidates.length);

  // Drop rejected videoIds BEFORE scoring so a previously-reported
  // pick is never handed to the picker even if its score would have
  // won. Empty `rejected` set (Redis miss or first play) is a no-op.
  const filteredCandidates = rejected.size > 0
    ? candidates.filter((c) => !rejected.has(c.videoId))
    : candidates;
  if (rejected.size > 0) {
    trace?.add("candidateRejectedFiltered", candidates.length - filteredCandidates.length);
  }

  const survivors = pickCandidates(filteredCandidates, canonical);
  const bestScore = survivors[0]?.break.score ?? 0;
  trace?.add("candidateSurvivors", survivors.length);
  trace?.add("bestScore", bestScore.toFixed(2));

  if (survivors.length === 0) {
    // Every candidate rejected — usually a title/artist too unusual for
    // iTunes' rendering to match YouTube's, or a duration hole in the
    // canonical record. Let the classic ladder try. It still may find
    // a Audius / SoundCloud hit.
    console.warn(`[match] no surviving candidate for "${query}" (searched ${candidates.length}); falling through`);
    throw new Error("no_matched_candidate");
  }

  let lastErr: Error | null = null;
  const maxTry = Math.min(survivors.length, 3);
  for (let i = 0; i < maxTry; i++) {
    const { cand, break: score } = survivors[i];
    const directUrl = cand.url;
    console.log(
      `[MATCH] q="${query.slice(0, 60)}" pick=${i + 1}/${maxTry} vid=${cand.videoId} score=${score.score.toFixed(2)}` +
        ` (title=${score.titleScore.toFixed(2)} artist=${score.artistScore.toFixed(2)} dur=${score.durationScore.toFixed(2)} qual=${score.quality.toFixed(2)} pen=${score.penalty.toFixed(2)})` +
        ` cand_title="${cand.title.slice(0, 60)}" cand_channel="${cand.channel.slice(0, 40)}" cand_dur=${cand.durationSec ?? "?"}s canon_dur=${canonical.durationSec ?? "?"}s`,
    );

    if (process.env.TANDEM_INNERTUBE_PLAYER === "true") {
      try {
        const t0 = performance.now();
        const fast = await resolveInnertubePlayer(cand.videoId, quality);
        trace?.addStrategy({
          name: `innertube-player[cand${i + 1}]`,
          attemptMs: performance.now() - t0,
          spawnMs: null, ytdlpMs: null,
          searchMs: null, extractMs: null,
          probeMs: null, probeSkipped: true,
          result: "ok",
        });
        if (canonical.trackId) {
          await setCachedMatch(canonical.trackId, {
            videoId: cand.videoId,
            source: fast.sourceName,
            title: cand.title,
            channel: cand.channel,
            durationSec: cand.durationSec,
            matchScore: score.score,
            resolvedAt: Date.now(),
          });
        }
        return { ...fast, videoId: cand.videoId };
      } catch (e) {
        trace?.add(`innertubePlayerFail${i + 1}`, (e as Error).message.slice(0, 40));
      }
    }

    for (const strat of attemptStrategies) {
      const rec: MutableStrategyRecord = { name: strat.name, spawnMs: null, ytdlpMs: null, searchMs: null, extractMs: null };
      const attemptStart = performance.now();
      try {
        const resolved = await resolveYtdlpAnyEgress(strat, query, quality, rec, directUrl);
        const probeRes = await probe(resolved.url);
        trace?.addStrategy({
          name: `${strat.name}[cand${i + 1}]`,
          attemptMs: performance.now() - attemptStart,
          spawnMs: rec.spawnMs, ytdlpMs: rec.ytdlpMs,
          searchMs: null, extractMs: null,
          probeMs: probeRes.durationMs,
          probeSkipped: false,
          result: probeRes.ok ? "ok" : "probe_failed",
        });
        if (!probeRes.ok) {
          lastErr = new Error("probe_failed");
          continue;
        }
        // Persist the winning pick so the next play skips search.
        if (canonical.trackId) {
          await setCachedMatch(canonical.trackId, {
            videoId: cand.videoId,
            source: strat.name,
            title: cand.title,
            channel: cand.channel,
            durationSec: cand.durationSec,
            matchScore: score.score,
            resolvedAt: Date.now(),
          });
        }
        return { ...resolved, videoId: cand.videoId };
      } catch (e) {
        lastErr = e as Error;
      }
    }
  }
  throw lastErr ?? new Error("all_candidates_failed");
}

async function resolve(
  query: string,
  quality: Quality,
  trace?: Trace,
  opts?: { skipInnertube?: boolean },
): Promise<Resolved> {
  // Every attempt is tagged with whether it targets YouTube; a bot-check
  // hit on any of them tells us the remaining YouTube attempts are wasted
  // effort and we should skip to `resolveAudius` / SoundCloud.
  // Each attempt now also names its provider, so the failure classifier
  // in the loop below can tell "yt-dlp Python cold start" from "Audius
  // HTTP call" without keyword-guessing.
  type AttemptDescriptor = {
    yt: boolean;
    name: string;
    kind: "innertube" | "yt-dlp" | "audius";
    run: (rec: MutableStrategyRecord) => Promise<Resolved>;
  };
  const attempts: AttemptDescriptor[] = [];
  // Innertube in-process client is the fast path. TANDEM_INNERTUBE_ENABLED=false
  // on the server removes it from the ladder for immediate rollback to the
  // pre-Pass-4 yt-dlp-only shape. `opts.skipInnertube` lets the background
  // yt-dlp resolver (used by the hybrid tail) reuse this ladder without
  // recursively hitting Innertube on its own retry loop.
  if (innertubeEnabled() && !opts?.skipInnertube) {
    attempts.push({
      yt: true,
      name: "innertube",
      kind: "innertube",
      run: (rec) => resolveInnertube(query, quality, rec),
    });
  }
  attempts.push(
    { yt: true, name: YT_STRATS.ytdefault.name, kind: "yt-dlp",
      run: (rec) => resolveYtdlpAnyEgress(YT_STRATS.ytdefault, query, quality, rec) },
    { yt: true, name: YT_STRATS.android_vr.name, kind: "yt-dlp",
      run: (rec) => resolveYtdlpAnyEgress(YT_STRATS.android_vr, query, quality, rec) },
    { yt: true, name: YT_STRATS.web_safari.name, kind: "yt-dlp",
      run: (rec) => resolveYtdlpAnyEgress(YT_STRATS.web_safari, query, quality, rec) },
    { yt: true, name: YT_STRATS.tv_embedded.name, kind: "yt-dlp",
      run: (rec) => resolveYtdlpAnyEgress(YT_STRATS.tv_embedded, query, quality, rec) },
    { yt: false, name: "audius", kind: "audius",
      run: () => resolveAudius(query) },
    { yt: false, name: YT_STRATS.soundcloud.name, kind: "yt-dlp",
      run: (rec) => resolveYtdlpAnyEgress(YT_STRATS.soundcloud, query, quality, rec) },
  );

  let lastErr: Error | null = null;
  let ytBanned = false;
  for (const attempt of attempts) {
    if (attempt.yt && ytBanned) continue;
    const attemptStart = performance.now();
    const rec: MutableStrategyRecord = {
      name: attempt.name,
      spawnMs: null,
      ytdlpMs: null,
      searchMs: null,
      extractMs: null,
    };
    let candidate: Resolved | null = null;
    let probeMs: number | null = null;
    let probeSkipped = true;
    let result: StrategyRecord["result"] = "unknown";
    let errorMsg: string | undefined;
    try {
      candidate = await attempt.run(rec);
    } catch (e) {
      lastErr = e as Error;
      errorMsg = lastErr.message;
      if (attempt.yt && isBotCheckError(lastErr)) {
        result = "bot_check";
        ytBanned = true;
        console.warn(
          `[/api/tracks/stream] "${query}" — YouTube bot check on this egress; skipping other YT strategies`,
        );
      } else if (attempt.kind === "yt-dlp") {
        result = "yt_error";
        console.warn(`[/api/tracks/stream] "${query}" — resolve strategy failed: ${lastErr.message}`);
      } else if (attempt.kind === "innertube") {
        // Anything Innertube throws that isn't a bot-check falls here.
        // Common shapes: "no video match", "no audio URL in response",
        // "Cannot cast SearchMobileHeader…" (parser regression). All
        // safely handled by falling through to yt-dlp.
        result = "network";
        console.warn(`[/api/tracks/stream] "${query}" — innertube failed: ${lastErr.message}`);
      } else {
        result = "network";
        console.warn(`[/api/tracks/stream] "${query}" — resolve strategy failed: ${lastErr.message}`);
      }
    }
    if (candidate) {
      if (attempt.kind === "innertube") {
        // Skip probe for Innertube URLs. Two reasons: (1) the URL was just
        // handed to us by YouTube's own API — the reason probe exists
        // (yt-dlp's tv_embedded returning URLs this host can't reach) does
        // not apply. (2) YouTube's IOS URLs are byte-window-limited to
        // ~1 MB, and every fetch counts against that budget; a probe of the
        // whole URL was one of two things breaking Pass 4's Innertube path.
        probeSkipped = true;
        result = "ok";
      } else {
        probeSkipped = false;
        const probeRes = await probe(candidate.url);
        probeMs = probeRes.durationMs;
        if (!probeRes.ok) {
          lastErr = new Error(`${candidate.sourceName}: resolved but unreachable`);
          result = "probe_failed";
          errorMsg = lastErr.message;
          console.warn(`[/api/tracks/stream] "${query}" — ${lastErr.message}, trying next source`);
          candidate = null;
        } else {
          result = "ok";
        }
      }
    }
    trace?.addStrategy({
      name: rec.name,
      attemptMs: performance.now() - attemptStart,
      spawnMs: rec.spawnMs,
      ytdlpMs: rec.ytdlpMs,
      searchMs: rec.searchMs,
      extractMs: rec.extractMs,
      probeMs,
      probeSkipped,
      result,
      errorMsg,
    });
    if (candidate) return candidate;
  }
  throw lastErr ?? new Error("all strategies failed");
}

/**
 * The parts of a `StrategyRecord` that get filled in DURING an attempt,
 * not at its end. Callees mutate their own timings into this bag; the
 * caller reads them when composing the final record for the trace.
 */
type MutableStrategyRecord = {
  name: string;
  spawnMs: number | null;
  ytdlpMs: number | null;
  searchMs: number | null;
  extractMs: number | null;
};

/* ─── yt-dlp strategies ────────────────────────────────────────────── */

type YtStrategy = {
  name: string;
  searchPrefix: string;
  extractorArgs: string;
  format: (q: Quality) => string;
  mime: string;
};

const YT_STRATS: Record<"ytdefault" | "android_vr" | "web_safari" | "tv_embedded" | "soundcloud", YtStrategy> = {
  // No `player_client` override at all — yt-dlp picks its own current default
  // set and keeps that choice up to date with every release. The pinned
  // clients below were all rejected outright ("Sign in to confirm you're not
  // a bot" / "This video is unavailable") in production testing while the
  // default set still resolved, so this goes FIRST and the pinned ones stay
  // only as fallbacks for the cases where a specific client still helps.
  ytdefault: {
    name: "yt:default",
    searchPrefix: "ytsearch1",
    extractorArgs: "",
    format: formatSelectorFor,
    mime: "audio/mp4",
  },
  android_vr: {
    name: "yt:android_vr",
    searchPrefix: "ytsearch1",
    extractorArgs: "youtube:player_client=android_vr",
    format: formatSelectorFor,
    mime: "audio/mp4",
  },
  web_safari: {
    name: "yt:web_safari",
    searchPrefix: "ytsearch1",
    extractorArgs: "youtube:player_client=web_safari",
    format: () => "bestaudio/best",
    mime: "audio/mp4",
  },
  tv_embedded: {
    name: "yt:tv_embedded",
    searchPrefix: "ytsearch1",
    extractorArgs: "youtube:player_client=tv_embedded",
    format: () => "bestaudio/best",
    mime: "audio/mp4",
  },
  soundcloud: {
    name: "soundcloud",
    searchPrefix: "scsearch1",
    extractorArgs: "",
    format: () => "bestaudio/best",
    mime: "audio/mpeg",
  },
};

function buildYtdlpArgs(
  query: string,
  quality: Quality,
  strat: YtStrategy,
  egress: Egress,
  directUrl?: string,
): string[] {
  const args = [
    "-f",
    strat.format(quality),
    "--no-warnings",
    "--no-playlist",
    "--match-filter",
    "!is_live",
    "--retries",
    "2",
    "--socket-timeout",
    "15",
    "--skip-download",
    // Also print duration so we can populate `resolvedDurationSec` — the
    // candidate-matching path lets the client render the real audio
    // length rather than iTunes' catalog value, so the progress bar
    // never overshoots the "1:45 / 2:01" pattern that motivated Pass 8.
    "--print",
    '{"url":%(url)j,"ext":%(ext)j,"filesize":%(filesize)j,"filesize_approx":%(filesize_approx)j,"duration":%(duration)j,"title":%(title)j}',
  ];
  if (STREAM_PROXY_URL && egress === "proxy") args.push("--proxy", STREAM_PROXY_URL);
  if (strat.extractorArgs) args.push("--extractor-args", strat.extractorArgs);
  // Even a direct-video-URL invocation on YouTube benefits from the PO
  // token when the extractor asks for it, so gate on YouTube-ness not on
  // search prefix.
  const targetIsYouTube =
    !!directUrl ? /youtube\.com|youtu\.be/.test(directUrl) : strat.searchPrefix.startsWith("ytsearch");
  if (YTDLP_POT_BASE_URL && targetIsYouTube) {
    args.push("--extractor-args", `youtubepot-bgutilhttp:base_url=${YTDLP_POT_BASE_URL}`);
  }
  // A cookie FILE wins over browser extraction: it's what works on a server,
  // and passing both makes yt-dlp error out. The existsSync guard matters —
  // `--cookies` pointing at a missing path is a hard yt-dlp error, so a
  // configured-but-not-yet-uploaded jar would break every resolve instead of
  // silently degrading to the no-cookie path.
  if (COOKIES_FILE && existsSync(COOKIES_FILE)) args.push("--cookies", COOKIES_FILE);
  else if (COOKIES_FROM) args.push("--cookies-from-browser", COOKIES_FROM);
  // If the candidate-matching layer already picked a specific video, tell
  // yt-dlp to go straight there instead of running its own search step.
  // Saves ~1 s per attempt AND — crucially — guarantees the resolved
  // audio belongs to the track the listener asked for, not whatever
  // happened to rank first for a fuzzy `ytsearch1:` query.
  if (directUrl) args.push(directUrl);
  else args.push(`${strat.searchPrefix}:${query}`);
  return args;
}

/**
 * Run one strategy on whichever egress currently works, preferring the one
 * that worked last. With no proxy configured there is only ever one route.
 */
async function resolveYtdlpAnyEgress(
  strat: YtStrategy,
  query: string,
  quality: Quality,
  rec?: MutableStrategyRecord,
  directUrl?: string,
): Promise<Resolved> {
  const order: Egress[] = !STREAM_PROXY_URL
    ? ["direct"]
    : preferredEgress === "direct"
      ? ["direct", "proxy"]
      : ["proxy", "direct"];

  let lastErr: Error | null = null;
  for (const egress of order) {
    try {
      const resolved = await resolveYtdlp(strat, query, quality, egress, rec, directUrl);
      if (preferredEgress !== egress) {
        console.warn(`[/api/tracks/stream] yt-dlp egress switched to "${egress}"`);
        preferredEgress = egress;
      }
      return resolved;
    } catch (e) {
      lastErr = e as Error;
    }
  }
  throw lastErr ?? new Error("no egress available");
}

function resolveYtdlp(
  strat: YtStrategy,
  query: string,
  quality: Quality,
  egress: Egress,
  rec?: MutableStrategyRecord,
  directUrl?: string,
): Promise<Resolved> {
  return new Promise((resolveOuter, rejectOuter) => {
    const spawnT0 = performance.now();
    const proc = spawn(YT_DLP_BIN, buildYtdlpArgs(query, quality, strat, egress, directUrl), {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    let firstOutputSeen = false;

    // Every exit path goes through these, so the deadline is always cleared
    // and the promise can only settle once — a killed process still emits
    // 'close' afterwards, which would otherwise settle it a second time.
    let settled = false;
    const resolve = (v: Resolved) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      resolveOuter(v);
    };
    const reject = (e: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      rejectOuter(e);
    };

    const deadline = setTimeout(() => {
      // SIGKILL, not SIGTERM: the reason we are here is that the process is
      // not responding, and a wedged yt-dlp ignores a polite signal.
      try {
        proc.kill("SIGKILL");
      } catch {
        /* already gone */
      }
      reject(new Error(`yt-dlp timed out after ${RESOLVE_TIMEOUT_MS}ms (${strat.name}, ${egress})`));
    }, RESOLVE_TIMEOUT_MS);

    const markFirstOutput = () => {
      if (firstOutputSeen) return;
      firstOutputSeen = true;
      // Time from `spawn()` to first byte on either pipe. This lower-bounds
      // "Python + yt-dlp import + config + first network attempt is up"
      // — a proxy for cold-start work. It doesn't tell us what fraction is
      // Python vs network, but it separates that segment from the "yt-dlp
      // has started talking" segment below.
      if (rec) rec.spawnMs = performance.now() - spawnT0;
    };

    let stdout = "";
    let stderr = "";
    proc.stdout.on("data", (b: Buffer) => {
      markFirstOutput();
      stdout += b.toString();
    });
    proc.stderr.on("data", (b: Buffer) => {
      markFirstOutput();
      stderr += b.toString();
    });
    proc.on("error", (e) => reject(new Error(`spawn: ${e.message}`)));
    proc.on("close", (code) => {
      if (rec) rec.ytdlpMs = performance.now() - spawnT0;
      if (code !== 0) {
        return reject(new Error(`yt-dlp exit ${code}: ${stderr.slice(-200) || "(no stderr)"}`));
      }
      // The `-o -` used before produced bytes; now `--print` produces JSON.
      // We use the last JSON line since some extractors log info first.
      const line = stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean).at(-1);
      if (!line) return reject(new Error("no --print output"));
      let meta: {
        url?: string;
        ext?: string;
        filesize?: number;
        filesize_approx?: number;
        duration?: number | string;
        title?: string;
      };
      try {
        meta = JSON.parse(line);
      } catch {
        return reject(new Error(`bad --print json: ${line.slice(0, 120)}`));
      }
      if (!meta.url) return reject(new Error("no url in --print output"));
      const filesize = Number(meta.filesize ?? meta.filesize_approx ?? 0) || 0;
      const mime = meta.ext === "webm" ? "audio/webm"
        : meta.ext === "mp3" ? "audio/mpeg"
        : meta.ext === "opus" ? "audio/ogg"
        : strat.mime;
      const resolvedDurationSec =
        typeof meta.duration === "number"
          ? meta.duration
          : typeof meta.duration === "string" && meta.duration !== "NA" && !Number.isNaN(Number(meta.duration))
            ? Number(meta.duration)
            : undefined;
      resolve({
        url: meta.url,
        mime,
        filesize,
        sourceName: strat.name,
        resolvedAt: Date.now(),
        resolvedDurationSec,
        resolvedTitle: typeof meta.title === "string" ? meta.title : undefined,
      });
    });
  });
}

/* ─── Audius ───────────────────────────────────────────────────────── */

type AudiusTrack = {
  id: string;
  title: string;
  duration: number;
  user?: { name?: string };
};

/* ─── youtubei.js (InnerTube API, in-process) ──────────────────────── */

/**
 * Innertube resolver — the "no Python subprocess" fast path.
 *
 * Two singletons because YouTube's clients no longer sing from one hymn
 * sheet:
 *
 *   * WEB   — the only client whose current `search()` response parses
 *             cleanly (ANDROID/IOS/TV_EMBEDDED all fail with
 *             "Cannot cast SearchMobileHeader to one of SearchHeader" as of
 *             youtubei.js 18.0.0 / YouTube backend 2026-09).
 *   * IOS   — the only client whose `getBasicInfo` response includes
 *             pre-signed audio URLs directly. WEB and ANDROID return the
 *             format list without `url` or `signature_cipher` unless a
 *             valid PO token is presented; IOS still hands them over.
 *
 * The 4-6 second one-time bootstrap is amortised over the process
 * lifetime — cold latency for a resolve is `search + getBasicInfo` ≈
 * 700 ms typical, which is roughly an order of magnitude below yt-dlp's
 * 5-7 s cold on the same egress.
 *
 * Both singletons share the same proxied `fetch` — otherwise their calls
 * would leave this host directly and 403 in seconds, the same reason the
 * yt-dlp `--proxy` argument exists.
 */
type IT = import("youtubei.js").Innertube;
let innertubeWebPromise: Promise<IT> | null = null;
let innertubeIosPromise: Promise<IT> | null = null;

async function getInnertubeWeb(): Promise<IT> {
  if (!innertubeWebPromise) {
    innertubeWebPromise = import("youtubei.js")
      .then((m) =>
        m.Innertube.create({
          client_type: m.ClientType.WEB,
          generate_session_locally: true,
          fetch: async (input: RequestInfo | URL, init?: RequestInit) =>
            fetch(input as RequestInfo, { ...init, ...(await getDispatcher()) } as RequestInit),
        }),
      )
      .catch((e) => {
        innertubeWebPromise = null;
        throw e;
      });
  }
  return innertubeWebPromise;
}

async function getInnertubeIos(): Promise<IT> {
  if (!innertubeIosPromise) {
    innertubeIosPromise = import("youtubei.js")
      .then((m) =>
        m.Innertube.create({
          client_type: m.ClientType.IOS,
          generate_session_locally: true,
          fetch: async (input: RequestInfo | URL, init?: RequestInit) =>
            fetch(input as RequestInfo, { ...init, ...(await getDispatcher()) } as RequestInit),
        }),
      )
      .catch((e) => {
        innertubeIosPromise = null;
        throw e;
      });
  }
  return innertubeIosPromise;
}

/**
 * Rollback switch. Setting `TANDEM_INNERTUBE_ENABLED=false` on the server
 * (and restarting the web container) reverts the resolve ladder to its
 * pre-Pass-4 shape without needing a code change or redeploy. Default
 * `true` since benchmarks show Innertube is materially faster and just as
 * reliable at cold-resolve time.
 */
function innertubeEnabled(): boolean {
  const v = process.env.TANDEM_INNERTUBE_ENABLED;
  return v == null || v === "" || v.toLowerCase() === "true";
}

/**
 * Per-videoId cooldown for Innertube warmup.
 *
 * Pass 5B saw a repeatable failure: a burst of listeners on the same
 * track fetched fresh Innertube URLs one-at-a-time and each one got 403
 * on its first-chunk GET. YouTube's edge appears to throttle Innertube
 * resolves per (videoId, egress-IP) inside a short window rather than
 * per URL. First attempt succeeds; second within cooldown fails.
 *
 * The mitigation is simple: once we've observed either a successful
 * Innertube resolve or a 403 for a video, block further Innertube
 * attempts on that video for `INNERTUBE_VIDEO_COOLDOWN_MS`. The
 * subsequent callers fall through to yt-dlp, which handles the shared
 * load fine.
 *
 * The map is keyed by (query, quality) — same key `hashKey()` uses for
 * the URL cache — because that's the identifier we have at resolve time.
 * Mapping to videoId is impossible without doing the Innertube resolve
 * first, which is what we're trying to skip.
 */
const INNERTUBE_VIDEO_COOLDOWN_MS = Number(process.env.TANDEM_INNERTUBE_COOLDOWN_MS ?? 60_000);
const innertubeCooldown = new Map<string, number>();

function inCooldown(key: string): boolean {
  const until = innertubeCooldown.get(key);
  if (!until) return false;
  if (Date.now() >= until) {
    innertubeCooldown.delete(key);
    return false;
  }
  return true;
}

function markCooldown(key: string): void {
  innertubeCooldown.set(key, Date.now() + INNERTUBE_VIDEO_COOLDOWN_MS);
}

/**
 * Turn Innertube WEB search results into scorable candidates. youtubei.js
 * has renamed these fields between releases, so every read is defensive.
 * Only the top 8 are kept — the right upload is almost always there, and
 * further down is mostly unrelated material.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function innertubeCandidates(list: any[]): Candidate[] {
  const out: Candidate[] = [];
  const text = (v: unknown): string => {
    if (!v) return "";
    if (typeof v === "string") return v;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const o = v as any;
    if (typeof o.text === "string") return o.text;
    const str = typeof o.toString === "function" ? String(o.toString()) : "";
    return str.startsWith("[object") ? "" : str;
  };
  for (const v of list) {
    const id = typeof v?.id === "string" ? v.id : typeof v?.video_id === "string" ? v.video_id : "";
    if (!id || v?.is_live) continue;
    const secs = Number(v?.duration?.seconds ?? v?.length_seconds ?? NaN);
    out.push({
      videoId: id,
      title: text(v?.title),
      channel: text(v?.author?.name ?? v?.author ?? v?.channel?.name),
      durationSec: Number.isFinite(secs) && secs > 0 ? secs : null,
      url: `https://www.youtube.com/watch?v=${id}`,
    });
    if (out.length >= 8) break;
  }
  return out;
}

async function resolveInnertube(
  query: string,
  quality: Quality,
  rec?: MutableStrategyRecord,
  canonical?: Canonical,
): Promise<Resolved> {
  // Boot both clients in parallel — the WEB search and IOS info calls
  // block on the same bootstrap otherwise.
  const [web, ios] = await Promise.all([getInnertubeWeb(), getInnertubeIos()]);

  // Fast path: if this canonical track already has a known videoId (cached by
  // a previous play, any user), skip the WEB search entirely. The search is
  // the dominant, high-variance cost of an Innertube resolve (500 ms–5 s
  // through the tunnel), so skipping it turns a cold play into just
  // getBasicInfo + first chunk (~600 ms-1 s) and kills the slow tail.
  let videoId: string | undefined;
  let fromCache = false;
  let matchScore = 1;
  if (canonical?.trackId) {
    try {
      const cached = await getCachedMatch(canonical.trackId);
      // source "innertube" = an old blind first-result pick (before
      // rankInnertubeCandidates); re-search those once so they get scored.
      if (cached?.videoId && cached.source !== "innertube") {
        const rejected = await getRejectedVideoIds(canonical.trackId);
        if (!rejected.has(cached.videoId)) {
          videoId = cached.videoId;
          fromCache = true;
          if (rec) rec.searchMs = 0;
        }
      }
    } catch {
      /* fall through to a fresh search */
    }
  }

  if (!videoId) {
    const searchStart = performance.now();
    const search = await web.search(query, { type: "video" });
    if (rec) rec.searchMs = performance.now() - searchStart;

    // Different youtubei.js releases have shuffled these field names around
    // — read them all defensively so a future rename doesn't silently start
    // returning "no video match".
    const list =
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ((search as any).videos as any[] | undefined) ??
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ((search as any).results as any[] | undefined) ??
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      ((search as any).contents as any[] | undefined) ??
      [];
    const candidates = innertubeCandidates(list);
    if (candidates.length === 0) throw new Error("innertube: no video match");
    const rejected = canonical?.trackId
      ? await getRejectedVideoIds(canonical.trackId).catch(() => new Set<string>())
      : new Set<string>();
    const pool = candidates.filter((c) => !rejected.has(c.videoId));
    const best = rankInnertubeCandidates(pool, canonical);
    if (best) {
      videoId = best.cand.videoId;
      matchScore = Math.min(1, best.score);
      console.log(
        `[MATCH] innertube q="${query.slice(0, 60)}" pick=${best.rank}/${pool.length} vid=${videoId} score=${best.score.toFixed(2)} (${best.detail})` +
          ` cand_title="${best.cand.title.slice(0, 60)}" cand_channel="${best.cand.channel.slice(0, 40)}" cand_dur=${best.cand.durationSec ?? "?"}s canon_dur=${canonical?.durationSec ?? "?"}s`,
      );
    } else if (pool[0]) {
      // Every result failed the duration check — usually a canonical record
      // that is itself off (wrong iTunes match). Playing YouTube's top hit
      // beats playing nothing; it is not cached, so the next play re-checks.
      videoId = pool[0].videoId;
      matchScore = 0;
      console.warn(`[MATCH] innertube q="${query.slice(0, 60)}" no plausible result among ${pool.length}; using first (${videoId})`);
    } else {
      throw new Error("innertube: only rejected videos");
    }
  }

  const infoStart = performance.now();
  const info = await ios.getBasicInfo(videoId);
  if (rec) rec.extractMs = performance.now() - infoStart;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const adaptive = ((info as any).streaming_data?.adaptive_formats ?? []) as Array<{
    url?: string;
    mime_type?: string;
    content_length?: number | string;
    average_bitrate?: number;
    itag?: number;
  }>;
  const audioAll = adaptive.filter((f) => f.mime_type?.startsWith("audio/") && f.url);
  if (audioAll.length === 0) throw new Error("innertube: no audio URL in response");
  // Prefer m4a (mp4/aac). The hybrid tail is resolved by yt-dlp with
  // `bestaudio[ext=m4a]`, so picking m4a here makes both sides land on the
  // SAME itag (139 low / 140 high) with identical content_length — which is
  // exactly the byte-continuity the splice at the handoff needs. Fall back to
  // any audio codec only when the upload genuinely has no m4a.
  const m4a = audioAll.filter((f) => f.mime_type?.includes("mp4"));
  const audio = m4a.length > 0 ? m4a : audioAll;
  // Sort by bitrate descending, then respect the quality ceiling if we
  // have one — same policy as `formatSelectorFor` on the yt-dlp side.
  audio.sort((a, b) => (b.average_bitrate ?? 0) - (a.average_bitrate ?? 0));
  const ceiling = QUALITY_ABR[quality];
  let chosen = audio[0];
  if (ceiling) {
    const capped = audio.filter((f) => (f.average_bitrate ?? 0) <= ceiling * 1000);
    if (capped.length > 0) chosen = capped[0];
  }
  const mime = chosen.mime_type?.includes("webm") ? "audio/webm" : "audio/mp4";

  // Persist the videoId so the NEXT play of this track skips the search. Only
  // on a fresh search (a cache hit already has it) and only with a canonical
  // trackId to key on. Fire-and-forget — never blocks the resolve.
  if (!fromCache && canonical?.trackId && videoId && matchScore > 0) {
    setCachedMatch(canonical.trackId, {
      videoId,
      source: "innertube-scored",
      title: canonical.title,
      channel: "",
      durationSec: canonical.durationSec ?? null,
      matchScore,
      resolvedAt: Date.now(),
    }).catch(() => 0);
  }

  return {
    url: chosen.url!,
    mime,
    filesize: Number(chosen.content_length ?? 0) || 0,
    sourceName: "innertube",
    resolvedAt: Date.now(),
    requiresRange: true,
    videoId,
  };
}

/**
 * Does this Audius hit actually correspond to what was asked for?
 *
 * Audius search is fuzzy and will match on the artist alone: the query
 * "Tehran Sogand" came back with Sogand's "Salam", which was then written to
 * the on-disk cache — right artist, wrong song, playing under Tehran's synced
 * lyrics. Nothing downstream re-checks the choice, and the cache has no TTL,
 * so a single bad pick is served indefinitely.
 *
 * The query is "<title> <artist>", so every word of the candidate's title
 * should appear in it. Bracketed decoration uploaders add — "(Official
 * Audio)", "[HD]" — is stripped first so it doesn't fail an otherwise good
 * match.
 */
function audiusMatchesQuery(query: string, track: AudiusTrack): boolean {
  const queryTokens = new Set(slugify(query).split("-").filter(Boolean));
  if (queryTokens.size === 0) return false;

  const core = (track.title ?? "").replace(/[([{][^)\]}]*[)\]}]/g, " ");
  const titleTokens = slugify(core).split("-").filter(Boolean);
  if (titleTokens.length === 0) return false;

  return titleTokens.every((t) => queryTokens.has(t));
}

async function resolveAudius(query: string): Promise<Resolved> {
  const searchUrl = `https://api.audius.co/v1/tracks/search?query=${encodeURIComponent(query)}&app_name=${AUDIUS_APP}&limit=5`;
  const res = await fetch(searchUrl, {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(8000),
    ...(await getDispatcher()),
  });
  if (!res.ok) throw new Error(`audius search ${res.status}`);
  const body = (await res.json()) as { data?: AudiusTrack[] };
  // limit=5 was already being requested and then thrown away. Scan them and
  // take the first whose title matches, rather than whatever ranked highest.
  const track = (body.data ?? []).find((t) => audiusMatchesQuery(query, t));
  if (!track) throw new Error("audius no title match");
  // Audius stream endpoint 302-redirects to the actual mp3 URL. We resolve
  // that redirect NOW so proxy() can hit the CDN URL directly with Range.
  const streamUrl = `https://api.audius.co/v1/tracks/${track.id}/stream?app_name=${AUDIUS_APP}`;
  // HEAD is not honoured by every Audius content node — some 404 it while
  // serving the same path fine on GET. Use a 1-byte ranged GET instead, which
  // follows the redirect to the CDN and reports the real status.
  const head = await fetch(streamUrl, {
    headers: { Range: "bytes=0-0" },
    redirect: "follow",
    signal: AbortSignal.timeout(10_000),
    ...(await getDispatcher()),
  });
  if (!head.ok && head.status !== 206) throw new Error(`audius stream ${head.status}`);
  await head.body?.cancel();
  const filesize = Number(head.headers.get("content-length") ?? 0) || 0;
  return {
    url: head.url,
    mime: "audio/mpeg",
    filesize,
    sourceName: `audius:${track.id}`,
    resolvedAt: Date.now(),
  };
}

