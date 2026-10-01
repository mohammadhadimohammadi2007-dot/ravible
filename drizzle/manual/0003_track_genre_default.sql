-- Remove the placeholder default on `tracks.genre`.
--
-- Apply with `npm run db:push` (drizzle diffs the schema and generates the
-- same DDL), or run this file directly against the database.

/* ── The problem ──────────────────────────────────────────────────────
   `genre` defaulted to the literal 'Search'. That is not a genre; it was a
   note about where the row came from, and it went straight to the listener:
   SongCard renders the genre as a chip on every desktop row, so a library
   full of real music displayed a tag reading "Search". The artist and album
   pages had their own hard-coded versions of the same mistake ('Search' and
   'Album'), which are now gone from the code.

   The stored data showed the habit was wider than the default. Of ~367 rows,
   306 carried a source marker where a genre belongs:

       Spotify    276    written by the playlist importer
       Search      16    the column default
       Suggested   10    written by the recommendation shelves
       Radio        3    written by the station rows
       Music        1    an iTunes catch-all that says nothing

   Real genres — Farsi, Worldwide, Pop, Alternative, Hip-Hop/Rap, Indie Rock,
   Lounge, Hard Rock, Dance — are left exactly as they are.

   NULL is the honest default: we frequently do not know the genre, and a
   column that says so lets the UI decide what to show. The column is already
   nullable, so nothing else has to change.                               */

-- 1. New rows no longer inherit a placeholder.
ALTER TABLE "tracks" ALTER COLUMN "genre" DROP DEFAULT;

-- 2. Existing rows carrying the placeholders are set back to "unknown".
--    Matched case-insensitively and trimmed: the same values were written by
--    several code paths over time, not all of them identically.
UPDATE "tracks"
SET "genre" = NULL
WHERE "genre" IS NOT NULL
  AND lower(btrim("genre")) IN (
    'search', 'album', 'spotify', 'suggested', 'radio',
    'music', 'unknown', 'other', 'single'
  );
