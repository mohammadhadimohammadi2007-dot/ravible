-- Cafés: a room can now be a real-world venue. Additive + defaulted, so the
-- running code (which never names these columns) keeps working until the
-- new build ships. Apply BEFORE deploying the web image that reads them.
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS kind VARCHAR(16) NOT NULL DEFAULT 'room';
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS location VARCHAR(80);
CREATE INDEX IF NOT EXISTS rooms_kind_idx ON rooms (kind);
