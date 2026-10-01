-- Fix the Persian vibe: the Unsplash photo ID we picked doesn't resolve
-- (the tile has been rendering as a gradient-only card), and the search
-- terms were biased toward modern pop, which returned Ed Sheeran-style
-- "world music" fusion tracks instead of Persian classics.
--
-- New image: Wikimedia Commons has a well-known photo of the Sheikh
-- Lotfollah Mosque in Isfahan under a permissive license — it always
-- resolves and matches the vibe.
--
-- New search terms: aimed at the classical / golden-age Persian pop
-- artists (Ebi, Dariush, Googoosh, Moein, Hayedeh, Shohreh, Vigen,
-- Marzieh, Delkash, Farhad, Sattar, Aref) whose catalogues iTunes
-- actually indexes. Each name is its own search term so iTunes returns
-- their canonical hits rather than muddled "persian pop" fusion picks.

UPDATE "vibes"
SET
  image_url = 'https://upload.wikimedia.org/wikipedia/commons/thumb/9/9d/Ceiling_of_Sheikh_Lotfollah_Mosque_Isfahan.jpg/1024px-Ceiling_of_Sheikh_Lotfollah_Mosque_Isfahan.jpg',
  search_terms = 'Ebi persian, Dariush persian, Googoosh, Moein persian, Hayedeh, Shohreh persian, Vigen persian, Marzieh persian, Sattar persian, Aref persian, Farhad Mehrad'
WHERE slug = 'persian';
