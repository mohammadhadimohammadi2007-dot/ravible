-- Persistent L2 cache for the candidate-matching layer.
--
-- Before this table, matches lived only in Redis under `tandem:match:<trackId>`
-- with a 7-day TTL. That meant every deploy (and every Redis restart) wiped
-- the whole catalogue and turned the next play of every song into a cold
-- repeated provider lookup — the exact cost the match cache was supposed to
-- eliminate. Postgres backs the same data so warm resolves survive restarts.
--
-- Redis stays as the L1 hot cache. On a Redis miss we probe Postgres; on hit
-- we promote back into Redis. On write we go through both.

CREATE TABLE IF NOT EXISTS "track_matches" (
  "track_id"          VARCHAR(80)  PRIMARY KEY,
  "video_id"          VARCHAR(32)  NOT NULL,
  "source"            VARCHAR(32)  NOT NULL,
  "title"             VARCHAR(200) NOT NULL DEFAULT '',
  "channel"           VARCHAR(160) NOT NULL DEFAULT '',
  "duration_sec"      INTEGER,
  -- Score is 0..1 in the app; stored as an INT * 100 so we can range-query
  -- it without a floating column type. `0.87` in code, `87` in the row.
  "match_score_x100"  INTEGER      NOT NULL DEFAULT 0,
  "resolved_at"       TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  "updated_at"        TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

-- Reverse lookup: "which trackIds resolved to this video?" powers the report
-- flow (a videoId flagged bad wants to drop every trackId that mapped to it)
-- and the backfill script's dedup check.
CREATE INDEX IF NOT EXISTS "track_matches_video_idx" ON "track_matches" ("video_id");
