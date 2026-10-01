import { NextRequest } from "next/server";
import { rateLimit, rateLimits } from "@/lib/auth/rate-limit";
import { clientIp, err, json } from "@/lib/http";
import type { Song } from "@/lib/mock-data";
import { COUNTRIES, DECADES, LANGUAGES, MOODS } from "@/lib/music-filters";
import { buildStreamUrl } from "@/lib/stream-url";

/**
 * Advanced song filter — powers the filter panel next to search / discovery.
 *
 *   GET /api/search/filter?q=&lang=&country=&mood=&decade=
 *
 * Reliability model (see lib/music-filters.ts):
 *   • country → iTunes storefront (a genuine catalogue switch). EXACT.
 *   • year    → hard post-filter on releaseDate. EXACT.
 *   • language→ when no free-text query, we search a hand-picked ROSTER of real
 *               artists in that language and merge their catalogues → clean,
 *               correct-language results (no keyword-in-title junk).
 *   • mood    → results are gated on the track's real genre field against a
 *               curated genre bucket (exact-field filtering, not title
 *               keywords). Relaxed automatically if it would leave too few.
 */

type ItSong = {
  trackId?: number;
  trackName?: string;
  artistName?: string;
  collectionName?: string;
  primaryGenreName?: string;
  trackTimeMillis?: number;
  artworkUrl100?: string;
  previewUrl?: string;
  releaseDate?: string;
};

function bumpArtwork(url: string | undefined | null, size = 300): string | null {
  if (!url) return null;
  return url.replace(/\/(\d+)x\1(bb)?(-\d+)?\.(jpg|png|jpeg)/i, `/${size}x${size}bb.$4`);
}

function toSong(r: ItSong): (Song & { year?: string }) | null {
  if (!r.previewUrl || !r.trackId || !r.trackName || !r.artistName) return null;
  return {
    id: `itunes:${r.trackId}`,
    title: r.trackName,
    artist: r.artistName,
    album: r.collectionName ?? "Single",
    durationSec: r.trackTimeMillis ? Math.round(r.trackTimeMillis / 1000) : 30,
    genre: r.primaryGenreName ?? "Music",
    artworkUrl: bumpArtwork(r.artworkUrl100, 300) ?? undefined,
    year: r.releaseDate ? r.releaseDate.slice(0, 4) : undefined,
    previewUrl: r.previewUrl,
    streamUrl: buildStreamUrl({
      id: `itunes:${r.trackId}`,
      title: r.trackName,
      artist: r.artistName,
      durationSec: r.trackTimeMillis ? r.trackTimeMillis / 1000 : null,
    }),
  };
}

async function itunesSongs(term: string, storefront: string, limit: number): Promise<ItSong[]> {
  const url = new URL("https://itunes.apple.com/search");
  url.searchParams.set("term", term);
  url.searchParams.set("media", "music");
  url.searchParams.set("entity", "song");
  url.searchParams.set("limit", String(limit));
  if (storefront) url.searchParams.set("country", storefront.toUpperCase());
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), 6000);
  try {
    const res = await fetch(url.toString(), {
      cache: "no-store",
      signal: ac.signal,
      headers: {
        Accept: "application/json",
        "User-Agent": "RavibleMusic/1.0 (+https://ravible.local)",
      },
    });
    if (!res.ok) return [];
    const body = (await res.json()) as { results: ItSong[] };
    return body.results ?? [];
  } catch (e) {
    console.warn("[/api/search/filter] iTunes failed:", (e as Error).message);
    return [];
  } finally {
    clearTimeout(t);
  }
}

function pick<T extends { key: string }>(list: T[], key: string): T | undefined {
  return list.find((x) => x.key === key);
}

function shuffle<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Map a bag of raw iTunes rows → deduped Song list. */
function mapDedupe(rows: ItSong[]): (Song & { year?: string })[] {
  const seen = new Set<string>();
  const out: (Song & { year?: string })[] = [];
  for (const r of rows) {
    const s = toSong(r);
    if (!s) continue;
    const key = `${s.title}|${s.artist}`.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(s);
  }
  return out;
}

const MIN_RESULTS = 8;

export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const q = (searchParams.get("q") ?? "").trim().slice(0, 120);
  const lang = pick(LANGUAGES, (searchParams.get("lang") ?? "any").toLowerCase()) ?? LANGUAGES[0];
  const country = pick(COUNTRIES, (searchParams.get("country") ?? "any").toLowerCase()) ?? COUNTRIES[0];
  const mood = pick(MOODS, (searchParams.get("mood") ?? "any").toLowerCase()) ?? MOODS[0];
  const decade = pick(DECADES, (searchParams.get("decade") ?? "any").toLowerCase()) ?? DECADES[0];

  const ip = clientIp(req);
  const rl = await rateLimit(`filter:${ip}`, rateLimits.search.max, rateLimits.search.windowMs);
  if (!rl.ok) return err(429, "rate_limited");

  // Storefront: explicit country wins, else the language default, else US.
  // iTunes has no Iran storefront, so ir → us plus a forced "persian" keyword.
  let storefront = country.key !== "any" ? country.key : lang.storefront || "us";
  const forced: string[] = [];
  if (storefront === "ir") {
    storefront = "us";
    forced.push("persian");
  }

  // Fetch several terms in parallel and merge into one deduped Song list.
  const fetchMerge = async (terms: string[], store: string, per: number) => {
    const batches = await Promise.all(terms.map((t) => itunesSongs(t, store, per)));
    return mapDedupe(batches.flat());
  };
  const mergeSongs = (
    a: (Song & { year?: string })[],
    b: (Song & { year?: string })[],
  ) => {
    const seen = new Set(a.map((s) => `${s.title}|${s.artist}`.toLowerCase()));
    return [...a, ...b.filter((s) => !seen.has(`${s.title}|${s.artist}`.toLowerCase()))];
  };

  // ── Build the candidate pool (before mood/decade gating) ──────────────
  let pool: (Song & { year?: string })[] = [];
  let strategy = "term";

  if (!q && lang.roster && lang.roster.length > 0) {
    // Clean language results: search several real artists and merge. The
    // storefront still applies the country filter.
    strategy = "roster";
    pool = await fetchMerge(shuffle(lang.roster).slice(0, 6), storefront, 20);
  } else if (!q && mood.genres.length > 0) {
    // Mood without a query: seed the fetch from the mood's actual genres so the
    // genre gate below has real matches to keep (searching the word "chill"
    // returns title-matches across every genre — searching "ambient"/"jazz"
    // returns the genres we actually want).
    strategy = "mood-genre";
    pool = await fetchMerge(shuffle(mood.genres).slice(0, 5), storefront, 25);
  } else {
    // Term mode (free-text query, or nothing set). Most-specific first.
    const candidates: string[] = [];
    const add = (t: string) => {
      const seenW = new Set<string>();
      const v = t
        .trim()
        .split(/\s+/)
        .filter((w) => {
          const k = w.toLowerCase();
          if (!w || seenW.has(k)) return false;
          seenW.add(k);
          return true;
        })
        .join(" ");
      if (v && !candidates.includes(v)) candidates.push(v);
    };
    add([q, lang.keyword, ...forced, mood.keyword].filter(Boolean).join(" "));
    add([q, lang.keyword, ...forced].filter(Boolean).join(" "));
    add([q, ...forced, mood.keyword].filter(Boolean).join(" "));
    add(forced.length ? forced.join(" ") : "hits");

    for (const term of candidates) {
      const mapped = mapDedupe(await itunesSongs(term, storefront, 100));
      if (mapped.length > pool.length) pool = mapped;
      if (pool.length >= 40) break;
    }
  }

  // Fallback when a storefront/strategy comes up short — e.g. some storefronts
  // (KR/JP) return few or no previewable tracks for a plain artist search. Try
  // keyword hints in the same store, then in the US store.
  if (pool.length < MIN_RESULTS) {
    const hint =
      [lang.keyword, mood.keyword, ...forced].filter(Boolean).join(" ") || "hits";
    pool = mergeSongs(pool, await fetchMerge([hint], storefront, 100));
    if (pool.length < MIN_RESULTS && storefront !== "us") {
      pool = mergeSongs(pool, await fetchMerge([hint], "us", 100));
    }
  }

  // ── Exact year filter ─────────────────────────────────────────────────
  if (decade.key !== "any") {
    pool = pool.filter((s) => {
      const y = s.year ? parseInt(s.year, 10) : NaN;
      return Number.isFinite(y) && y >= decade.min && y <= decade.max;
    });
  }

  // ── Mood: exact genre-bucket gate, relaxed if it leaves too few ────────
  let moodRelaxed = false;
  let songs = pool;
  if (mood.genres.length > 0) {
    const gated = pool.filter((s) => {
      const g = (s.genre ?? "").toLowerCase();
      return mood.genres.some((bucket) => g.includes(bucket));
    });
    if (gated.length >= MIN_RESULTS) {
      songs = gated;
    } else {
      // Not enough tracks in the mood's genres — keep the (clean) language /
      // term results rather than showing an empty screen.
      moodRelaxed = true;
      songs = pool;
    }
  }

  songs = songs.slice(0, 48);

  const res = json({
    songs,
    count: songs.length,
    applied: {
      q: q || null,
      lang: lang.key,
      country: country.key,
      mood: mood.key,
      decade: decade.key,
      storefront,
      strategy,
      moodRelaxed,
    },
    source: "itunes",
  });
  res.headers.set(
    "Cache-Control",
    "public, max-age=60, s-maxage=300, stale-while-revalidate=3600",
  );
  return res;
}
