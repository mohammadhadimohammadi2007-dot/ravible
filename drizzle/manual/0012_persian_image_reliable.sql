-- Persian vibe cover: the Wikimedia URL we picked never resolves for
-- reasons I still don't understand (thumb-cache path mismatch is my best
-- guess). picsum.photos always renders, its seed system lets us pin a
-- specific image so it stays visually stable across reloads, and it's on
-- the image-proxy whitelist already.
--
-- The cover is still routed through /api/image-proxy so first paint is
-- served from disk after the first fetch.

UPDATE "vibes"
SET image_url = 'https://picsum.photos/seed/persepolis-blue/1200/675'
WHERE slug = 'persian';
