import type { NextRequest } from "next/server";
import { redis } from "@/lib/redis";
import { rateLimit } from "@/lib/auth/rate-limit";
import { clientIp, err } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Lyrics lookup, backed by LRCLIB.
 *
 * LRCLIB is a free, key-less database built for music players. It was picked
 * over scraping a lyrics site because it is meant to be queried this way, and
 * over the licensed providers because those need a commercial agreement —
 * worth revisiting if this ever stops being a personal project.
 *
 * It answers in two forms and we keep both:
 *   - plain   : the text as one block
 *   - synced  : LRC, one timestamp per line, which is what lets the sheet
 *               highlight the line that is playing
 *
 * Reachability was verified from the deployment host directly, so unlike the
 * YouTube path this needs no proxy.
 */

const LRCLIB = "https://lrclib.net/api";
const UA = "Ravible/1.0 (self-hosted music player)";

/**
 * Lyrics for a released track do not change, so this is cached hard. The
 * negative result gets a much shorter life: a track missing today may well be
 * contributed tomorrow, and we don't want to remember "no" for a week.
 */
const HIT_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MISS_TTL_MS = 6 * 60 * 60 * 1000;
const PREFIX = "ravible:lyrics:";

export type SyncedLine = { t: number; text: string };
type Payload = {
  found: boolean;
  plain: string | null;
  synced: SyncedLine[] | null;
  trackName?: string;
  artistName?: string;
};

/**
 * Parse LRC into ordered lines.
 *
 * Format is `[mm:ss.xx] text`, and a single line may carry several stamps
 * when the same words repeat. Blank text is kept: those are the instrumental
 * gaps, and dropping them makes the highlight jump ahead of the music.
 */
function parseLrc(lrc: string): SyncedLine[] {
  const out: SyncedLine[] = [];
  for (const raw of lrc.split(/\r?\n/)) {
    const stamps = [...raw.matchAll(/\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/g)];
    if (stamps.length === 0) continue;
    const text = raw.replace(/\[[^\]]*\]/g, "").trim();
    for (const m of stamps) {
      const min = Number(m[1]);
      const sec = Number(m[2]);
      const frac = m[3] ? Number(m[3].padEnd(3, "0")) / 1000 : 0;
      out.push({ t: min * 60 + sec + frac, text });
    }
  }
  return out.sort((a, b) => a.t - b.t);
}

function cacheKey(artist: string, title: string): string {
  return PREFIX + `${artist}|${title}`.toLowerCase().replace(/\s+/g, " ").trim();
}

async function fromCache(key: string): Promise<Payload | null> {
  if (!redis) return null;
  try {
    const raw = await redis.get(key);
    return raw ? (JSON.parse(raw) as Payload) : null;
  } catch {
    return null;
  }
}

async function toCache(key: string, value: Payload): Promise<void> {
  if (!redis) return;
  try {
    await redis.set(key, JSON.stringify(value), "PX", value.found ? HIT_TTL_MS : MISS_TTL_MS);
  } catch {
    /* best effort */
  }
}

type LrcLibTrack = {
  id?: number;
  trackName?: string;
  artistName?: string;
  plainLyrics?: string | null;
  syncedLyrics?: string | null;
};

async function lrclibGet(
  artist: string,
  title: string,
  duration?: number,
): Promise<LrcLibTrack | null> {
  const url = new URL(`${LRCLIB}/get`);
  url.searchParams.set("artist_name", artist);
  url.searchParams.set("track_name", title);
  // Duration lets LRCLIB pick the right release when several share a title.
  if (duration && duration > 0) url.searchParams.set("duration", String(Math.round(duration)));
  const res = await fetch(url, {
    headers: { "User-Agent": UA },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) return null;
  return (await res.json()) as LrcLibTrack;
}

/** Looser query for when the exact artist/title/duration triple misses. */
async function lrclibSearch(artist: string, title: string): Promise<LrcLibTrack | null> {
  const url = new URL(`${LRCLIB}/search`);
  url.searchParams.set("artist_name", artist);
  url.searchParams.set("track_name", title);
  const res = await fetch(url, {
    headers: { "User-Agent": UA },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) return null;
  const list = (await res.json()) as LrcLibTrack[];
  if (!Array.isArray(list) || list.length === 0) return null;
  // Prefer a result that actually has timings over one with only plain text.
  return list.find((t) => t.syncedLyrics) ?? list[0];
}

export async function GET(req: NextRequest) {
  const artist = (req.nextUrl.searchParams.get("artist") ?? "").trim().slice(0, 160);
  const title = (req.nextUrl.searchParams.get("title") ?? "").trim().slice(0, 200);
  const duration = Number(req.nextUrl.searchParams.get("duration") ?? 0) || 0;

  if (!artist || !title) return err(400, "missing_params");

  const rl = await rateLimit(`lyrics:${clientIp(req)}`, 60, 60_000);
  if (!rl.ok) return err(429, "rate_limited");

  const key = cacheKey(artist, title);
  const cached = await fromCache(key);
  if (cached) {
    return Response.json(cached, {
      headers: { "Cache-Control": "private, max-age=600", "X-Ravible-Lyrics": "cache" },
    });
  }

  let hit: LrcLibTrack | null = null;
  try {
    hit = await lrclibGet(artist, title, duration);
    if (!hit?.plainLyrics && !hit?.syncedLyrics) hit = await lrclibSearch(artist, title);
  } catch (e) {
    console.warn(`[/api/lyrics] "${artist} - ${title}" upstream failed:`, (e as Error).message);
    // Don't cache an upstream outage as "no lyrics exist".
    return err(502, "lyrics_upstream");
  }

  const payload: Payload = hit?.plainLyrics || hit?.syncedLyrics
    ? {
        found: true,
        plain: hit.plainLyrics ?? null,
        synced: hit.syncedLyrics ? parseLrc(hit.syncedLyrics) : null,
        trackName: hit.trackName,
        artistName: hit.artistName,
      }
    : { found: false, plain: null, synced: null };

  await toCache(key, payload);

  return Response.json(payload, {
    headers: { "Cache-Control": "private, max-age=600", "X-Ravible-Lyrics": "live" },
  });
}
