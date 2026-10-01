import { sql } from "drizzle-orm";
import { db, tables } from "@/lib/db";

/**
 * Room janitor.
 *
 * A room is "stale" when nobody is currently in it AND the room has not been
 * touched (updated / re-joined) in the last STALE_AFTER_MS. Cleanup deletes
 * both the room row and its room_members rows via the FK cascade.
 *
 * Called from two places:
 *   1. Periodic timer in the socket server (single running instance).
 *   2. Best-effort throttled call on GET /api/rooms so cleanup still happens
 *      when the socket server isn't running (e.g. plain `next dev`).
 */

const STALE_AFTER_MS = 20 * 60 * 1000; // 20 minutes

let lastRunAt = 0;
const MIN_INTERVAL_MS = 60 * 1000; // don't sweep more than once a minute

export async function cleanupStaleRooms(force = false): Promise<number> {
  const now = Date.now();
  if (!force && now - lastRunAt < MIN_INTERVAL_MS) return 0;
  lastRunAt = now;

  // postgres-js's raw tag rejects Date in template positions on some setups
  // ("Received an instance of Date") — pass an ISO string and cast in SQL.
  const cutoffIso = new Date(now - STALE_AFTER_MS).toISOString();
  try {
    // Delete rooms where no member row has leftAt IS NULL AND the room hasn't
    // been touched since cutoff.
    const result = await db.execute<{ deleted: number }>(sql`
      WITH stale AS (
        SELECT r.id
        FROM ${tables.rooms} r
        LEFT JOIN ${tables.roomMembers} m ON m.room_id = r.id AND m.left_at IS NULL
        WHERE m.room_id IS NULL
          AND r.updated_at < ${cutoffIso}::timestamptz
      )
      DELETE FROM ${tables.rooms}
      WHERE id IN (SELECT id FROM stale)
      RETURNING id
    `);
    const rows = (result as unknown as { rows?: unknown[] }).rows ?? (result as unknown as unknown[]);
    const count = Array.isArray(rows) ? rows.length : 0;
    if (count > 0) console.log(`[room-janitor] deleted ${count} stale rooms`);
    return count;
  } catch (e) {
    console.warn("[room-janitor] sweep failed:", (e as Error).message);
    return 0;
  }
}
