import type { NextRequest } from "next/server";
import { registerSchema } from "@/lib/validation";
import { passwordStrength } from "@/lib/auth/password";
import { registerUser } from "@/lib/auth/user";
import { getSession } from "@/lib/auth/session";
import { verifyCsrf } from "@/lib/auth/csrf";
import { rateLimit, rateLimits } from "@/lib/auth/rate-limit";
import { clientIp, err, json } from "@/lib/http";

export async function POST(req: NextRequest) {
  if (!(await verifyCsrf(req.headers.get("x-csrf-token")))) return err(403, "bad_csrf");

  const ip = clientIp(req);
  const rl = await rateLimit(`register:${ip}`, rateLimits.register.max, rateLimits.register.windowMs);
  if (!rl.ok) return err(429, "rate_limited");

  const body = await req.json().catch(() => null);
  const parsed = registerSchema.safeParse(body);
  if (!parsed.success) return err(400, "invalid_input", JSON.stringify(parsed.error.flatten().fieldErrors));

  const weak = passwordStrength(parsed.data.password);
  if (weak) return err(400, "weak_password", weak);

  const result = await registerUser({
    ...parsed.data,
    ip,
    userAgent: req.headers.get("user-agent") || undefined,
  });
  if (!result.ok) {
    if (result.code === "capacity") return err(503, "closed", result.error);
    // Distinct codes so the form can steer an email-taken sign-up toward
    // signing in, rather than showing a dead-end "conflict".
    if (result.code === "email_taken") return err(409, "email_taken", result.error);
    if (result.code === "handle_taken") return err(409, "handle_taken", result.error);
    return err(409, "conflict", result.error);
  }

  // We do NOT auto-sign-in until email is verified. This prevents burst spam
  // sign-ups from immediately getting authenticated sessions. `destroy()`
  // removes the cookie entirely — writing an empty session used to leave a
  // valid-looking cookie behind, which the Edge middleware then treated as
  // "already signed in" and refused to serve /sign-in.
  (await getSession()).destroy();

  return json(
    { user: result.user, needsVerification: true, mailSent: result.mailSent },
    { status: 201 },
  );
}
