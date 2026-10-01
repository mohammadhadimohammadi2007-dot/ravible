import Redis from "ioredis";
import { env } from "@/lib/env";

const globalForRedis = globalThis as unknown as { redis?: Redis };

export const redis = env.REDIS_URL
  ? (globalForRedis.redis ??
      new Redis(env.REDIS_URL, {
        maxRetriesPerRequest: 3,
        enableReadyCheck: true,
        lazyConnect: false,
      }))
  : null;

if (env.REDIS_URL && process.env.NODE_ENV !== "production") {
  globalForRedis.redis = redis!;
}

/**
 * Health signal — flipped by the ready/error listeners below. Callers that
 * want to answer "is Redis up right now?" without paying a PING can read
 * this. Starts pessimistic so a route that runs before `ready` fires
 * doesn't wrongly report the cache as connected.
 */
let redisReady = false;

export function isRedisReady(): boolean {
  return redisReady;
}

/**
 * Loud startup + degradation signal. The client already retries and buffers
 * commands, so silent failure is easy — a route that lazily reads from
 * `redis.get` on a client that never connected returns as if the key were
 * missing, which then presents as an application-level cache miss instead
 * of a Redis outage. These listeners put the connection state in the same
 * log stream as [PLAYBACK] so a real cause is grep-able.
 *
 * `error` fires for every failed reconnect attempt, not just the first; we
 * throttle repeats to one line per minute so a network flap doesn't drown
 * the log while still keeping the first line and any follow-up from a new
 * failure mode visible.
 */
if (redis) {
  let lastErrorAt = 0;
  let lastErrorKey = "";
  redis.on("ready", () => {
    redisReady = true;
    console.log("[REDIS] connected");
    redis
      .ping()
      .then((v) => console.log(`[REDIS] ping=${v}`))
      .catch((e) => console.warn(`[REDIS] ping failed: ${(e as Error).message}`));
  });
  redis.on("end", () => {
    redisReady = false;
    console.warn("[REDIS] disconnected");
  });
  redis.on("error", (err) => {
    redisReady = false;
    // `code` is what actually varies (ECONNREFUSED, ENOTFOUND, ETIMEDOUT);
    // message repeats verbatim from the OS. Neither carries the URL.
    const code = (err as NodeJS.ErrnoException).code ?? "unknown";
    const now = Date.now();
    if (code !== lastErrorKey || now - lastErrorAt > 60_000) {
      lastErrorKey = code;
      lastErrorAt = now;
      console.warn(`[REDIS] error code=${code} msg=${err.message.slice(0, 120)}`);
    }
  });
}

export function needRedis(): Redis {
  if (!redis) throw new Error("REDIS_URL is not configured");
  return redis;
}
