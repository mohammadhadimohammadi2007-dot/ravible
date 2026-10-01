-- Per-user playback resume state.
--
-- Powers "continue where you left off across sessions": a signed-in
-- listener who closes the tab, opens it on another device, or comes back
-- an hour later sees the last-playing track cued up at the position they
-- were at, ready to press play.
--
-- Design:
--   • ONE row per user (upsert). Old bookmarks aren't kept — a modern
--     listener wouldn't scroll a history of "where I stopped last week"
--     UI, and keeping only the latest keeps the table trivially small.
--   • track_data is a JSONB snapshot of the whole Song object so the
--     client can rebuild UI without needing to re-fetch iTunes / stream
--     metadata. If the source disappears later we still know what to
--     name-and-render (though playback obviously requires a live URL).

CREATE TABLE IF NOT EXISTS "user_playback_state" (
  "user_id"      TEXT       PRIMARY KEY REFERENCES "users"("id") ON DELETE CASCADE,
  "track_id"     TEXT       NOT NULL,
  "track_data"   JSONB      NOT NULL,
  "progress_sec" INTEGER    NOT NULL DEFAULT 0,
  "updated_at"   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS "user_playback_state_updated_idx"
  ON "user_playback_state" ("updated_at");
