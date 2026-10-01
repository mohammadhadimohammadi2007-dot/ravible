import { and, asc, eq, inArray, lt } from "drizzle-orm";
import { db, tables } from "@/lib/db";
import { fetchItunesAlbums, type ItunesAlbum } from "@/lib/itunes-albums";

/**
 * Background "new release" poller.
 *
 * Runs inside the always-on socket process (next to the retention sweeps).
 * Every cycle it looks at the artists people actually follow, asks iTunes
 * whether any of them have put out something new, and — for a genuinely new
 * album released *after* a given follower started following — writes a real
 * `notifications` row (kind `release`). Those rows flow through the normal
 * notifications feed, so releases now count toward the bell badge and clear
 * when the notification center is opened, exactly like a follow.
 *
 * ── Why this and not "check on every page refresh" ──────────────────────
 * iTunes rate-limits per IP and the VPS funnels everything through one
 * offshore proxy. Checking on user page loads would fan out into hundreds of
 * redundant upstream calls and throttle the artist pages too. A single
 * background pass, paced and capped, does the same job once for everyone.
 *
 * ── How it stays gentle on the VPS ──────────────────────────────────────
 *  • Only artists that (a) someone follows and (b) already have a cached
 *    `artists` row — i.e. were opened at least once. Never invents rows.
 *  • Stalest-first, capped at BATCH_ARTISTS per cycle → the workload is
 *    spread across cycles instead of spiking, and self-balances over time.
 *  • Skips any artist refreshed within SKIP_FRESH_MS (a visit just warmed
 *    it) so we don't duplicate work the app already did.
 *  • CONCURRENCY-limited with a small inter-request delay → the proxy sees a
 *    trickle, not a burst.
 *  • RECENT_WINDOW_DAYS guard: only albums dated within the window can mint a
 *    notification, so first run (or a cache reset) never dumps a back
 *    catalogue into everyone's bell.
 *  • Idempotent: existing (user, album) notifications are filtered out before
 *    insert, so a restart mid-cycle can't double-notify.
 *  • Every artist is wrapped in try/catch; nothing here can crash the socket
 *    process.
 */

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

// Cadence.
const POLL_INTERVAL_MS = 6 * HOUR;
const INITIAL_DELAY_MS = 90_000; // let the process settle before the first pass

// Load shaping — the knobs that keep the VPS/proxy comfortable.
const BATCH_ARTISTS = Number(process.env.RELEASE_POLL_BATCH ?? 40); // artists per cycle
const CONCURRENCY = Number(process.env.RELEASE_POLL_CONCURRENCY ?? 2); // parallel iTunes calls
const REQUEST_SPACING_MS = Number(process.env.RELEASE_POLL_SPACING_MS ?? 400); // gap per start
const ITUNES_TIMEOUT_MS = 8000;
const SKIP_FRESH_MS = 3 * HOUR; // don't re-poll an artist a visit just refreshed
const RECENT_WINDOW_DAYS = Number(process.env.RELEASE_POLL_WINDOW_DAYS ?? 45);
const MAX_NOTIFS_PER_CYCLE = 1000; // hard backstop on a single cycle's writes

type Follower = { userId: string; followedAt: Date };
type NotifInsert = { userId: string; kind: "release"; entityId: string; createdAt: Date };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Merge the freshly-fetched albums into the ones already stored for an
 * artist: back-fill `releaseDate` onto rows we already had, add albums that
 * are new, keep the route's set authoritative, and cap at 12 newest. This
 * never *loses* what the richer artist route resolved — it only enriches and
 * appends — so the feed can always render a release we notified about.
 */
function mergeAlbums(existing: ItunesAlbum[], fresh: ItunesAlbum[]): ItunesAlbum[] {
  const byId = new Map<string, ItunesAlbum>();
  for (const a of existing) if (a?.id) byId.set(a.id, a);
  for (const a of fresh) {
    if (!a?.id) continue;
    const prev = byId.get(a.id);
    byId.set(a.id, prev ? { ...prev, releaseDate: a.releaseDate ?? prev.releaseDate } : a);
  }
  const ord = (a: ItunesAlbum) =>
    a.releaseDate ? Date.parse(a.releaseDate) : a.year ? Date.parse(`${a.year}-01-01`) : 0;
  return [...byId.values()].sort((x, y) => ord(y) - ord(x)).slice(0, 12);
}

/** Run `worker` over `items` with a bounded concurrency and gentle spacing. */
async function runPool<T>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let i = 0;
  const runners = Array.from({ length: Math.max(1, concurrency) }, async () => {
    while (i < items.length) {
      const idx = i++;
      await worker(items[idx]);
      if (REQUEST_SPACING_MS > 0) await sleep(REQUEST_SPACING_MS);
    }
  });
  await Promise.all(runners);
}

async function processArtist(
  slug: string,
  displayName: string,
  followers: Follower[],
  existingAlbums: ItunesAlbum[],
  cycleBudget: { remaining: number },
): Promise<void> {
  if (cycleBudget.remaining <= 0) return;

  const fresh = await fetchItunesAlbums(displayName, ITUNES_TIMEOUT_MS);
  if (!fresh) return; // no confident match or upstream hiccup → skip quietly

  // Keep the cache current (adds releaseDate, surfaces the new album) so the
  // feed can enrich the notification we're about to write. Update only — we
  // never insert a bare row that would starve the artist page.
  const merged = mergeAlbums(existingAlbums, fresh);
  try {
    await db
      .update(tables.artists)
      .set({ albums: merged, albumCount: merged.length, fetchedAt: new Date() })
      .where(eq(tables.artists.slug, slug));
  } catch (e) {
    console.warn(`[release-poll] cache update failed for ${slug}:`, (e as Error).message);
  }

  // Which albums are actually new *and* recent enough to be worth a ping.
  const cutoff = Date.now() - RECENT_WINDOW_DAYS * DAY;
  const recentNew = fresh.filter((a) => {
    if (!a.releaseDate) return false;
    const t = Date.parse(a.releaseDate);
    return Number.isFinite(t) && t >= cutoff;
  });
  if (recentNew.length === 0) return;

  // Candidate (user, album) pairs: a follower is notified only for a release
  // dated at/after the moment they followed.
  const candidates: NotifInsert[] = [];
  for (const al of recentNew) {
    const relMs = Date.parse(al.releaseDate!);
    const entityId = `${slug}::${al.id}`;
    for (const f of followers) {
      if (f.followedAt.getTime() <= relMs) {
        candidates.push({ userId: f.userId, kind: "release", entityId, createdAt: new Date(relMs) });
      }
    }
  }
  if (candidates.length === 0) return;

  // Idempotency: drop any (user, album) we've already notified.
  const entityIds = [...new Set(candidates.map((c) => c.entityId))];
  const userIds = [...new Set(candidates.map((c) => c.userId))];
  let existingKeys = new Set<string>();
  try {
    const rows = await db
      .select({ userId: tables.notifications.userId, entityId: tables.notifications.entityId })
      .from(tables.notifications)
      .where(
        and(
          eq(tables.notifications.kind, "release"),
          inArray(tables.notifications.userId, userIds),
          inArray(tables.notifications.entityId, entityIds),
        ),
      );
    existingKeys = new Set(rows.map((r) => `${r.userId}|${r.entityId}`));
  } catch (e) {
    // If the dedupe read fails, bail rather than risk duplicate spam.
    console.warn(`[release-poll] dedupe read failed for ${slug}:`, (e as Error).message);
    return;
  }

  const toInsert = candidates
    .filter((c) => !existingKeys.has(`${c.userId}|${c.entityId}`))
    .slice(0, cycleBudget.remaining);
  if (toInsert.length === 0) return;

  try {
    await db.insert(tables.notifications).values(toInsert);
    cycleBudget.remaining -= toInsert.length;
    console.log(`[release-poll] ${slug}: +${toInsert.length} release notifications`);
  } catch (e) {
    console.warn(`[release-poll] insert failed for ${slug}:`, (e as Error).message);
  }
}

async function cycle(): Promise<void> {
  // 1) Everyone's artist follows, grouped by slug (with per-follower dates).
  let follows: { userId: string; artistSlug: string; displayName: string; followedAt: Date }[];
  try {
    follows = await db
      .select({
        userId: tables.artistFollows.userId,
        artistSlug: tables.artistFollows.artistSlug,
        displayName: tables.artistFollows.displayName,
        followedAt: tables.artistFollows.followedAt,
      })
      .from(tables.artistFollows);
  } catch (e) {
    console.warn("[release-poll] follow read failed:", (e as Error).message);
    return;
  }
  if (follows.length === 0) return;

  const bySlug = new Map<string, { displayName: string; followers: Follower[] }>();
  for (const f of follows) {
    const g = bySlug.get(f.artistSlug);
    if (g) g.followers.push({ userId: f.userId, followedAt: f.followedAt });
    else
      bySlug.set(f.artistSlug, {
        displayName: f.displayName,
        followers: [{ userId: f.userId, followedAt: f.followedAt }],
      });
  }

  // 2) Only artists that already have a cached row, stalest first, skipping
  //    ones a visit just refreshed, capped for this cycle. Done in SQL so we
  //    fetch just the batch we'll actually process.
  const slugs = [...bySlug.keys()];
  let rows: { slug: string; albums: unknown; fetchedAt: Date }[];
  try {
    const freshCutoff = new Date(Date.now() - SKIP_FRESH_MS);
    rows = await db
      .select({
        slug: tables.artists.slug,
        albums: tables.artists.albums,
        fetchedAt: tables.artists.fetchedAt,
      })
      .from(tables.artists)
      .where(
        and(
          inArray(tables.artists.slug, slugs),
          lt(tables.artists.fetchedAt, freshCutoff),
        ),
      )
      .orderBy(asc(tables.artists.fetchedAt))
      .limit(BATCH_ARTISTS);
  } catch (e) {
    console.warn("[release-poll] artist read failed:", (e as Error).message);
    return;
  }
  if (rows.length === 0) return;

  const budget = { remaining: MAX_NOTIFS_PER_CYCLE };
  await runPool(rows, CONCURRENCY, async (r) => {
    const group = bySlug.get(r.slug);
    if (!group) return;
    const existingAlbums = (Array.isArray(r.albums) ? r.albums : []) as ItunesAlbum[];
    try {
      await processArtist(r.slug, group.displayName, group.followers, existingAlbums, budget);
    } catch (e) {
      console.warn(`[release-poll] ${r.slug} failed:`, (e as Error).message);
    }
  });
}

let started = false;

/**
 * Start the release poller. Idempotent — a second call is a no-op so a
 * hot-reload or duplicated boot path can't stack intervals.
 */
export function startReleasePoller(): void {
  if (started) return;
  started = true;
  setTimeout(() => {
    cycle().catch((e) => console.warn("[release-poll] cycle error:", (e as Error).message));
    setInterval(() => {
      cycle().catch((e) => console.warn("[release-poll] cycle error:", (e as Error).message));
    }, POLL_INTERVAL_MS);
  }, INITIAL_DELAY_MS);
  console.log(
    `[release-poll] armed — first pass in ${INITIAL_DELAY_MS / 1000}s, then every ${
      POLL_INTERVAL_MS / HOUR
    }h (≤${BATCH_ARTISTS} artists/cycle, concurrency ${CONCURRENCY})`,
  );
}
