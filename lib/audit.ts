import { lt, sql } from "drizzle-orm";
import { db, tables } from "@/lib/db";

export type AuditAction =
  | "auth.register"
  | "auth.register.rejected_capacity"
  | "auth.login.success"
  | "auth.login.failed"
  | "auth.login.locked"
  | "auth.login.unverified"
  | "auth.logout"
  | "auth.email.verified"
  | "auth.email.resend"
  | "auth.password.reset.requested"
  | "auth.password.reset.completed"
  | "auth.mfa.enabled"
  | "auth.mfa.disabled"
  | "auth.google.login"
  | "auth.google.register"
  | "auth.google.linked"
  | "auth.google.failed"
  | "user.profile.updated"
  | "user.preferences.updated"
  | "room.created"
  | "room.deleted"
  | "room.updated"
  | "room.joined"
  | "room.left"
  | "room.member.kicked"
  | "playlist.created"
  | "playlist.updated"
  | "playlist.deleted"
  | "playlist.imported"
  | "playlist.followed"
  | "playlist.unfollowed"
  | "auth.telegram.webapp"
  | "auth.telegram.register"
  | "auth.telegram.login"
  | "auth.telegram.linked";

/**
 * Actions whose failure to record is itself a security-relevant event. If the
 * DB insert fails for one of these we escalate — a swallowed
 * `auth.login.failed` erases the very footprint an alerting rule keys off.
 */
const CRITICAL_ACTIONS: ReadonlySet<AuditAction> = new Set([
  "auth.login.failed",
  "auth.login.locked",
  "auth.password.reset.completed",
  "auth.password.reset.requested",
  "auth.mfa.enabled",
  "auth.mfa.disabled",
  "auth.register.rejected_capacity",
]);

export async function audit(
  action: AuditAction,
  opts: {
    userId?: string | null;
    ip?: string | null;
    userAgent?: string | null;
    metadata?: Record<string, unknown>;
  } = {},
) {
  try {
    await db.insert(tables.auditLog).values({
      action,
      userId: opts.userId ?? null,
      ip: opts.ip ?? null,
      userAgent: opts.userAgent ?? null,
      metadata: opts.metadata ?? null,
    });
  } catch (e) {
    // `console.error` on a critical action so the failure lands in ERROR-level
    // log aggregation instead of being swallowed as a `warn`. The request
    // still completes — dropping audit rows must not take the site down — but
    // an operator can wire an alert on this log line.
    const level = CRITICAL_ACTIONS.has(action) ? console.error : console.warn;
    level("[audit] insert failed:", action, (e as Error).message);
  }
}

/**
 * Retention policy. Rows older than `days` days are deleted; a UI that needs
 * long-term history should copy rows off to cold storage first. Default keeps
 * ~3 months, which is enough for incident triage but short enough that the
 * table doesn't grow unbounded.
 *
 * Kept as a separate exported function so `scripts/audit-prune.ts` (or a
 * cron / systemd timer) can call it without importing the whole app.
 */
export async function pruneAuditLog(days = 90): Promise<number> {
  const cutoff = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const rows = await db
    .delete(tables.auditLog)
    .where(lt(tables.auditLog.createdAt, cutoff))
    .returning({ id: tables.auditLog.id });
  return rows.length;
}

/**
 * Cap the *live* table size too. Retention alone is not a defence against a
 * flood — an attacker can generate more rows in a day than the retention
 * would ever remove. Once the table is over `maxRows` we drop the oldest
 * beyond that ceiling regardless of age.
 */
export async function capAuditLog(maxRows = 1_000_000): Promise<number> {
  const [{ n }] = await db
    .select({ n: sql<number>`COUNT(*)::int` })
    .from(tables.auditLog);
  if (n <= maxRows) return 0;
  const toDelete = n - maxRows;
  const rows = await db.execute(sql`
    DELETE FROM ${tables.auditLog}
    WHERE id IN (
      SELECT id FROM ${tables.auditLog}
      ORDER BY created_at ASC
      LIMIT ${toDelete}
    )
  `);
  return (rows as unknown as { count?: number }).count ?? toDelete;
}
