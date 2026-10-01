/**
 * Artist-profile cache refresh.
 *
 * `/api/artists/:slug` caches each profile in the `artists` table and serves
 * it until `fetched_at` ages past the route's TTL. That is fine for ordinary
 * staleness and wrong for the case this script exists to fix: a row written
 * by an older, worse lookup keeps being served long after the lookup itself
 * was improved.
 *
 * Two such generations of bad rows are on disk:
 *
 *   - `source = 'fallback'` — nothing upstream matched, so the row holds no
 *     tracks, no albums and no image. Many of these were only empty because
 *     the route never consulted our own library, which it now does.
 *   - rows whose Wikipedia hit was a given-name or disambiguation page. Those
 *     look populated but carry someone else's photo and biography.
 *
 * Expiring a row is enough — the next request re-fetches through the current
 * code path. Warming afterwards is optional and just moves that cost off the
 * first visitor.
 *
 * Run:
 *     npm run artists:refresh              # expire + warm
 *     DRY_RUN=1 npm run artists:refresh    # show what would change
 *     WARM=0 npm run artists:refresh       # expire only
 *
 * Env:
 *     DRY_RUN   1 to preview without writing
 *     WARM      0 to skip re-fetching (default: warm)
 *     ALL       1 to refresh every artist, not just the suspect ones
 *     BASE_URL  where to send warm requests (default http://127.0.0.1:3000)
 */

import { eq, sql } from "drizzle-orm";
import { db, tables } from "@/lib/db";

const DRY_RUN = process.env.DRY_RUN === "1";
const WARM = process.env.WARM !== "0";
const ALL = process.env.ALL === "1";
const BASE_URL = process.env.BASE_URL ?? "http://127.0.0.1:3000";
/**
 * Warming goes through the public URL, so it is subject to the artist
 * route's own limiter — 30 requests per minute per IP. Firing faster just
 * earns 429s: an unpaced run of 84 artists warmed the first 30 and had the
 * other 54 rejected. One at a time with a gap keeps us comfortably under.
 */
const WARM_CONCURRENCY = 1;
const WARM_GAP_MS = Number(process.env.WARM_GAP_MS ?? 2_500);

async function pickTargets(): Promise<{ slug: string; name: string; source: string }[]> {
  const rows = await db
    .select({
      slug: tables.artists.slug,
      name: tables.artists.name,
      source: tables.artists.source,
      image: tables.artists.image,
      topTracks: tables.artists.topTracks,
    })
    .from(tables.artists);

  if (ALL) return rows.map(({ slug, name, source }) => ({ slug, name, source }));

  return rows
    .filter((r) => {
      // Empty profiles: the reason this script was written.
      if (r.source === "fallback") return true;
      // Populated but useless — no artwork or no tracks means the lookup
      // half-failed and is worth another attempt under the new logic.
      if (!r.image) return true;
      const tracks = Array.isArray(r.topTracks) ? r.topTracks : [];
      return tracks.length === 0;
    })
    .map(({ slug, name, source }) => ({ slug, name, source }));
}

type WarmResult = { ok: boolean; hasContent: boolean; detail: string };

async function warm(slug: string): Promise<WarmResult> {
  try {
    // No Host override here. BASE_URL points straight at the app, and a
    // mismatched Host makes Next answer 421 Misdirected Request — which the
    // first version of this script sent for every artist, warming nothing
    // while reporting success.
    const res = await fetch(`${BASE_URL}/api/artists/${encodeURIComponent(slug)}`, {
      signal: AbortSignal.timeout(45_000),
    });
    if (!res.ok) return { ok: false, hasContent: false, detail: `http ${res.status}` };
    const body = (await res.json()) as {
      source?: string;
      topTracks?: unknown[];
      albums?: unknown[];
      image?: string | null;
    };
    const t = body.topTracks?.length ?? 0;
    const a = body.albums?.length ?? 0;
    return {
      ok: true,
      hasContent: t > 0 || a > 0,
      detail: `${body.source ?? "?"} tracks=${t} albums=${a} img=${body.image ? "y" : "n"}`,
    };
  } catch (e) {
    return { ok: false, hasContent: false, detail: `failed: ${(e as Error).message}` };
  }
}

/** Run `work` over `items` with at most `limit` in flight. */
async function mapLimit<T>(items: T[], limit: number, work: (item: T) => Promise<void>) {
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      for (;;) {
        const i = cursor++;
        if (i >= items.length) return;
        await work(items[i]);
      }
    }),
  );
}

async function main() {
  const targets = await pickTargets();
  const total = (await db.select({ n: sql<number>`count(*)` }).from(tables.artists))[0]?.n ?? 0;

  console.log(
    `[artists:refresh] ${targets.length} of ${total} rows selected` +
      (ALL ? " (ALL)" : " (fallback / no image / no tracks)"),
  );
  if (targets.length === 0) {
    console.log("[artists:refresh] nothing to do");
    return;
  }

  for (const t of targets.slice(0, 20)) {
    console.log(`  - ${t.slug} (source=${t.source})`);
  }
  if (targets.length > 20) console.log(`  … and ${targets.length - 20} more`);

  if (DRY_RUN) {
    console.log("[artists:refresh] DRY_RUN=1 — nothing written");
    return;
  }

  // Expire rather than delete: the row keeps serving until the refetch lands,
  // and any follow relations pointing at the slug stay intact.
  for (const t of targets) {
    await db
      .update(tables.artists)
      .set({ fetchedAt: new Date(0) })
      .where(eq(tables.artists.slug, t.slug));
  }
  console.log(`[artists:refresh] expired ${targets.length} rows`);

  if (!WARM) {
    console.log("[artists:refresh] WARM=0 — they will refetch on first visit");
    return;
  }

  let done = 0;
  let recovered = 0;
  let errored = 0;
  await mapLimit(targets, WARM_CONCURRENCY, async (t) => {
    const r = await warm(t.slug);
    done += 1;
    if (done < targets.length) await new Promise((res) => setTimeout(res, WARM_GAP_MS));
    if (!r.ok) errored += 1;
    else if (r.hasContent) recovered += 1;
    console.log(`  [${done}/${targets.length}] ${t.slug} → ${r.detail}`);
  });

  console.log(
    `[artists:refresh] ${done} attempted — ${recovered} now have content, ` +
      `${done - errored - recovered} still empty, ${errored} request errors`,
  );
  if (errored === done && done > 0) {
    console.log(
      "[artists:refresh] every request failed — check BASE_URL " +
        `(currently ${BASE_URL}); rows are expired either way and will refetch on visit.`,
    );
  }
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error("[artists:refresh] failed:", e);
    process.exit(1);
  });
