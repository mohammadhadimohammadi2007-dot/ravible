import type { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db, tables } from "@/lib/db";
import { currentUser } from "@/lib/auth/user";
import { verifyCsrf } from "@/lib/auth/csrf";
import { rateLimit, rateLimits } from "@/lib/auth/rate-limit";
import { audit } from "@/lib/audit";
import { imageDataUrlSchema, nameSchema } from "@/lib/validation";
import { BANNER_PRESET_KEYS } from "@/lib/banners";
import { clientIp, err, json, rejectOversizedBody } from "@/lib/http";

// Client-side canvas is expected to send a 256px JPEG @ ~15KB. The shared
// schema enforces the size ceiling *and* that the payload is genuinely base64
// — the previous prefix-only regex would accept any 200KB string.
const patchSchema = z.object({
  name: nameSchema.optional(),
  avatarData: imageDataUrlSchema.nullable().optional(),
  // Uploaded banner image (wider crop, same base64 ceiling as the avatar).
  bannerData: imageDataUrlSchema.nullable().optional(),
  // Named gradient preset. `null` clears it (falls back to the seeded
  // gradient); an unknown key is rejected by the enum.
  bannerColor: z.enum(BANNER_PRESET_KEYS as [string, ...string[]]).nullable().optional(),
});

export async function PATCH(req: NextRequest) {
  if (!(await verifyCsrf(req.headers.get("x-csrf-token")))) return err(403, "bad_csrf");
  const user = await currentUser();
  if (!user) return err(401, "unauthenticated");

  const ip = clientIp(req);
  const rl = await rateLimit(`profile:${user.id}`, rateLimits.api.max, rateLimits.api.windowMs);
  if (!rl.ok) return err(429, "rate_limited");

  // Refuse an oversized body before spending memory parsing it.
  const tooBig = rejectOversizedBody(req);
  if (tooBig) return tooBig;

  const body = await req.json().catch(() => null);
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) return err(400, "invalid_input", JSON.stringify(parsed.error.flatten().fieldErrors));

  const patch: Partial<typeof tables.users.$inferInsert> = { updatedAt: new Date() };
  if (parsed.data.name !== undefined) patch.name = parsed.data.name;
  if (parsed.data.avatarData !== undefined) patch.avatarData = parsed.data.avatarData;
  // Uploading a banner image clears any preset (the image wins at render
  // time anyway); picking a preset clears any uploaded image so the choice
  // actually takes effect. Only enforce the cross-clear when the field is
  // present in the request.
  if (parsed.data.bannerData !== undefined) {
    patch.bannerData = parsed.data.bannerData;
    if (parsed.data.bannerData) patch.bannerColor = null;
  }
  if (parsed.data.bannerColor !== undefined) {
    patch.bannerColor = parsed.data.bannerColor;
    if (parsed.data.bannerColor) patch.bannerData = null;
  }

  await db.update(tables.users).set(patch).where(eq(tables.users.id, user.id));
  await audit("user.profile.updated", { userId: user.id, ip, metadata: { fields: Object.keys(patch) } });

  return json({ ok: true });
}
