-- Add a `search_terms` column and populate mood-specific iTunes queries.
--
-- The old vibe auto-fill just ranked our whole catalogue by like count
-- with a broad language/genre filter, which for a Persian-heavy library
-- meant "Happy" returned sad Iranian ballads (the loudest signal our
-- likes have). Real mood curation needs mood-specific track sources, so
-- each vibe now carries a set of iTunes queries the /api/vibes/[slug]
-- handler uses to pull actual matching tracks.

ALTER TABLE "vibes" ADD COLUMN IF NOT EXISTS "search_terms" TEXT NOT NULL DEFAULT '';

UPDATE "vibes" SET search_terms = 'sad songs, heartbreak ballad, emotional acoustic' WHERE slug = 'sad';
UPDATE "vibes" SET search_terms = 'happy pop hits, feel good, upbeat feel good' WHERE slug = 'happy';
UPDATE "vibes" SET search_terms = 'dance party hits, edm club, dance floor' WHERE slug = 'party';
UPDATE "vibes" SET search_terms = 'focus instrumental, deep focus, study beats' WHERE slug = 'focus';
UPDATE "vibes" SET search_terms = 'late night r&b, midnight chill, night driving' WHERE slug = 'late-night';
UPDATE "vibes" SET search_terms = 'chill lofi, ambient relaxing, chillhop' WHERE slug = 'chill';
UPDATE "vibes" SET search_terms = 'persian pop, iranian music, farsi hits' WHERE slug = 'persian';
UPDATE "vibes" SET search_terms = 'top hits english, pop hits, top 40' WHERE slug = 'english';
UPDATE "vibes" SET search_terms = 'workout hip hop, gym motivation, high energy workout' WHERE slug = 'workout';
UPDATE "vibes" SET search_terms = 'weekend brunch, sunday morning acoustic, coffee shop' WHERE slug = 'weekend';
