-- Telegram bot support:
--   1. tracks.uploader_id / size_bytes — set on "user" source rows only
--   2. telegram_links — one row per bound account (site user ↔ tg user)
--
-- Files themselves live on the audio_cache volume at
-- /data/audio-cache/user-uploads/<sha256>.<ext>; not stored in the DB.

ALTER TABLE "tracks"
  ADD COLUMN IF NOT EXISTS "uploader_id" text
    REFERENCES "users"("id") ON DELETE CASCADE;

ALTER TABLE "tracks"
  ADD COLUMN IF NOT EXISTS "size_bytes" integer;

CREATE INDEX IF NOT EXISTS "tracks_uploader_idx"
  ON "tracks" ("uploader_id");

CREATE TABLE IF NOT EXISTS "telegram_links" (
  "user_id" text PRIMARY KEY REFERENCES "users"("id") ON DELETE CASCADE,
  "tg_id" text NOT NULL,
  "tg_username" varchar(64),
  "tg_first_name" varchar(128),
  "linked_at" timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS "telegram_links_tg_idx"
  ON "telegram_links" ("tg_id");
