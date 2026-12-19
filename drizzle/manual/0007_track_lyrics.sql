-- Full-text-searchable lyrics per track.
--
-- Powers "find a track by a snippet of its lyrics" — the classic "I only
-- remember one line" case. Backfill script hits LRCLIB (which we already
-- render on the now-playing panel), stores the plain-text version here,
-- and Postgres builds a tsvector for FTS.
--
-- We use the `simple` FTS config on purpose: Postgres has no bundled
-- Persian stemmer, and applying an English stemmer to mixed Persian /
-- English catalogue would corrupt the vector for the (many) Persian
-- rows. `simple` just tokenizes and lowercases — good enough for lyric
-- snippets that people actually type.

CREATE TABLE IF NOT EXISTS "track_lyrics" (
  "track_id"     TEXT       PRIMARY KEY REFERENCES "tracks"("id") ON DELETE CASCADE,
  "lyrics_text"  TEXT       NOT NULL DEFAULT '',
  "source"       VARCHAR(32) NOT NULL DEFAULT '',
  "fetched_at"   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- Generated column so the vector stays in sync with the text
  -- automatically — no trigger to maintain.
  "lyrics_tsv"   tsvector   GENERATED ALWAYS AS (
    to_tsvector('simple', COALESCE("lyrics_text", ''))
  ) STORED
);

-- A schema created with db:push may already have the base table.
ALTER TABLE "track_lyrics" ADD COLUMN IF NOT EXISTS "lyrics_tsv" tsvector
  GENERATED ALWAYS AS (to_tsvector('simple', COALESCE("lyrics_text", ''))) STORED;

-- GIN index on the tsvector — the only reason this table exists.
CREATE INDEX IF NOT EXISTS "track_lyrics_tsv_idx"
  ON "track_lyrics"
  USING gin ("lyrics_tsv");

-- Also index the fetched_at so the backfill can skip rows already covered
-- within a reasonable freshness window.
CREATE INDEX IF NOT EXISTS "track_lyrics_fetched_idx"
  ON "track_lyrics" ("fetched_at");
