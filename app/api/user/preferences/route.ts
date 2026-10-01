import type { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db, tables } from "@/lib/db";
import { currentUser } from "@/lib/auth/user";
import { verifyCsrf } from "@/lib/auth/csrf";
import { rateLimit, rateLimits } from "@/lib/auth/rate-limit";
import { audit } from "@/lib/audit";
import { clientIp, err, json } from "@/lib/http";

const patchSchema = z.object({
  preferredQuality: z.enum(["low", "high", "auto"]).optional(),
});

export async function PATCH(req: NextRequest) {
  if (!(await verifyCsrf(req.headers.get("x-csrf-token")))) return err(403, "bad_csrf");
  const user = await currentUser();
  if (!user) return err(401, "unauthenticated");

  const ip = clientIp(req);
  const rl = await rateLimit(`prefs:${user.id}`, rateLimits.api.max, rateLimits.api.windowMs);
  if (!rl.ok) return err(429, "rate_limited");

  const body = await req.json().catch(() => null);
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) return err(400, "invalid_input");

  const patch: Partial<typeof tables.users.$inferInsert> = { updatedAt: new Date() };
  if (parsed.data.preferredQuality !== undefined) {
    patch.preferredQuality = parsed.data.preferredQuality;
  }

  await db.update(tables.users).set(patch).where(eq(tables.users.id, user.id));
  await audit("user.preferences.updated", { userId: user.id, ip, metadata: parsed.data });

  return json({ ok: true });
}
