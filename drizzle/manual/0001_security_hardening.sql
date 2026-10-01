-- Security hardening migration.
--
-- Apply with `npm run db:push` (drizzle diffs the schema and generates the
-- same DDL), or run this file directly against the database.

/* ── 1. Private-room invite codes ─────────────────────────────────────
   Private / friends-only rooms are no longer reachable by knowing the room
   id or slug alone. Every room carries an unguessable invite code; the
   invite link embeds it as `?invite=<code>`. Existing rooms get a freshly
   generated code so no old link keeps working by accident.               */

ALTER TABLE "rooms" ADD COLUMN IF NOT EXISTS "invite_code" varchar(64);

UPDATE "rooms"
SET "invite_code" = encode(gen_random_bytes(24), 'hex')
WHERE "invite_code" IS NULL;

ALTER TABLE "rooms" ALTER COLUMN "invite_code" SET NOT NULL;

/* ── 2. Atomic room capacity enforcement ──────────────────────────────
   The join path now counts members inside a SERIALIZABLE-ish transaction
   that locks the room row (SELECT ... FOR UPDATE). This index keeps that
   count cheap.                                                            */

CREATE INDEX IF NOT EXISTS "room_members_active_idx"
  ON "room_members" ("room_id")
  WHERE "left_at" IS NULL;

/* ── 3. One-time token consumption ────────────────────────────────────
   consumeToken() now does UPDATE ... WHERE consumed_at IS NULL RETURNING,
   so two concurrent requests can never both see the token as valid. The
   unique index on token_hash already exists; this partial index makes the
   conditional update an index lookup.                                     */

CREATE INDEX IF NOT EXISTS "verification_tokens_unconsumed_idx"
  ON "verification_tokens" ("token_hash")
  WHERE "consumed_at" IS NULL;

/* ── 4. Audit-log retention ───────────────────────────────────────────
   The janitor prunes rows older than AUDIT_RETENTION_DAYS. Index the
   sweep predicate.                                                        */

CREATE INDEX IF NOT EXISTS "audit_log_created_prune_idx"
  ON "audit_log" ("created_at");

/* ── 5. Queue position integrity ──────────────────────────────────────
   Queue mutations run inside a transaction that locks the room row, so
   two concurrent adds can't claim the same position. Enforce it at the
   storage layer too.                                                      */

CREATE UNIQUE INDEX IF NOT EXISTS "room_queue_room_position_uniq"
  ON "room_queue" ("room_id", "position");
