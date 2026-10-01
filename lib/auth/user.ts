import { and, eq, gt, isNull, count } from "drizzle-orm";
import { db, tables } from "@/lib/db";
import { hashPassword, verifyPassword } from "./password";
import { createToken, consumeToken, revokeTokens } from "./tokens";
import { rateLimit, rateLimits } from "./rate-limit";
import { sendMail, verifyEmailBody, resetPasswordBody } from "./mailer";
import { env } from "@/lib/env";
import { audit } from "@/lib/audit";
import type { SessionData } from "./session";
import { getSession } from "./session";
import { createId } from "@paralleldrive/cuid2";
import { suggestHandle, type GoogleClaims } from "./oauth-google";

/**
 * Failed-attempt threshold. Crossing it is recorded and audited but does NOT
 * deny a subsequent correct password — see `loginUser` for why.
 */
const MAX_FAILED = 6;

export type RegisterError =
  | { ok: false; error: string; field?: string; code?: "capacity" | "email_taken" | "handle_taken" };

export type PublicUser = {
  id: string;
  email: string;
  handle: string;
  name: string;
  emailVerified: boolean;
  mfaEnabled: boolean;
  avatarData: string | null;
  bannerData: string | null;
  bannerColor: string | null;
  preferredQuality: "low" | "high" | "auto";
  badges: string[];
  createdAt: string;
};

function toPublic(u: typeof tables.users.$inferSelect): PublicUser {
  return {
    id: u.id,
    email: u.email,
    handle: u.handle,
    name: u.name,
    emailVerified: !!u.emailVerifiedAt,
    mfaEnabled: u.mfaEnabled,
    avatarData: u.avatarData ?? null,
    bannerData: u.bannerData ?? null,
    bannerColor: u.bannerColor ?? null,
    preferredQuality: (u.preferredQuality as PublicUser["preferredQuality"]) ?? "high",
    badges: (u.badges as string[]) ?? [],
    createdAt: u.createdAt.toISOString(),
  };
}

/**
 * Early-access badge: the first N registered users get it forever.
 * N matches `MAX_USERS` on purpose — the alpha cohort gets recognised for
 * showing up before the doors were open. "Founder" is a separate, manually-
 * granted badge reserved for the actual team.
 */
const EARLY_BADGE = "early";

/* ─── Register ──────────────────────────────────────────────────────── */

export async function registerUser(input: {
  email: string;
  handle: string;
  name: string;
  password: string;
  ip?: string;
  userAgent?: string;
}): Promise<
  | { ok: true; user: PublicUser; mailSent: boolean }
  | { ok: false; error: string; field?: string; code?: "capacity" | "email_taken" | "handle_taken" }
> {
  // Alpha capacity gate — reject before any DB writes or expensive hashing.
  const [{ value: total }] = await db
    .select({ value: count() })
    .from(tables.users);
  if (total >= env.MAX_USERS) {
    await audit("auth.register.rejected_capacity", {
      ip: input.ip,
      userAgent: input.userAgent,
      metadata: { email: input.email, total, cap: env.MAX_USERS },
    });
    return {
      ok: false,
      code: "capacity",
      error: `Registration is closed for the alpha (limit ${env.MAX_USERS} accounts reached). Try again later.`,
    };
  }

  const emailTaken = await db.query.users.findFirst({
    where: eq(tables.users.email, input.email),
    columns: { id: true },
  });
  if (emailTaken) return { ok: false, code: "email_taken", error: "That email is already in use.", field: "email" };

  const handleTaken = await db.query.users.findFirst({
    where: eq(tables.users.handle, input.handle),
    columns: { id: true },
  });
  if (handleTaken) return { ok: false, code: "handle_taken", error: "That ID is already taken.", field: "handle" };

  const passwordHash = await hashPassword(input.password);
  // Auto-award the early-access badge to every account inside the alpha
  // capacity — `total` was fetched above the conflict check, so it's
  // exactly the pre-insert user count.
  const initialBadges = total < env.MAX_USERS ? [EARLY_BADGE] : [];

  const [user] = await db
    .insert(tables.users)
    .values({
      email: input.email,
      handle: input.handle,
      name: input.name,
      passwordHash,
      avatarSeed: input.handle,
      badges: initialBadges,
    })
    .returning();

  const token = await createToken(user.id, "email", 60 * 24);
  const link = `${env.APP_URL}/verify?token=${token}`;
  // The account row already exists at this point. Letting an SMTP failure
  // throw turned the response into a 500, and the retry then hit
  // `email_taken` — an account the user could neither confirm nor re-create.
  // Report it instead; the sign-in page can resend the link.
  let mailSent = true;
  try {
    await sendMail({
      to: user.email,
      subject: "Confirm your Ravible email",
      ...verifyEmailBody(link),
    });
  } catch {
    mailSent = false; // already logged by sendMail
  }

  await audit("auth.register", {
    userId: user.id,
    ip: input.ip,
    userAgent: input.userAgent,
    ...(mailSent ? {} : { metadata: { mailSent: false } }),
  });
  return { ok: true, user: toPublic(user), mailSent };
}

/* ─── Login ─────────────────────────────────────────────────────────── */

/**
 * Verify credentials and mint a session row.
 *
 * Two deliberate choices here:
 *
 * 1. **No account lockout.** The previous version locked an account for 15
 *    minutes after 6 wrong passwords, which handed anyone who knew a victim's
 *    email a trivial denial-of-service: submit garbage passwords, keep the
 *    victim permanently locked out. Brute-force protection instead comes from
 *    the rate limiters the login route applies per IP *and* per email address
 *    (6 attempts / 15 min) — those throttle an attacker without ever letting
 *    them deny service to the real owner, who can still sign in with the
 *    correct password. The failure counter is still maintained, so crossing
 *    the threshold raises an audit event to alert on.
 *
 * 2. **One failure shape.** Wrong password, unknown email and an account under
 *    attack all return `bad_credentials`. The two distinguishable outcomes —
 *    `unverified` and `mfa_required` — are only reachable *after* the password
 *    has been verified, so they tell an attacker nothing they didn't already
 *    prove they knew.
 */
export async function loginUser(input: {
  email: string;
  password: string;
  ip?: string;
  userAgent?: string;
}): Promise<
  | { ok: true; user: PublicUser; sessionId: string }
  | { ok: false; error: string; code?: "bad_credentials" | "unverified" | "mfa_required" }
> {
  const user = await db.query.users.findFirst({ where: eq(tables.users.email, input.email) });
  if (!user) {
    // Constant-time-ish: still run a hash to blur timing.
    await hashPassword(input.password).catch(() => null);
    await audit("auth.login.failed", { ip: input.ip, userAgent: input.userAgent, metadata: { email: input.email, reason: "no_user" } });
    return { ok: false, code: "bad_credentials", error: "Wrong email or password." };
  }
  // Google-only accounts have `passwordHash` NULL — refuse the login with
  // the same shape as a wrong-password result so the response tells an
  // attacker nothing they didn't already know.
  if (!user.passwordHash) {
    await audit("auth.login.failed", { userId: user.id, ip: input.ip, metadata: { reason: "no_password_set" } });
    return { ok: false, code: "bad_credentials", error: "Wrong email or password." };
  }
  const ok = await verifyPassword(user.passwordHash, input.password);
  if (!ok) {
    const next = user.failedLoginCount + 1;
    await db
      .update(tables.users)
      .set({ failedLoginCount: next })
      .where(eq(tables.users.id, user.id));
    await audit("auth.login.failed", { userId: user.id, ip: input.ip });
    if (next === MAX_FAILED) {
      // Signal for alerting — this account is being guessed at.
      await audit("auth.login.locked", {
        userId: user.id,
        ip: input.ip,
        metadata: { failedAttempts: next, note: "threshold crossed; access not denied" },
      });
    }
    return { ok: false, code: "bad_credentials", error: "Wrong email or password." };
  }
  // Password matched — but the email must be verified before we hand out
  // a session. Prevents anyone from squatting on an inbox they can't read
  // and helps deliverability by making users chase the confirmation email.
  if (!user.emailVerifiedAt) {
    await audit("auth.login.unverified", { userId: user.id, ip: input.ip });
    return {
      ok: false,
      code: "unverified",
      error: "Please confirm your email before signing in. Check your inbox (and spam folder).",
    };
  }
  // MFA fail-closed guard.
  //
  // The schema has `mfaEnabled` / `mfaSecret` and the session payload reports
  // `mfaEnabled` to the UI, but no second-factor challenge is implemented. That
  // combination is worse than having no MFA at all: a user who believes their
  // account is protected by a second factor would in fact be protected by the
  // password alone. Until a real challenge exists, an account flagged for MFA
  // does not get a session at all — a locked door beats a painted one.
  if (user.mfaEnabled) {
    await audit("auth.login.failed", {
      userId: user.id,
      ip: input.ip,
      metadata: { reason: "mfa_not_implemented" },
    });
    return {
      ok: false,
      code: "mfa_required",
      error:
        "This account requires two-factor authentication, which isn't available yet. Contact support to continue.",
    };
  }

  const [session] = await db
    .insert(tables.sessions)
    .values({
      userId: user.id,
      userAgent: input.userAgent,
      ip: input.ip,
      expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60_000),
    })
    .returning();
  await db.update(tables.users).set({ failedLoginCount: 0, lockedUntil: null }).where(eq(tables.users.id, user.id));
  await audit("auth.login.success", { userId: user.id, ip: input.ip, userAgent: input.userAgent });
  return { ok: true, user: toPublic(user), sessionId: session.id };
}

/* ─── Google OAuth sign-in / sign-up ───────────────────────────────── */

/**
 * Resolve a Google identity to a Ravible session:
 *
 *   1. If a user already has this `googleId`, sign them in.
 *   2. Else if a user has the same email, LINK the account by writing the
 *      Google id onto it and sign them in — one person shouldn't need two
 *      Ravible accounts because they used two different sign-in paths for
 *      the same address.
 *   3. Else create a fresh account, subject to the alpha capacity gate.
 *
 * Google's own email verification stands in for our email verification:
 * `emailVerifiedAt` is filled in on the way through so a Google user can
 * sign in immediately, without a link in their inbox.
 */
export async function findOrCreateGoogleUser(input: {
  claims: GoogleClaims;
  ip?: string;
  userAgent?: string;
}): Promise<
  | { ok: true; user: PublicUser; sessionId: string; created: boolean; linked: boolean }
  | { ok: false; code: "unverified_email" | "capacity"; error: string }
> {
  const c = input.claims;
  if (!c.email_verified) {
    return {
      ok: false,
      code: "unverified_email",
      error: "Google says this address hasn't been confirmed. Verify it with Google and try again.",
    };
  }

  const now = new Date();

  // 1) Existing account with this google id?
  let user = await db.query.users.findFirst({ where: eq(tables.users.googleId, c.sub) });

  // 2) Existing account with this email but no google link yet?
  let linked = false;
  if (!user) {
    const byEmail = await db.query.users.findFirst({ where: eq(tables.users.email, c.email) });
    if (byEmail) {
      const [updated] = await db
        .update(tables.users)
        .set({
          googleId: c.sub,
          // Trust Google's verification if we hadn't verified locally yet.
          emailVerifiedAt: byEmail.emailVerifiedAt ?? now,
          updatedAt: now,
        })
        .where(eq(tables.users.id, byEmail.id))
        .returning();
      user = updated;
      linked = true;
      await audit("auth.google.linked", { userId: user.id, ip: input.ip, userAgent: input.userAgent });
    }
  }

  // 3) Create a new user.
  let created = false;
  if (!user) {
    const [{ value: total }] = await db.select({ value: count() }).from(tables.users);
    if (total >= env.MAX_USERS) {
      await audit("auth.register.rejected_capacity", {
        ip: input.ip,
        userAgent: input.userAgent,
        metadata: { email: c.email, source: "google", total, cap: env.MAX_USERS },
      });
      return {
        ok: false,
        code: "capacity",
        error: `Registration is closed for the alpha (limit ${env.MAX_USERS} accounts reached). Try again later.`,
      };
    }

    // Pick a unique handle by suggesting one from the email and adding a
    // short random suffix if someone else already has it. Bounded loop so a
    // pathological run of collisions can't spin forever.
    let handle = suggestHandle(c.email);
    for (let attempt = 0; attempt < 6; attempt++) {
      const clash = await db.query.users.findFirst({
        where: eq(tables.users.handle, handle),
        columns: { id: true },
      });
      if (!clash) break;
      const suffix = createId().slice(0, 4).toLowerCase();
      handle = `${suggestHandle(c.email).slice(0, 32 - suffix.length - 1)}.${suffix}`;
    }

    const initialBadges = total < env.MAX_USERS ? [EARLY_BADGE] : [];

    const [inserted] = await db
      .insert(tables.users)
      .values({
        email: c.email,
        handle,
        name: c.name ?? c.given_name ?? c.email.split("@")[0],
        // Google users have no password until they choose one via the reset
        // flow. Schema.ts now makes this nullable — see the comment there.
        passwordHash: null,
        googleId: c.sub,
        emailVerifiedAt: now,
        avatarSeed: handle,
        badges: initialBadges,
      })
      .returning();
    user = inserted;
    created = true;
    await audit("auth.google.register", { userId: user.id, ip: input.ip, userAgent: input.userAgent });
  } else {
    await audit("auth.google.login", { userId: user.id, ip: input.ip, userAgent: input.userAgent });
  }

  // Mint the session row (same shape as the password login path).
  const [session] = await db
    .insert(tables.sessions)
    .values({
      userId: user.id,
      userAgent: input.userAgent,
      ip: input.ip,
      expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60_000),
    })
    .returning();
  // Clear any leftover failure counter on a successful sign-in.
  await db.update(tables.users).set({ failedLoginCount: 0, lockedUntil: null }).where(eq(tables.users.id, user.id));

  return { ok: true, user: toPublic(user), sessionId: session.id, created, linked };
}

/* ─── Session lookup (attached to iron-session cookie) ─────────────── */

/**
 * Clear a cookie whose session row is gone (revoked, expired, user deleted).
 *
 * `destroy()` writes a cookie, and Next only allows that in a Route Handler or
 * Server Action — during a Server Component render it throws. `currentUser()`
 * is called from pages too, so a revoked session (e.g. after a password reset
 * on another device) turned the next page load into an error screen instead of
 * a signed-out page. Swallow it there: the client's `/api/auth/session` call
 * runs in a route handler and clears the cookie moments later.
 */
function dropStaleSession(session: Awaited<ReturnType<typeof getSession>>) {
  try {
    session.destroy();
  } catch {
    /* read-only cookie store (Server Component render) */
  }
}

export async function currentUser(): Promise<PublicUser | null> {
  const session = await getSession();
  if (!session.userId || !session.sessionId) return null;
  const row = await db.query.sessions.findFirst({
    where: and(
      eq(tables.sessions.id, session.sessionId),
      isNull(tables.sessions.revokedAt),
      gt(tables.sessions.expiresAt, new Date()),
    ),
  });
  if (!row) {
    dropStaleSession(session);
    return null;
  }
  const user = await db.query.users.findFirst({ where: eq(tables.users.id, row.userId) });
  if (!user) {
    dropStaleSession(session);
    return null;
  }
  // Bump last seen (fire-and-forget, we don't need to await).
  db.update(tables.sessions).set({ lastSeenAt: new Date() }).where(eq(tables.sessions.id, row.id)).catch(() => null);
  return toPublic(user);
}

/* ─── Logout ────────────────────────────────────────────────────────── */

export async function logoutUser(): Promise<void> {
  const session = await getSession();
  if (session.sessionId) {
    await db
      .update(tables.sessions)
      .set({ revokedAt: new Date() })
      .where(eq(tables.sessions.id, session.sessionId));
    await audit("auth.logout", { userId: session.userId ?? null });
  }
  session.destroy();
}

/* ─── Email verification ────────────────────────────────────────────── */

export async function verifyEmail(rawToken: string): Promise<boolean> {
  const userId = await consumeToken(rawToken, "email");
  if (!userId) return false;
  await db.update(tables.users).set({ emailVerifiedAt: new Date() }).where(eq(tables.users.id, userId));
  await audit("auth.email.verified", { userId });
  return true;
}

/* ─── Password reset ────────────────────────────────────────────────── */

export async function requestPasswordReset(email: string): Promise<void> {
  const user = await db.query.users.findFirst({ where: eq(tables.users.email, email) });
  // Silently succeed to avoid user enumeration.
  if (!user) return;

  // Per-account throttle. The route already limits by IP, but an attacker
  // rotating IPs could still flood one victim's inbox and pile up valid reset
  // tokens. Keyed on the user id so it holds regardless of source address.
  const rl = await rateLimit(
    `reset:user:${user.id}`,
    rateLimits.passwordReset.max,
    rateLimits.passwordReset.windowMs,
  );
  if (!rl.ok) {
    await audit("auth.password.reset.requested", {
      userId: user.id,
      metadata: { throttled: true },
    });
    return;
  }

  // Issuing a new link invalidates every older one, so a mailbox never holds
  // several simultaneously-valid reset tokens.
  await revokeTokens(user.id, "reset");
  const token = await createToken(user.id, "reset", 30);
  const link = `${env.APP_URL}/reset?token=${token}`;
  await sendMail({
    to: user.email,
    subject: "Reset your Ravible password",
    ...resetPasswordBody(link),
  });
  await audit("auth.password.reset.requested", { userId: user.id });
}

export async function confirmPasswordReset(rawToken: string, newPw: string): Promise<boolean> {
  const userId = await consumeToken(rawToken, "reset");
  if (!userId) return false;
  const passwordHash = await hashPassword(newPw);
  await db
    .update(tables.users)
    .set({ passwordHash, failedLoginCount: 0, lockedUntil: null })
    .where(eq(tables.users.id, userId));
  // Revoke every session. Live Socket.IO connections holding one of these are
  // dropped by the socket server's session sweep within a minute — the
  // handshake check alone would have let them linger.
  await db
    .update(tables.sessions)
    .set({ revokedAt: new Date() })
    .where(and(eq(tables.sessions.userId, userId), isNull(tables.sessions.revokedAt)));
  // Any other outstanding reset link for this account is now dead too.
  await revokeTokens(userId, "reset");
  await audit("auth.password.reset.completed", { userId });
  return true;
}

/* ─── Telegram Mini App auto-provisioning (currently unused) ──────── */
// The Mini App flow deliberately does NOT auto-create Ravible accounts
// from a Telegram identity — the risk of an existing user winding up
// with two site accounts (their password account + a fresh telegram
// one) is unacceptable. Instead, an unlinked Mini App visitor is
// bounced to /sign-in, where they authenticate against whichever
// account they already own; the pending initData is then handed to
// /api/user/telegram/link-webapp which attaches Telegram to that
// existing session. Kept here for reference in case a controlled
// "sign up with Telegram" surface is added later.
export type TelegramProfile = {
  tgId: string;
  tgUsername?: string;
  tgFirstName?: string;
};

// eslint-disable-next-line @typescript-eslint/no-unused-vars
async function findOrCreateTelegramUser__unused(input: {
  profile: TelegramProfile;
  ip?: string;
  userAgent?: string;
}): Promise<
  | { ok: true; user: PublicUser; sessionId: string; created: boolean }
  | { ok: false; code: "capacity"; error: string }
> {
  const p = input.profile;
  const now = new Date();

  // 1) Existing link?
  const [existingLink] = await db
    .select({ userId: tables.telegramLinks.userId })
    .from(tables.telegramLinks)
    .where(eq(tables.telegramLinks.tgId, p.tgId))
    .limit(1);

  let user: typeof tables.users.$inferSelect | undefined;
  let created = false;

  if (existingLink) {
    user = await db.query.users.findFirst({ where: eq(tables.users.id, existingLink.userId) });
    if (!user) {
      // Stale link — user was deleted but the FK cascade should have taken
      // the link with it. Clean up and fall through to provisioning.
      await db.delete(tables.telegramLinks).where(eq(tables.telegramLinks.tgId, p.tgId));
    }
  }

  if (!user) {
    // 2) Cap check before minting a new account.
    const [{ value: total }] = await db.select({ value: count() }).from(tables.users);
    if (total >= env.MAX_USERS) {
      await audit("auth.register.rejected_capacity", {
        ip: input.ip,
        userAgent: input.userAgent,
        metadata: { source: "telegram", tgId: p.tgId, total, cap: env.MAX_USERS },
      });
      return {
        ok: false,
        code: "capacity",
        error: `Registration is closed for the alpha (limit ${env.MAX_USERS} accounts reached).`,
      };
    }

    // Handle: prefer Telegram username, fall back to a slugged first-name,
    // then to a stable id-based fallback so we always have something.
    const rawSeed = (p.tgUsername || p.tgFirstName || `tg${p.tgId}`).toString();
    let handle = rawSeed.toLowerCase().replace(/[^a-z0-9_.]/g, "").slice(0, 28) || `tg${p.tgId}`;
    for (let attempt = 0; attempt < 6; attempt++) {
      const clash = await db.query.users.findFirst({
        where: eq(tables.users.handle, handle),
        columns: { id: true },
      });
      if (!clash) break;
      const suffix = createId().slice(0, 4).toLowerCase();
      handle = `${(rawSeed.toLowerCase().replace(/[^a-z0-9_.]/g, "").slice(0, 32 - suffix.length - 1)) || "user"}.${suffix}`;
    }

    // Synthetic email — Telegram accounts have no address. `users.email` is
    // NOT NULL with a unique index, so we mint a deterministic placeholder
    // that no real mail server will ever match. Anything downstream that
    // tries to send here fails fast (nodemailer refuses the .invalid TLD).
    const syntheticEmail = `tg_${p.tgId}@telegram.ravible.invalid`;

    const [inserted] = await db
      .insert(tables.users)
      .values({
        email: syntheticEmail,
        handle,
        name: p.tgFirstName || p.tgUsername || `User ${p.tgId.slice(-4)}`,
        passwordHash: null,
        emailVerifiedAt: now, // No email to verify; treat as complete.
        avatarSeed: handle,
        badges: [EARLY_BADGE],
      })
      .returning();
    user = inserted;
    created = true;

    // Link the freshly-minted account to Telegram in the same request so a
    // retry doesn't produce a second account.
    await db
      .insert(tables.telegramLinks)
      .values({
        userId: user.id,
        tgId: p.tgId,
        tgUsername: p.tgUsername ?? null,
        tgFirstName: p.tgFirstName ?? null,
      })
      .onConflictDoUpdate({
        target: tables.telegramLinks.userId,
        set: {
          tgId: p.tgId,
          tgUsername: p.tgUsername ?? null,
          tgFirstName: p.tgFirstName ?? null,
          linkedAt: now,
        },
      });

    await audit("auth.telegram.register", {
      userId: user.id,
      ip: input.ip,
      userAgent: input.userAgent,
      metadata: { tgId: p.tgId },
    });
  } else {
    // Refresh the link metadata — a user's Telegram username or first name
    // can change and it's worth keeping the copy current.
    await db
      .update(tables.telegramLinks)
      .set({
        tgUsername: p.tgUsername ?? null,
        tgFirstName: p.tgFirstName ?? null,
      })
      .where(eq(tables.telegramLinks.userId, user.id));
    await audit("auth.telegram.login", {
      userId: user.id,
      ip: input.ip,
      userAgent: input.userAgent,
      metadata: { tgId: p.tgId },
    });
  }

  const [session] = await db
    .insert(tables.sessions)
    .values({
      userId: user.id,
      userAgent: input.userAgent,
      ip: input.ip,
      expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60_000),
    })
    .returning();

  // Reset any lockout that might have been set on a previous password flow.
  await db.update(tables.users).set({ failedLoginCount: 0, lockedUntil: null }).where(eq(tables.users.id, user.id));
  return { ok: true, user: toPublic(user), sessionId: session.id, created };
}
