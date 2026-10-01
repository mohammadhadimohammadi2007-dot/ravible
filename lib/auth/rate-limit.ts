import { redis } from "@/lib/redis";

/**
 * Sliding-window rate limiter backed by Redis. Falls back to in-memory when
 * Redis isn't configured (dev convenience only — do NOT run production
 * without Redis if you scale beyond one instance).
 */

type Result = { ok: boolean; remaining: number; resetInMs: number };

const memoryStore = new Map<string, number[]>();

async function limitInMemory(key: string, max: number, windowMs: number): Promise<Result> {
  const now = Date.now();
  const arr = memoryStore.get(key) ?? [];
  const kept = arr.filter((t) => now - t < windowMs);
  if (kept.length >= max) {
    memoryStore.set(key, kept);
    const oldest = kept[0];
    return { ok: false, remaining: 0, resetInMs: windowMs - (now - oldest) };
  }
  kept.push(now);
  memoryStore.set(key, kept);
  return { ok: true, remaining: max - kept.length, resetInMs: windowMs };
}

export async function rateLimit(
  key: string,
  max: number,
  windowMs: number,
): Promise<Result> {
  if (!redis) return limitInMemory(key, max, windowMs);
  const now = Date.now();
  const winStart = now - windowMs;
  const bucket = `rl:${key}`;
  // A unique member per request; kept so the rejected ones can be taken back.
  const member = `${now}-${Math.random()}`;
  const pipeline = redis.multi();
  pipeline.zremrangebyscore(bucket, 0, winStart);
  pipeline.zadd(bucket, now, member);
  pipeline.zcard(bucket);
  pipeline.pexpire(bucket, windowMs);
  const results = (await pipeline.exec()) ?? [];
  const count = Number((results[2]?.[1] as number) ?? 0);
  const ok = count <= max;

  if (!ok) {
    // Take the rejected request back out of the window.
    //
    // The count has to include this request to decide the answer, but leaving
    // it there made the limiter self-perpetuating: a client hammering the
    // endpoint kept adding entries it was never served, so the window never
    // drained and the lockout outlasted `windowMs` for as long as the client
    // kept knocking. Now a refusal costs the caller nothing beyond the refusal
    // itself, and the window empties on schedule.
    try {
      await redis.zrem(bucket, member);
    } catch {
      /* the entry expires with the bucket regardless */
    }
  }

  return {
    ok,
    remaining: Math.max(0, max - count),
    resetInMs: windowMs,
  };
}

/** Pre-configured buckets for common endpoints. */
export const rateLimits = {
  login: { max: 6, windowMs: 60_000 * 15 }, // 6 per 15 min per key
  register: { max: 4, windowMs: 60_000 * 60 }, // 4 per hour
  emailResend: { max: 3, windowMs: 60_000 * 60 }, // 3 per hour
  passwordReset: { max: 5, windowMs: 60_000 * 60 },
  chat: { max: 40, windowMs: 60_000 }, // 40 messages per minute
  search: { max: 30, windowMs: 60_000 },
  // Artist profiles are read far more often than they are searched: a single
  // page view costs one, the now-playing panel costs one per artist, and any
  // list of artists costs one each. Sharing the 30/min search budget meant
  // ordinary browsing hit the limiter and the page reported it as "upstream
  // unreachable". Still bounded — the endpoint must not become an open
  // iTunes proxy — just bounded at a level a person can actually reach.
  artist: { max: 120, windowMs: 60_000 },
  // Cover-art fallback lookups. A grid of 30 missing-artwork rows fires 30
  // in one page load, so the ceiling has to be high enough that ordinary
  // browsing never trips it, but low enough that an abusive client can't
  // turn us into an open iTunes proxy. 200/min per IP handles two full
  // grid pages back-to-back without touching the limit.
  cover: { max: 200, windowMs: 60_000 },
  // Realtime room actions. Without these a signed-in client could hammer the
  // socket with joins or queue adds and drive DB write load on its own.
  roomJoin: { max: 30, windowMs: 60_000 },
  queueAdd: { max: 60, windowMs: 60_000 },
  /**
   * Host transport controls — seek, play/pause, skip, loop, queue approvals.
   * Cheap for the caller and expensive for us: each one writes the room row
   * and then broadcasts to every member, so one wedged client scrubbing a
   * slider fans out into N clients' worth of queries. Generous enough that a
   * human dragging a seek bar never notices.
   */
  playbackControl: { max: 120, windowMs: 60_000 },
  // Stream is very burst-heavy: every seek/scrub emits a fresh Range GET,
  // and multiple listeners share a single WAN IP behind CGNAT / school /
  // corporate NAT. 30/min was killing legitimate sessions. Set generously
  // — the actual expensive work (YouTube resolve) is deduped inside the
  // handler, so cache hits are basically free.
  stream: { max: 600, windowMs: 60_000 },
  // Anonymous callers can only ever be served from the existing disk cache
  // (see /api/tracks/stream), so their ceiling is much lower — enough for a
  // guest to listen along in a room, not enough to scrape the cache.
  streamAnon: { max: 120, windowMs: 60_000 },
  api: { max: 300, windowMs: 60_000 }, // general safety net
} as const;
