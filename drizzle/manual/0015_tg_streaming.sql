-- Second-pass Telegram bot support: we no longer download the file to
-- disk when a user forwards a track to @AudioAXbot. Instead, we store
-- the Telegram file_id (in tracks.source_uri, with source='tg') and
-- resolve it to a fresh CDN URL on every playback via /api/tg-stream.
--
-- tg_unique_id is Telegram's content-addressed handle: it stays the
-- same when the same file is re-sent, so we can dedupe per uploader.

ALTER TABLE "tracks"
  ADD COLUMN IF NOT EXISTS "tg_unique_id" varchar(64);

CREATE INDEX IF NOT EXISTS "tracks_tg_unique_idx"
  ON "tracks" ("uploader_id", "tg_unique_id");
