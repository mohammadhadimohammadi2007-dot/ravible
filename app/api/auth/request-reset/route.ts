import type { NextRequest } from "next/server";
import { requestResetSchema } from "@/lib/validation";
import { requestPasswordReset } from "@/lib/auth/user";
import { verifyCsrf } from "@/lib/auth/csrf";
import { rateLimit, rateLimits } from "@/lib/auth/rate-limit";
import { clientIp, err, json } from "@/lib/http";

export async function POST(req: NextRequest) {
  if (!(await verifyCsrf(req.headers.get("x-csrf-token")))) return err(403, "bad_csrf");
  const ip = clientIp(req);
  const rl = await rateLimit(
    `reset:${ip}`,
    rateLimits.passwordReset.max,
    rateLimits.passwordReset.windowMs,
  );
  if (!rl.ok) return err(429, "rate_limited");

  const body = await req.json().catch(() => null);
  const parsed = requestResetSchema.safeParse(body);
  if (!parsed.success) return err(400, "invalid_input");

  // Always returns ok to avoid email enumeration.
  await requestPasswordReset(parsed.data.email);
  return json({ ok: true });
}
