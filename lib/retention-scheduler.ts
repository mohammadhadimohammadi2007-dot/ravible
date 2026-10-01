import { pruneAuditLog, capAuditLog } from "@/lib/audit";
import { db, tables } from "@/lib/db";
import { lt } from "drizzle-orm";

/**
 * In-process retention scheduler.
 *
 * The `scripts/audit-prune.ts` and `scripts/dm-prune.ts` jobs also run
 * as one-off CLI entry points for external cron / systemd timers — but
 * a stock deploy shouldn't require setting those up before day one, and
 * both jobs are so cheap (a couple of DELETEs against indexed columns)
 * that running them in-process on a coarse interval is fine.
 *
 * Called once at boot from `scripts/socket-server.ts`. Uses a single
 * long interval instead of a cron library so there's nothing to install
 * — the socket process is always up, so `setInterval` is the schedule.
 *
 * Every sweep is logged; failures are caught and logged but never
 * propagate, so a transient DB error can't crash the socket layer.
 */

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const AUDIT_DAYS = Number(process.env.AUDIT_RETENTION_DAYS ?? 90);
const AUDIT_MAX_ROWS = Number(process.env.AUDIT_MAX_ROWS ?? 1_000_000);
const DM_DAYS = Number(process.env.DM_RETENTION_DAYS ?? 180);
const NOTIF_DAYS = Number(process.env.NOTIFICATIONS_RETENTION_DAYS ?? 60);

// Sweep every 12 h. Frequent enough that a busy day never lets the tables
// balloon, sparse enough that the extra DB pressure is negligible.
const SWEEP_INTERVAL_MS = 12 * HOUR;
// Wait a minute after boot so the app is fully up before doing bookkeeping.
const INITIAL_DELAY_MS = 60_000;

async function sweep() {
  try {
    const byAge = await pruneAuditLog(AUDIT_DAYS);
    const bySize = await capAuditLog(AUDIT_MAX_ROWS);
    if (byAge || bySize) {
      console.log(
        `[retention] audit: -${byAge} (age > ${AUDIT_DAYS}d), -${bySize} (cap ${AUDIT_MAX_ROWS.toLocaleString()})`,
      );
    }
  } catch (e) {
    console.error("[retention] audit sweep failed:", (e as Error).message);
  }

  try {
    const cutoff = new Date(Date.now() - DM_DAYS * DAY);
    const rows = await db
      .delete(tables.dmMessages)
      .where(lt(tables.dmMessages.createdAt, cutoff))
      .returning({ id: tables.dmMessages.id });
    if (rows.length) console.log(`[retention] dm: -${rows.length} (age > ${DM_DAYS}d)`);
  } catch (e) {
    console.error("[retention] dm sweep failed:", (e as Error).message);
  }

  try {
    const cutoff = new Date(Date.now() - NOTIF_DAYS * DAY);
    const rows = await db
      .delete(tables.notifications)
      .where(lt(tables.notifications.createdAt, cutoff))
      .returning({ id: tables.notifications.id });
    if (rows.length) console.log(`[retention] notif: -${rows.length} (age > ${NOTIF_DAYS}d)`);
  } catch (e) {
    console.error("[retention] notif sweep failed:", (e as Error).message);
  }
}

let started = false;

/**
 * Start the in-process retention sweeps. Idempotent — a second call is
 * a no-op, so a hot-reload or a duplicated boot path doesn't stack
 * intervals on top of each other.
 */
export function startRetentionScheduler() {
  if (started) return;
  started = true;
  setTimeout(() => {
    sweep().catch(() => {});
    setInterval(() => {
      sweep().catch(() => {});
    }, SWEEP_INTERVAL_MS);
  }, INITIAL_DELAY_MS);
  console.log(
    `[retention] scheduler armed — first sweep in ${INITIAL_DELAY_MS / 1000}s, then every ${SWEEP_INTERVAL_MS / HOUR}h`,
  );
}
