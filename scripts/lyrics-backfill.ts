/**
 * Populate track_lyrics from LRCLIB.
 *
 * The now-playing panel already fetches lyrics live per play; this script
 * writes them to Postgres so search can find tracks by a lyric snippet
 * without depending on LRCLIB availability at query time.
 *
 * Run:
 *     npm run lyrics:backfill                     # every unfetched row
 *     DRY_RUN=1 npm run lyrics:backfill           # log without writing
 *     LIMIT=50 npm run lyrics:backfill            # first N rows
 *     REFRESH=30 npm run lyrics:backfill          # also retry rows older than N days
 *     GAP_MS=800 npm run lyrics:backfill          # pace between LRCLIB calls
 */

import { sql } from "drizzle-orm";
import { db, tables } from "@/lib/db";

const DRY_RUN = process.env.DRY_RUN === "1";
const LIMIT = Number(process.env.LIMIT ?? 0) || null;
const REFRESH_DAYS = Number(process.env.REFRESH ?? 0) || 0;
const GAP_MS = Number(process.env.GAP_MS ?? 800);

type Row = {
  id: string;
  title: string;
  artist: string;
  album: string | null;
  duration_ms: number;
};

async function pickTargets(): Promise<Row[]> {
  const rows = await db.execute<Row>(sql`
    SELECT t.id, t.title, t.artist, t.album, t.duration_ms
    FROM ${tables.tracks} t
    LEFT JOIN ${tables.trackLyrics} l ON l.track_id = t.id
    WHERE l.track_id IS NULL
       ${REFRESH_DAYS > 0 ? sql`OR l.fetched_at < NOW() - (${REFRESH_DAYS} * INTERVAL '1 day')` : sql``}
    ORDER BY t.created_at DESC
    ${LIMIT ? sql`LIMIT ${LIMIT}` : sql``}
  `);
  return rows;
}

/**
 * Ask LRCLIB for lyrics matching (artist, title, album, duration).
 * Returns plain text (their `plainLyrics` field). Empty string is a
 * legitimate "not found" — we still write the row so we don't retry
 * every scan.
 */
async function fetchLrclib(row: Row): Promise<{ text: string; source: string }> {
  const params = new URLSearchParams({
    artist_name: row.artist,
    track_name: row.title,
  });
  if (row.album) params.set("album_name", row.album);
  if (row.duration_ms) params.set("duration", String(Math.round(row.duration_ms / 1000)));
  const url = `https://lrclib.net/api/get?${params.toString()}`;
  try {
    const res = await fetch(url, {
      signal: AbortSignal.timeout(4_000),
      headers: {
        "User-Agent": "Ravible/1.0 (https://calixam.ir)",
        Accept: "application/json",
      },
    });
    if (res.status === 404) return { text: "", source: "lrclib:notfound" };
    if (!res.ok) return { text: "", source: `lrclib:http_${res.status}` };
    const body = (await res.json()) as { plainLyrics?: string; syncedLyrics?: string };
    const text = (body.plainLyrics ?? "").trim();
    if (!text) return { text: "", source: "lrclib:empty" };
    return { text, source: "lrclib" };
  } catch (e) {
    return { text: "", source: `lrclib:error:${(e as Error).message.slice(0, 30)}` };
  }
}

async function upsert(trackId: string, text: string, source: string) {
  if (DRY_RUN) return;
  await db.execute(sql`
    INSERT INTO ${tables.trackLyrics} (track_id, lyrics_text, source, fetched_at)
    VALUES (${trackId}, ${text}, ${source}, NOW())
    ON CONFLICT (track_id) DO UPDATE SET
      lyrics_text = EXCLUDED.lyrics_text,
      source = EXCLUDED.source,
      fetched_at = EXCLUDED.fetched_at
  `);
}

async function main() {
  const rows = await pickTargets();
  console.log(
    `[lyrics-backfill] ${rows.length} row(s) to process` +
      (DRY_RUN ? " (dry run — no writes)" : "") +
      ` — pacing ${GAP_MS}ms`,
  );
  let hit = 0;
  let miss = 0;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    process.stdout.write(`[${i + 1}/${rows.length}] ${r.title} — ${r.artist}\n`);
    const { text, source } = await fetchLrclib(r);
    if (text) {
      hit++;
      console.log(`  ✓ ${text.length} chars (${source})`);
    } else {
      miss++;
      console.log(`  · miss (${source})`);
    }
    await upsert(r.id, text, source);
    if (i + 1 < rows.length) await new Promise((r) => setTimeout(r, GAP_MS));
  }
  console.log(`\n[lyrics-backfill] done — hit=${hit} miss=${miss}`);
  process.exit(0);
}

main().catch((e) => {
  console.error("[lyrics-backfill] fatal:", e);
  process.exit(1);
});
