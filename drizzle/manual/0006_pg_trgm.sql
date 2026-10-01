-- Trigram similarity for typo-tolerant search.
--
-- Without pg_trgm, our ILIKE '%norm%' catches exact substring matches but
-- misses everything else: a user typing "Wiknd" gets zero results even
-- though "Weeknd" is right there. pg_trgm's `%` operator (and its GIN
-- index) matches on a similarity score across n-grams, so single-letter
-- typos, transpositions, missing spaces and Persian/Arabic spelling
-- variance all still land on the right row.
--
-- Extension is bundled with every modern Postgres — CREATE IF NOT EXISTS
-- is a no-op when it's already there.

CREATE EXTENSION IF NOT EXISTS "pg_trgm";

-- GIN trigram indexes on the fields the search + suggest endpoints scan.
-- The expression matches the exact normalization those queries apply
-- (LOWER + TRANSLATE for Persian/Arabic char folding); Postgres uses the
-- index only when the WHERE expression matches the index expression
-- character-for-character, so keep these in sync with the query code.

CREATE INDEX IF NOT EXISTS "tracks_title_trgm_idx"
  ON "tracks"
  USING gin (LOWER(TRANSLATE(title, 'يىكةآؤإأئ', 'ییکهاواای')) gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "tracks_artist_trgm_idx"
  ON "tracks"
  USING gin (LOWER(TRANSLATE(artist, 'يىكةآؤإأئ', 'ییکهاواای')) gin_trgm_ops);

CREATE INDEX IF NOT EXISTS "playlists_name_trgm_idx"
  ON "playlists"
  USING gin (LOWER(TRANSLATE(name, 'يىكةآؤإأئ', 'ییکهاواای')) gin_trgm_ops);

-- Similarity threshold governs whether `%` returns a row. The default
-- (0.3) is calibrated for English long-form text; music titles are
-- shorter, so raise it slightly (0.25) to catch short-title typos without
-- turning "cat" into a match for every C-word. Applied per-session in the
-- query code — this SET here just documents the tuned value.
COMMENT ON EXTENSION "pg_trgm" IS 'Tandem: word_similarity threshold tuned at 0.25 in query code';
