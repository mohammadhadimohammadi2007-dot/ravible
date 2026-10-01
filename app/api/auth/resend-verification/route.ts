import type { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { db, tables } from "@/lib/db";
import { createToken } from "@/lib/auth/tokens";
import { sendMail, verifyEmailBody } from "@/lib/auth/mailer";
import { verifyCsrf } from "@/lib/auth/csrf";
import { rateLimit, rateLimits } from "@/lib/auth/rate-limit";
import { emailSchema } from "@/lib/validation";
import { env } from "@/lib/env";
import { audit } from "@/lib/audit";
import { clientIp, err, json } from "@/lib/http";

/**
 * Resend the email-verification link. Returns 200 whether or not the address
 * matches a real account — we never disclose account existence over this
 * endpoint (same rule as /request-reset). If the account is already verified,
 * we quietly no-op so an attacker can't use the endpoint to fingerprint
 * verified vs. unverified users.
 */
export async function POST(req: NextRequest) {
  if (!(await verifyCsrf(req.headers.get("x-csrf-token")))) return err(403, "bad_csrf");

  const ip = clientIp(req);
  const rl = await rateLimit(
    `email-resend:${ip}`,
    rateLimits.emailResend.max,
    rateLimits.emailResend.windowMs,
  );
  if (!rl.ok) return err(429, "rate_limited");

  const body = await req.json().catch(() => null);
  const parsed = emailSchema.safeParse(body?.email);
  if (!parsed.success) return err(400, "invalid_input");

  const user = await db.query.users.findFirst({
    where: eq(tables.users.email, parsed.data),
  });

  // Silently succeed for missing / already-verified accounts.
  if (!user || user.emailVerifiedAt) {
    return json({ ok: true });
  }

  const token = await createToken(user.id, "email", 60 * 24);
  const link = `${env.APP_URL}/verify?token=${token}`;
  await sendMail({
    to: user.email,
    subject: "Confirm your Ravible email",
    ...verifyEmailBody(link),
  });
  await audit("auth.email.resend", { userId: user.id, ip });

  return json({ ok: true });
}
