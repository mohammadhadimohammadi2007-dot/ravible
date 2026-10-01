-- Playlist follows: a user subscribes to someone else's public playlist so
-- it renders in their sidebar and library alongside their own. Composite
-- PK makes duplicate POSTs a no-op; cascades match the schema (deleting
-- the owner or the playlist cleans up the follow rows for free).

CREATE TABLE IF NOT EXISTS "playlist_follows" (
  "user_id" text NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
  "playlist_id" text NOT NULL REFERENCES "playlists"("id") ON DELETE CASCADE,
  "followed_at" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("user_id", "playlist_id")
);

CREATE INDEX IF NOT EXISTS "playlist_follows_playlist_idx"
  ON "playlist_follows" ("playlist_id");
