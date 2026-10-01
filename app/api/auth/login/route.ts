import type { NextRequest } from "next/server";
import { loginSchema } from "@/lib/validation";
import { loginUser } from "@/lib/auth/user";
import { getSession } from "@/lib/auth/session";
import { verifyCsrf } from "@/lib/auth/csrf";
import { rateLimit, rateLimits } from "@/lib/auth/rate-limit";
import { clientIp, err, json } from "@/lib/http";

export async function POST(req: NextRequest) {
  if (!(await verifyCsrf(req.headers.get("x-csrf-token")))) return err(403, "bad_csrf");

  const ip = clientIp(req);
  const body = await req.json().catch(() => null);
  const parsed = loginSchema.safeParse(body);
  if (!parsed.success) return err(400, "invalid_input");

  const rlIp = await rateLimit(`login:ip:${ip}`, rateLimits.login.max, rateLimits.login.windowMs);
  const rlUser = await rateLimit(
    `login:user:${parsed.data.email}`,
    rateLimits.login.max,
    rateLimits.login.windowMs,
  );
  if (!rlIp.ok || !rlUser.ok) return err(429, "rate_limited");

  const result = await loginUser({
    ...parsed.data,
    ip,
    userAgent: req.headers.get("user-agent") || undefined,
  });
  if (!result.ok) {
    // 403 for unverified so the UI can show a "resend confirmation" affordance.
    // This is not an enumeration oracle: it is only reachable once the correct
    // password has already been verified. Everything else — wrong password,
    // unknown address, account under attack — collapses into one 401 so the
    // response can't be used to probe which accounts exist or are locked.
    if (result.code === "unverified") return err(403, "unverified", result.error);
    // The account is flagged for a second factor we can't yet challenge for,
    // so no session is issued. See the fail-closed guard in `loginUser`.
    if (result.code === "mfa_required") return err(403, "mfa_required", result.error);
    return err(401, "bad_credentials", result.error);
  }

  const session = await getSession();
  session.userId = result.user.id;
  session.sessionId = result.sessionId;
  session.createdAt = Date.now();
  await session.save();

  return json({ user: result.user });
}
