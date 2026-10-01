-- Profile banners. Both columns are additive + nullable, so the running web
-- image (which never names them) keeps working until the new build ships.
-- Apply BEFORE deploying the web image that reads them.
--   banner_data  — base64 image data URL (uploaded banner), same convention
--                  as users.avatar_data but a wider crop.
--   banner_color — a named gradient preset key (see lib/banners.ts). Used
--                  when no image is uploaded. NULL falls back to a gradient
--                  seeded on the handle.
ALTER TABLE users ADD COLUMN IF NOT EXISTS banner_data TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS banner_color VARCHAR(32);
