/**
 * Audit-log retention job.
 *
 * The audit table is append-only and had no retention policy, so any endpoint
 * that writes an audit row (failed logins, room joins, …) doubled as a way to
 * grow the database without bound. This trims it on two axes:
 *
 *   - age  — rows older than AUDIT_RETENTION_DAYS (default 90) are removed
 *   - size — anything beyond AUDIT_MAX_ROWS (default 1,000,000) is removed
 *            oldest-first, which is what actually bounds a flood
 *
 * Run it from cron / a systemd timer, e.g. nightly:
 *
 *     0 4 * * *  cd /srv/ravible && npm run audit:prune
 */

import { pruneAuditLog, capAuditLog } from "@/lib/audit";

const days = Number(process.env.AUDIT_RETENTION_DAYS ?? 90);
const maxRows = Number(process.env.AUDIT_MAX_ROWS ?? 1_000_000);

async function main() {
  const byAge = await pruneAuditLog(days);
  const bySize = await capAuditLog(maxRows);
  console.log(
    `[audit-prune] removed ${byAge} row(s) older than ${days}d, ` +
      `${bySize} row(s) over the ${maxRows.toLocaleString()}-row ceiling`,
  );
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error("[audit-prune] failed:", e);
    process.exit(1);
  });
