import type { NextRequest } from "next/server";
import { verifyEmail } from "@/lib/auth/user";
import { verifyCsrf } from "@/lib/auth/csrf";
import { err, json } from "@/lib/http";

export async function POST(req: NextRequest) {
  if (!(await verifyCsrf(req.headers.get("x-csrf-token")))) return err(403, "bad_csrf");
  const body = await req.json().catch(() => null);
  const token = body?.token;
  if (typeof token !== "string") return err(400, "missing_token");
  const ok = await verifyEmail(token);
  if (!ok) return err(400, "invalid_or_expired");
  return json({ ok: true });
}
