/**
 * One-time migration: the old catalogue awarded every alpha user a "founder"
 * badge. We split that into two concepts — "early" (auto, first-N cohort)
 * and "founder" (manual, actual team). This script rewrites every user's
 * badges array: `founder` → `early`. Idempotent — safe to run twice.
 *
 * After running, re-grant `founder` to your own account manually:
 *   npm run badges:grant -- <handle> founder
 * (or via psql: UPDATE users SET badges = badges || '["founder"]'::jsonb
 *  WHERE handle = 'calix.am';)
 *
 * Run: tsx --env-file=.env.local scripts/migrate-badges.ts
 *      (in production: tsx --env-file=.env.production scripts/migrate-badges.ts)
 */
import { db, tables } from "@/lib/db";
import { sql } from "drizzle-orm";

async function main() {
  const before = await db.execute<{ count: number }>(
    sql`SELECT COUNT(*)::int AS count FROM ${tables.users}
        WHERE badges @> '["founder"]'::jsonb`,
  );
  const affected = before[0]?.count ?? 0;
  console.log(`[migrate-badges] users with 'founder' badge: ${affected}`);

  if (affected === 0) {
    console.log("[migrate-badges] nothing to do.");
    process.exit(0);
  }

  // Replace 'founder' with 'early' inside the jsonb array, preserving order
  // and any other badges. Dedupe in case an account somehow already had both.
  await db.execute(sql`
    UPDATE ${tables.users}
    SET badges = (
      SELECT jsonb_agg(DISTINCT elem)
      FROM jsonb_array_elements(
        (
          SELECT jsonb_agg(
            CASE WHEN value = '"founder"'::jsonb THEN '"early"'::jsonb ELSE value END
          )
          FROM jsonb_array_elements(badges) AS value
        )
      ) AS elem
    )
    WHERE badges @> '["founder"]'::jsonb;
  `);

  const after = await db.execute<{ count: number }>(
    sql`SELECT COUNT(*)::int AS count FROM ${tables.users}
        WHERE badges @> '["early"]'::jsonb`,
  );
  console.log(`[migrate-badges] users now holding 'early': ${after[0]?.count ?? 0}`);
  console.log("[migrate-badges] done.");
  process.exit(0);
}

main().catch((e) => {
  console.error("[migrate-badges] failed:", e);
  process.exit(1);
});
