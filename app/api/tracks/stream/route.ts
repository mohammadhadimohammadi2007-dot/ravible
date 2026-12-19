import { NextRequest } from "next/server";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { redis } from "@/lib/redis";
import { rateLimit, rateLimits } from "@/lib/auth/rate-limit";
import { clientIp, err } from "@/lib/http";
import { currentUser } from "@/lib/auth/user";
import { slugify } from "@/lib/utils";
import type { Canonical } from "@/lib/candidate-matching";
import { pickCandidates, searchYouTubeCandidates } from "@/lib/candidate-matching";
import { searchYouTubeMusic } from "@/lib/yt-music-search";
import { getXrayDispatcher } from "@/lib/xray-dispatcher";
import {
  getPersistedMatch,
  setPersistedMatch,
  dropPersistedMatch,
} from "@/lib/track-match-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

// Resolve playback metadata and send the device to the selected provider.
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
const AUDIUS_APP = "Ravible";
const YTDLP_POT_BASE_URL = process.env.YTDLP_POT_BASE_URL ?? "";

const STREAM_PROXY_URL = process.env.TANDEM_STREAM_PROXY_URL ?? "";
type Egress = "proxy" | "direct";
let preferredEgress: Egress = "proxy";

const getDispatcher = getXrayDispatcher;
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

/* ─── Metadata resolution ──────────────────────────────────────────── */

type Resolved = {
  url: string;
  mime: string;
  filesize: number;
  sourceName: string;
  resolvedAt: number;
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
            return resolve(query, quality, trace);
          }
          throw e;
        })
      : resolve(query, quality, trace),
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
  const key = hashKey(JSON.stringify(["direct", q, canonical]), quality);
  const warm = req.nextUrl.searchParams.get("warm") === "1";
  const headers = { "Cache-Control": "private, no-store" };

  try {
    let { resolved } = await cachedResolved(key);
    if (!resolved) {
      if (!user) return err(401, "authentication_required");
      const result = await resolveDedup(key, q, quality, trace, canonical);
      resolved = result.resolved;
      if (!result.sharedInflight) await storeResolved(key, resolved);
    }

    const provider = resolved.sourceName.startsWith("audius:") ? "audius"
      : resolved.sourceName === YT_STRATS.soundcloud.name ? "soundcloud"
      : "youtube";
    const source = new URL(resolved.url);
    if (source.protocol !== "https:" || source.username || source.password) {
      return err(502, "direct_source_unavailable");
    }
    trace.add("provider", provider);
    trace.done(q, "outcome=direct_source");
    if (warm) return new Response(null, { status: 204, headers });

    if (req.nextUrl.searchParams.get("format") === "json") {
      return Response.json({
        provider,
        providerTrackId: resolved.videoId ??
          (provider === "audius" ? resolved.sourceName.slice("audius:".length) : null),
        url: source.href,
      }, { headers });
    }
    return new Response(null, {
      status: 307,
      headers: { ...headers, Location: source.href, "X-Ravible-Provider": provider },
    });
  } catch (error) {
    if (error instanceof Error && error.message === BUSY_ERROR) return err(503, "busy");
    return err(502, "direct_source_unavailable");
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
    kind: "yt-dlp" | "audius";
    run: (rec: MutableStrategyRecord) => Promise<Resolved>;
  };
  const attempts: AttemptDescriptor[] = [];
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
      } else {
        result = "network";
        console.warn(`[/api/tracks/stream] "${query}" — resolve strategy failed: ${lastErr.message}`);
      }
    }
    if (candidate) {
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
        id?: string;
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
        videoId: typeof meta.id === "string" ? meta.id : undefined,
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

