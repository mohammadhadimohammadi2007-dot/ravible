import { NextRequest } from "next/server";
import { rateLimit, rateLimits } from "@/lib/auth/rate-limit";
import { clientIp, err, json } from "@/lib/http";
import { redis } from "@/lib/redis";
import { getXrayDispatcher } from "@/lib/xray-dispatcher";

/**
 * Podcast metadata + episode list.
 *
 *   GET /api/podcasts/:id
 *   :id is `podcast:<itunesCollectionId>` (matches the shape the search
 *   endpoint returns) OR the bare numeric id.
 *
 * We resolve the podcast through iTunes' lookup endpoint (which gives us
 * the RSS feed URL along with title / artwork / description) and then
 * fetch + parse the RSS feed itself. Both hops go through the shared xray
 * dispatcher because some podcast RSS hosts are unreachable from the
 * Iranian VPS directly. Result is cached in Redis for 30 minutes so a
 * refresh doesn't slam the origin.
 */

export const runtime = "nodejs";

const CACHE_TTL_SEC = 30 * 60;
const REDIS_PREFIX = "ravible:podcast:";
const FETCH_TIMEOUT_MS = 8_000;
const MAX_EPISODES = 200;

export type PodcastMeta = {
  id: string;
  title: string;
  author: string;
  description: string;
  artworkUrl: string | null;
  feedUrl: string | null;
  genre: string | null;
};

export type PodcastEpisode = {
  id: string; // stable per-item id (guid or hashed url)
  title: string;
  description: string;
  pubDate: string | null; // ISO
  durationSec: number | null;
  audioUrl: string;
  artworkUrl: string | null;
};

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const ip = clientIp(req);
  const rl = await rateLimit(`podcast:${ip}`, rateLimits.search.max, rateLimits.search.windowMs);
  if (!rl.ok) return err(429, "rate_limited");

  const { id } = await params;
  const numeric = id.replace(/^podcast:/, "").replace(/[^0-9]/g, "");
  if (!numeric) return err(400, "bad_id");

  const cacheKey = REDIS_PREFIX + numeric;
  if (redis) {
    try {
      const raw = await redis.get(cacheKey);
      if (raw) {
        const res = json(JSON.parse(raw));
        res.headers.set("X-Ravible-Source", "podcast:cache");
        return res;
      }
    } catch { /* fall through */ }
  }

  // 1. Look the podcast up on iTunes — gives us feed URL + metadata.
  const meta = await lookupItunesPodcast(numeric);
  if (!meta) return err(404, "not_found");

  // 2. Fetch and parse the RSS feed (through xray so Iran-blocked hosts work).
  const episodes = meta.feedUrl ? await fetchAndParseFeed(meta.feedUrl) : [];

  const body = { podcast: meta, episodes };
  if (redis) {
    redis.set(cacheKey, JSON.stringify(body), "EX", CACHE_TTL_SEC).catch(() => 0);
  }
  const res = json(body);
  res.headers.set("Cache-Control", "public, max-age=300, s-maxage=1800");
  return res;
}

async function lookupItunesPodcast(id: string): Promise<PodcastMeta | null> {
  const url = new URL("https://itunes.apple.com/lookup");
  url.searchParams.set("id", id);
  url.searchParams.set("entity", "podcast");
  try {
    const res = await fetch(url.toString(), {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { Accept: "application/json", "User-Agent": "Ravible/1.0" },
    });
    if (!res.ok) return null;
    const body = (await res.json()) as {
      results?: Array<{
        collectionId?: number;
        collectionName?: string;
        artistName?: string;
        feedUrl?: string;
        artworkUrl600?: string;
        artworkUrl100?: string;
        primaryGenreName?: string;
        description?: string;
        longDescription?: string;
      }>;
    };
    const r = body.results?.[0];
    if (!r || !r.collectionId) return null;
    return {
      id: `podcast:${r.collectionId}`,
      title: r.collectionName ?? "",
      author: r.artistName ?? "",
      description: r.longDescription ?? r.description ?? "",
      artworkUrl: r.artworkUrl600 ?? r.artworkUrl100 ?? null,
      feedUrl: r.feedUrl ?? null,
      genre: r.primaryGenreName ?? null,
    };
  } catch {
    return null;
  }
}

async function fetchAndParseFeed(feedUrl: string): Promise<PodcastEpisode[]> {
  const dispatcher = await getXrayDispatcher();
  try {
    const res = await fetch(feedUrl, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: {
        Accept: "application/rss+xml, application/xml, text/xml, */*",
        "User-Agent": "Ravible/1.0 (+https://calixam.ir)",
      },
      ...(dispatcher ?? {}),
    });
    if (!res.ok) return [];
    const xml = await res.text();
    return parseRssEpisodes(xml).slice(0, MAX_EPISODES);
  } catch (e) {
    console.warn(`[podcast] feed fetch failed ${feedUrl}: ${(e as Error).message}`);
    return [];
  }
}

/**
 * Minimal RSS 2.0 parser tuned for podcast feeds. Doesn't try to be a
 * general XML parser — we just carve `<item>…</item>` blocks and pull
 * the fields we need with focused regexes. Every field is optional; an
 * item without an audio URL is skipped.
 */
function parseRssEpisodes(xml: string): PodcastEpisode[] {
  const items: PodcastEpisode[] = [];
  const re = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    const item = m[1];
    const audioUrl = firstAttr(item, "enclosure", "url");
    if (!audioUrl) continue;
    const title = firstTagText(item, "title");
    const description = firstTagText(item, "description") || firstTagText(item, "itunes:summary");
    const pub = firstTagText(item, "pubDate");
    const guid = firstTagText(item, "guid") || audioUrl;
    const durationRaw = firstTagText(item, "itunes:duration");
    const durationSec = parseDuration(durationRaw);
    const artworkUrl =
      firstAttr(item, "itunes:image", "href") ||
      firstAttr(item, "media:thumbnail", "url") ||
      null;
    items.push({
      id: guid || audioUrl,
      title: unescape(title) || "Untitled",
      description: unescape(description),
      pubDate: pub ? new Date(pub).toISOString() : null,
      durationSec,
      audioUrl,
      artworkUrl,
    });
  }
  return items;
}

function firstTagText(block: string, tag: string): string {
  const re = new RegExp(`<${escapeRe(tag)}\\b[^>]*>([\\s\\S]*?)<\\/${escapeRe(tag)}>`, "i");
  const m = re.exec(block);
  if (!m) return "";
  // Strip CDATA wrapper if present.
  const inner = m[1].replace(/^\s*<!\[CDATA\[/, "").replace(/\]\]>\s*$/, "");
  return inner.trim();
}

function firstAttr(block: string, tag: string, attr: string): string {
  const re = new RegExp(`<${escapeRe(tag)}\\b([^>]*)>`, "i");
  const m = re.exec(block);
  if (!m) return "";
  const attrRe = new RegExp(`\\b${escapeRe(attr)}\\s*=\\s*"([^"]*)"`, "i");
  const am = attrRe.exec(m[1]);
  return am ? am[1] : "";
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function parseDuration(v: string): number | null {
  if (!v) return null;
  const trimmed = v.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed);
  const parts = trimmed.split(":").map((p) => Number(p));
  if (parts.some((n) => Number.isNaN(n))) return null;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return null;
}

function unescape(s: string): string {
  if (!s) return "";
  return s
    .replace(/<!\[CDATA\[/g, "")
    .replace(/\]\]>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/<[^>]+>/g, "") // strip embedded HTML from descriptions
    .trim();
}
