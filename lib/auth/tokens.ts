import { createHash, randomBytes } from "node:crypto";
import { and, eq, isNull, gt } from "drizzle-orm";
import { db, tables } from "@/lib/db";

/**
 * We never store a raw token in the DB. Instead we store its SHA-256 hash,
 * and only the raw token goes into the email/URL. Prevents DB leaks from
 * yielding valid unused tokens.
 */

export type TokenKind = "email" | "reset" | "mfa-recovery";

export function generateToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

export function hashToken(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

export async function createToken(
  userId: string,
  kind: TokenKind,
  ttlMinutes: number,
): Promise<string> {
  const raw = generateToken();
  const tokenHash = hashToken(raw);
  const expiresAt = new Date(Date.now() + ttlMinutes * 60_000);
  await db.insert(tables.verificationTokens).values({
    userId,
    tokenHash,
    kind,
    expiresAt,
  });
  return raw;
}

/**
 * Atomically claim a one-time token.
 *
 * This is a single conditional UPDATE — `WHERE consumed_at IS NULL ...
 * RETURNING user_id` — not a SELECT followed by an UPDATE. Postgres evaluates
 * the predicate and writes the row under the same row lock, so of two
 * concurrent requests carrying the same reset token exactly one gets a row
 * back and the other gets nothing. The old read-then-write version left a
 * window in which both requests saw an unconsumed token and both proceeded to
 * reset the password.
 *
 * Returns the owning userId on success, null if the token was missing,
 * expired, of the wrong kind, or already claimed.
 */
export async function consumeToken(
  raw: string,
  kind: TokenKind,
): Promise<string | null> {
  const tokenHash = hashToken(raw);
  const [row] = await db
    .update(tables.verificationTokens)
    .set({ consumedAt: new Date() })
    .where(
      and(
        eq(tables.verificationTokens.tokenHash, tokenHash),
        eq(tables.verificationTokens.kind, kind),
        isNull(tables.verificationTokens.consumedAt),
        gt(tables.verificationTokens.expiresAt, new Date()),
      ),
    )
    .returning({ userId: tables.verificationTokens.userId });
  return row?.userId ?? null;
}

/**
 * Invalidate every outstanding token of a kind for a user. Called when a new
 * one is issued, so a password-reset mailbox can't accumulate a pile of
 * simultaneously-valid links.
 */
export async function revokeTokens(userId: string, kind: TokenKind): Promise<void> {
  await db
    .update(tables.verificationTokens)
    .set({ consumedAt: new Date() })
    .where(
      and(
        eq(tables.verificationTokens.userId, userId),
        eq(tables.verificationTokens.kind, kind),
        isNull(tables.verificationTokens.consumedAt),
      ),
    );
}
