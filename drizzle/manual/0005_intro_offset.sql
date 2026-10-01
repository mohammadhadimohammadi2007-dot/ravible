-- Leading-silence offset for the resolved YouTube upload.
--
-- Some YouTube uploads (especially fan re-uploads or music videos) have a
-- black-frame / silent intro before the actual audio starts. The client's
-- preview-first playback (play iTunes 30 s preview, then swap to the real
-- stream at second 30) assumes both start at the same audio position, so
-- an intro pad on the stream side makes the swap drop into a silent gap.
--
-- Detection is a one-shot ffmpeg silencedetect run: fetch first ~500 KB of
-- the stream URL, look for silence_start:0 followed by silence_end:N.
-- We store N in ms so ints stay small and the client can add it verbatim
-- to the swap seek position (30 + N/1000).
--
-- Nullable means "not detected yet". 0 means "detected, no silence".

ALTER TABLE "track_matches"
  ADD COLUMN IF NOT EXISTS "intro_offset_ms" INTEGER;
