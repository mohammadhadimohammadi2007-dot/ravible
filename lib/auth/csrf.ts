import { randomBytes, timingSafeEqual } from "node:crypto";
import { getSession } from "./session";

/**
 * Synchronizer-token CSRF: on GET of any page or POST /api/auth/csrf, we mint
 * a token into the session. State-changing endpoints require the same token
 * in the `x-csrf-token` header (or `_csrf` form field).
 */
export async function issueCsrf(): Promise<string> {
  const session = await getSession();
  if (session.csrfToken && session.csrfToken.length >= 32) return session.csrfToken;
  const t = randomBytes(24).toString("base64url");
  session.csrfToken = t;
  await session.save();
  return t;
}

export async function verifyCsrf(headerValue: string | null | undefined): Promise<boolean> {
  if (!headerValue) return false;
  const session = await getSession();
  if (!session.csrfToken) return false;
  const a = Buffer.from(headerValue);
  const b = Buffer.from(session.csrfToken);
  if (a.length !== b.length) return false;
  try {
    return timingSafeEqual(a, b);
  } catch {
    return false;
  }
}
