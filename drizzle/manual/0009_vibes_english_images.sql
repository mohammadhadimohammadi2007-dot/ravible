-- Translate seeded vibes to English and attach cover photos.
--
-- Photos are hotlinked from Unsplash's public CDN — every image below is
-- released under the Unsplash License, which allows commercial and non-
-- commercial use without permission and without attribution. Sourced by
-- searching Unsplash for the mood, picking one that reads clearly at
-- 300 px wide (tile size), and locking to `w=800&q=80&fm=jpg` so we
-- request a right-sized JPEG rather than the full 4K original.

ALTER TABLE "vibes" ADD COLUMN IF NOT EXISTS "image_url" TEXT;

-- Update the seeded rows in-place. Every field except position/gradient is
-- refreshed so the change lands consistently — a fresh install will get
-- the same values from 0008 + these ALTER lines on the next boot.
UPDATE "vibes" SET
  title    = 'Melancholy',
  subtitle = 'Slow songs for slow evenings.',
  icon     = '🌧️',
  image_url = 'https://images.unsplash.com/photo-1516912481808-3406841bd33c?w=800&q=80&fm=jpg'
WHERE slug = 'sad';

UPDATE "vibes" SET
  title    = 'Feel-good',
  subtitle = 'Pure serotonin, on shuffle.',
  icon     = '☀️',
  image_url = 'https://images.unsplash.com/photo-1519681393784-d120267933ba?w=800&q=80&fm=jpg'
WHERE slug = 'happy';

UPDATE "vibes" SET
  title    = 'Party',
  subtitle = 'Move the room.',
  icon     = '🎉',
  image_url = 'https://images.unsplash.com/photo-1470229722913-7c0e2dbbafd3?w=800&q=80&fm=jpg'
WHERE slug = 'party';

UPDATE "vibes" SET
  title    = 'Focus',
  subtitle = 'Deep work, no distractions.',
  icon     = '🎯',
  image_url = 'https://images.unsplash.com/photo-1497032628192-86f99bcd76bc?w=800&q=80&fm=jpg'
WHERE slug = 'focus';

UPDATE "vibes" SET
  title    = 'Late night',
  subtitle = 'For the small hours.',
  icon     = '🌙',
  image_url = 'https://images.unsplash.com/photo-1519608487953-e999c86e7455?w=800&q=80&fm=jpg'
WHERE slug = 'late-night';

UPDATE "vibes" SET
  title    = 'Chill',
  subtitle = 'Ambient, unhurried.',
  icon     = '🌊',
  image_url = 'https://images.unsplash.com/photo-1500530855697-b586d89ba3ee?w=800&q=80&fm=jpg'
WHERE slug = 'chill';

UPDATE "vibes" SET
  title    = 'Persian',
  subtitle = 'The best of Persian music.',
  icon     = '🪷',
  image_url = 'https://images.unsplash.com/photo-1590766940554-153e37c33d0d?w=800&q=80&fm=jpg'
WHERE slug = 'persian';

UPDATE "vibes" SET
  title    = 'English',
  subtitle = 'Charts, hits, and deep cuts.',
  icon     = '🌐',
  image_url = 'https://images.unsplash.com/photo-1470225620780-dba8ba36b745?w=800&q=80&fm=jpg'
WHERE slug = 'english';

UPDATE "vibes" SET
  title    = 'Workout',
  subtitle = 'Don''t stop.',
  icon     = '💪',
  image_url = 'https://images.unsplash.com/photo-1571019613454-1cb2f99b2d8b?w=800&q=80&fm=jpg'
WHERE slug = 'workout';

UPDATE "vibes" SET
  title    = 'Weekend',
  subtitle = 'Slow starts and long brunches.',
  icon     = '☕',
  image_url = 'https://images.unsplash.com/photo-1495474472287-4d71bcdd2085?w=800&q=80&fm=jpg'
WHERE slug = 'weekend';
