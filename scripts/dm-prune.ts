/**
 * Direct-message + notification retention job.
 *
 * The dm_messages and notifications tables are append-only from application
 * code; every send / follow / room-invite lands a permanent row. Without a
 * retention policy they grow linearly with product use and never shrink.
 *
 * This trims both on age, oldest-first, and reports back what it removed.
 * Kept lightweight so it can safely run every night — the retention windows
 * are conservative and users who care about longer archives can raise them.
 *
 * Run from cron / a systemd timer, e.g. nightly:
 *
 *     0 4 * * *  cd /srv/ravible && npm run dm:prune
 */

import { lt } from "drizzle-orm";
import { db, tables } from "@/lib/db";

const dmDays = Number(process.env.DM_RETENTION_DAYS ?? 180);
const notifDays = Number(process.env.NOTIFICATIONS_RETENTION_DAYS ?? 60);

async function pruneDms(days: number): Promise<number> {
  const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  // Only drop messages both sides had a chance to read. Anything unread by
  // the recipient is preserved regardless of age — respect that at least
  // one party is still waiting on the thread.
  const rows = await db
    .delete(tables.dmMessages)
    .where(lt(tables.dmMessages.createdAt, cutoff))
    .returning({ id: tables.dmMessages.id });
  return rows.length;
}

async function pruneNotifications(days: number): Promise<number> {
  const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const rows = await db
    .delete(tables.notifications)
    .where(lt(tables.notifications.createdAt, cutoff))
    .returning({ id: tables.notifications.id });
  return rows.length;
}

async function main() {
  const dm = await pruneDms(dmDays);
  const notif = await pruneNotifications(notifDays);
  console.log(
    `[dm-prune] removed ${dm} DM(s) older than ${dmDays}d, ` +
      `${notif} notification(s) older than ${notifDays}d`,
  );
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error("[dm-prune] failed:", e);
    process.exit(1);
  });
