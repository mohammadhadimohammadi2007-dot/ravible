-- Editorial mood / vibe collections.
--
-- Vibes are named buckets (Sad, Happy, Party, Focus, Late-Night, Study)
-- with optional filters (language, day-of-week, genre). Each vibe pulls
-- its track list from the catalogue at read time based on:
--   • language tags on the tracks (heuristic — Persian/English)
--   • genre matches
--   • curator overrides (a track can be explicitly pinned to a vibe)
--
-- The vibes themselves are seeded editorially; users don't create them.
-- Pinning is admin-only for now.

CREATE TABLE IF NOT EXISTS "vibes" (
  "slug"        VARCHAR(64)  PRIMARY KEY,
  "title"       VARCHAR(120) NOT NULL,
  "subtitle"    VARCHAR(200) NOT NULL DEFAULT '',
  -- Emoji or short symbol shown on the tile.
  "icon"        VARCHAR(16)  NOT NULL DEFAULT '',
  -- Tailwind gradient tokens (e.g. 'from-[#4F32C7] to-[#7C5CFF]') so the
  -- UI renders each vibe as a coloured tile like the existing Browse row.
  "gradient"    VARCHAR(128) NOT NULL DEFAULT '',
  -- Optional filters. Any subset can be null.
  "language"    VARCHAR(24),
  "genre_like"  VARCHAR(120),
  -- Rough BPM / energy hints for the query builder. 0 = ignore.
  "min_energy"  INTEGER      NOT NULL DEFAULT 0,
  "max_energy"  INTEGER      NOT NULL DEFAULT 0,
  -- Sort order on the vibes page. Lower first.
  "position"    INTEGER      NOT NULL DEFAULT 100,
  "visibility"  VARCHAR(16)  NOT NULL DEFAULT 'public',
  "created_at"  TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS "vibes_position_idx"
  ON "vibes" ("position", "slug");

-- Explicit pinning: an editor can add a specific track to a vibe outside
-- of what the automatic query would return. Also lets us DROP a track
-- from a vibe by pinning it with pin_kind='exclude'.
CREATE TABLE IF NOT EXISTS "vibe_pins" (
  "vibe_slug"   VARCHAR(64) NOT NULL REFERENCES "vibes"("slug") ON DELETE CASCADE,
  "track_id"    TEXT        NOT NULL REFERENCES "tracks"("id") ON DELETE CASCADE,
  "pin_kind"    VARCHAR(16) NOT NULL DEFAULT 'include', -- 'include' | 'exclude'
  "position"    INTEGER     NOT NULL DEFAULT 100,
  "added_at"    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY ("vibe_slug", "track_id")
);

-- Seed a starter set. Editors can add/edit rows via the admin panel later.
INSERT INTO "vibes" (slug, title, subtitle, icon, gradient, language, genre_like, position)
VALUES
  ('sad',       'غمگین',         'برای وقتایی که یکم دلت گرفته',       '🌧️', 'from-[#312E81] to-[#4F32C7]', NULL,      NULL,           10),
  ('happy',     'شاد',            'انرژی بدون توقف',                    '☀️', 'from-[#EC4899] to-[#F59E0B]', NULL,      NULL,           20),
  ('party',     'پارتی',          'برای دورهمی و رقص',                   '🎉', 'from-[#7C5CFF] to-[#EC4899]', NULL,      'dance|pop',    30),
  ('focus',     'تمرکز',          'برای درس، کار، کد زدن',              '🎯', 'from-[#0EA5E9] to-[#4F32C7]', NULL,      'instrumental|classical|electronic', 40),
  ('late-night','شب بیداری',      'برای دیرهای بی‌خواب',                '🌙', 'from-[#0F172A] to-[#4F32C7]', NULL,      NULL,           50),
  ('chill',     'آروم',           'صدای بارون و کاغذ',                   '🌊', 'from-[#0EA5E9] to-[#0F766E]', NULL,      'chill|ambient',60),
  ('persian',   'فارسی',          'بهترین‌های موسیقی فارسی',            '🇮🇷', 'from-[#EC4899] to-[#7C5CFF]', 'fa',      NULL,           70),
  ('english',   'انگلیسی',        'پاپ و راک روز',                       '🌐', 'from-[#4F32C7] to-[#0EA5E9]', 'en',      NULL,           80),
  ('workout',   'ورزش',           'گیر نکن، ادامه بده',                   '💪', 'from-[#DC2626] to-[#F59E0B]', NULL,      'hip-hop|dance|rock', 90),
  ('weekend',   'آخر هفته',       'برای جمعه صبح',                       '☕', 'from-[#F59E0B] to-[#EC4899]', NULL,      NULL,          100)
ON CONFLICT (slug) DO NOTHING;
