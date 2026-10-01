import type { NextRequest } from "next/server";
import { confirmResetSchema } from "@/lib/validation";
import { confirmPasswordReset } from "@/lib/auth/user";
import { passwordStrength } from "@/lib/auth/password";
import { verifyCsrf } from "@/lib/auth/csrf";
import { err, json } from "@/lib/http";

export async function POST(req: NextRequest) {
  if (!(await verifyCsrf(req.headers.get("x-csrf-token")))) return err(403, "bad_csrf");
  const body = await req.json().catch(() => null);
  const parsed = confirmResetSchema.safeParse(body);
  if (!parsed.success) return err(400, "invalid_input");
  const weak = passwordStrength(parsed.data.password);
  if (weak) return err(400, "weak_password", weak);
  const ok = await confirmPasswordReset(parsed.data.token, parsed.data.password);
  if (!ok) return err(400, "invalid_or_expired");
  return json({ ok: true });
}
