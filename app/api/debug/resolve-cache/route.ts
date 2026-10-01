import type { NextRequest } from "next/server";
import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { redis, isRedisReady } from "@/lib/redis";
import { currentUser } from "@/lib/auth/user";

/**
 * Development-only cache inspection.
 *
 * Returns whether a given (q, quality) pair has an entry in the local Map
 * (invisible here — this process boundary is per-container) or in Redis,
 * plus its TTL. Never returns the resolved URL: the point is to prove the
 * caching layer is doing its job, not to leak signed CDN links.
 *
 * Gating: hidden unless BOTH:
 *   1. `TANDEM_DEBUG_CACHE=true` is set on the server, AND
 *   2. the caller is signed in (a passing check that the endpoint isn't
 *      reachable from an unauthenticated crawl even if the flag is left on).
 *
 * Absent either, we 404 — the endpoint literally does not exist to the
 * caller. This is a deliberately-narrow debug affordance, not an admin
 * feature.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PREFIX = "ravible:resolve:";

function hashKey(query: string, q: string): string {
  return createHash("sha256").update(`${q}|${query.toLowerCase().trim()}`).digest("hex").slice(0, 32);
}

export async function GET(req: NextRequest) {
  if (process.env.TANDEM_DEBUG_CACHE !== "true") {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }
  const user = await currentUser().catch(() => null);
  if (!user) return NextResponse.json({ error: "not_found" }, { status: 404 });

  const url = new URL(req.url);
  const q = (url.searchParams.get("q") ?? "").trim();
  const quality = (url.searchParams.get("quality") ?? "high").trim();
  if (!q) return NextResponse.json({ error: "missing_query" }, { status: 400 });
  if (!["low", "high", "auto"].includes(quality)) {
    return NextResponse.json({ error: "bad_quality" }, { status: 400 });
  }

  const key = hashKey(q, quality);

  // In-process Map lives in the tracks/stream module — we can't see it
  // from this route without exporting internals, and doing so would drag
  // testable-in-prod state across a module boundary just for debug. Report
  // only what we CAN see cheaply and safely: Redis presence, its TTL, and
  // its resolvedAt so a caller can compare against URL_TTL_MS themselves.
  let redisPresent: "hit" | "miss" | "error" | "unconfigured" = "unconfigured";
  let ttlMs: number | null = null;
  let resolvedAt: string | null = null;
  let source: string | null = null;
  let redisReady = false;
  let redisError: string | null = null;

  if (redis) {
    redisReady = isRedisReady();
    try {
      const [raw, ttl] = await Promise.all([
        redis.get(PREFIX + key),
        redis.pttl(PREFIX + key),
      ]);
      if (raw) {
        redisPresent = "hit";
        ttlMs = ttl;
        try {
          const parsed = JSON.parse(raw) as { resolvedAt?: number; sourceName?: string };
          if (parsed.resolvedAt) resolvedAt = new Date(parsed.resolvedAt).toISOString();
          if (parsed.sourceName) source = parsed.sourceName;
        } catch {
          // Value is not JSON — a legacy entry from before this shape. That
          // is diagnostic in itself; leave the fields null.
        }
      } else {
        redisPresent = "miss";
      }
    } catch (e) {
      redisPresent = "error";
      redisError = (e as NodeJS.ErrnoException).code ?? (e as Error).message.slice(0, 80);
    }
  }

  return NextResponse.json({
    q,
    quality,
    keyId: key.slice(0, 8),
    keyFull: key,
    redisReady,
    redis: {
      present: redisPresent,
      ttlMs,
      resolvedAt,
      source,
      error: redisError,
    },
    // In-process Map inspection is NOT provided; that state lives in the
    // /api/tracks/stream module and is a per-container detail. If you need
    // it, add a temporary log at the callsite there.
    note: "URL is intentionally not returned.",
  });
}
