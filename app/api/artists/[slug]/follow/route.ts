import { NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db, tables } from "@/lib/db";
import { currentUser } from "@/lib/auth/user";
import { verifyCsrf } from "@/lib/auth/csrf";
import { rateLimit, rateLimits } from "@/lib/auth/rate-limit";
import { err, json } from "@/lib/http";
import { slugify } from "@/lib/utils";

/**
 * Follow / unfollow an artist.
 *
 *   POST   /api/artists/:slug/follow   body: { name?: string }
 *   DELETE /api/artists/:slug/follow
 *
 * Anonymous callers get 401. The slug in the URL is the source of truth;
 * `name` on POST is stored only as a display hint so the sidebar / library
 * can render the artist's real casing without another round-trip.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bodySchema = z.object({ name: z.string().trim().min(1).max(160).optional() });

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ slug: string }> },
) {
  if (!(await verifyCsrf(req.headers.get("x-csrf-token")))) return err(403, "bad_csrf");
  const user = await currentUser();
  if (!user) return err(401, "unauthorized");

  const rl = await rateLimit(`follow:${user.id}`, rateLimits.api.max, rateLimits.api.windowMs);
  if (!rl.ok) return err(429, "rate_limited");

  const { slug: raw } = await params;
  const slug = slugify(decodeURIComponent(raw));
  if (!slug) return err(400, "bad_slug");

  const parsed = bodySchema.safeParse(await req.json().catch(() => ({})));
  const displayName =
    parsed.success && parsed.data.name
      ? parsed.data.name
      : slug.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

  try {
    await db
      .insert(tables.artistFollows)
      .values({ userId: user.id, artistSlug: slug, displayName })
      .onConflictDoNothing();
    return json({ ok: true, followed: true });
  } catch (e) {
    // Table might not exist yet in dev (missing `db:push`) — surface a clear
    // error rather than a 500 stack.
    console.warn("[artists/follow] insert failed", (e as Error).message);
    return err(500, "db_error");
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ slug: string }> },
) {
  if (!(await verifyCsrf(req.headers.get("x-csrf-token")))) return err(403, "bad_csrf");
  const user = await currentUser();
  if (!user) return err(401, "unauthorized");

  const rl = await rateLimit(`follow:${user.id}`, rateLimits.api.max, rateLimits.api.windowMs);
  if (!rl.ok) return err(429, "rate_limited");

  const { slug: raw } = await params;
  const slug = slugify(decodeURIComponent(raw));
  if (!slug) return err(400, "bad_slug");

  try {
    await db
      .delete(tables.artistFollows)
      .where(
        and(
          eq(tables.artistFollows.userId, user.id),
          eq(tables.artistFollows.artistSlug, slug),
        ),
      );
    return json({ ok: true, followed: false });
  } catch (e) {
    console.warn("[artists/follow] delete failed", (e as Error).message);
    return err(500, "db_error");
  }
}
