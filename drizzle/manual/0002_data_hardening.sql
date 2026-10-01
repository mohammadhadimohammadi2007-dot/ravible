-- Data-integrity hardening migration.
--
-- Apply with `npm run db:push` (drizzle diffs the schema and generates the
-- same DDL), or run this file directly against the database.

/* ── 1. Enforce preferred_quality domain in the DB ────────────────────
   The API's Zod schema already rejects anything outside {low, high, auto},
   but a DB-level CHECK means the guarantee survives bad migrations, a
   manual SQL fix in prod, or any future admin surface. Wrap the ADD in a
   guard so re-running is safe.                                          */

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'users_preferred_quality_check'
  ) THEN
    ALTER TABLE "users"
      ADD CONSTRAINT "users_preferred_quality_check"
      CHECK ("preferred_quality" IN ('low', 'high', 'auto'));
  END IF;
END$$;

/* ── 2. DM retention index ────────────────────────────────────────────
   scripts/dm-prune.ts sweeps direct messages older than DM_RETENTION_DAYS.
   Index the sweep predicate so the delete stays a single-lookup pass
   instead of a full-table scan as the table grows.                       */

CREATE INDEX IF NOT EXISTS "dm_messages_created_prune_idx"
  ON "dm_messages" ("created_at");

/* ── 3. Notifications retention index ─────────────────────────────────
   Same treatment for `notifications` — the janitor also trims older
   notification rows (see scripts/dm-prune.ts, which does both in one pass).*/

CREATE INDEX IF NOT EXISTS "notifications_created_prune_idx"
  ON "notifications" ("created_at");
