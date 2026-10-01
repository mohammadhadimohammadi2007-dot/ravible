import { NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { db, tables } from "@/lib/db";
import { currentUser } from "@/lib/auth/user";
import { verifyCsrf } from "@/lib/auth/csrf";
import { rateLimit, rateLimits } from "@/lib/auth/rate-limit";
import { err, json } from "@/lib/http";

/**
 * Follow / unfollow another user by their public @handle.
 *
 *   POST   /api/people/:handle/follow
 *   DELETE /api/people/:handle/follow
 *
 * Follows are one-way (Instagram model); a friendship is just the case
 * where both accounts happen to follow each other. Duplicates are silent
 * thanks to the composite PK.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function resolveTarget(handleRaw: string) {
  const handle = handleRaw.replace(/^@/, "").toLowerCase().trim();
  if (!handle) return null;
  const rows = await db
    .select({ id: tables.users.id, handle: tables.users.handle })
    .from(tables.users)
    .where(eq(tables.users.handle, handle))
    .limit(1);
  return rows[0] ?? null;
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ handle: string }> },
) {
  if (!(await verifyCsrf(req.headers.get("x-csrf-token")))) return err(403, "bad_csrf");
  const me = await currentUser();
  if (!me) return err(401, "unauthorized");

  const rl = await rateLimit(`follow-user:${me.id}`, rateLimits.api.max, rateLimits.api.windowMs);
  if (!rl.ok) return err(429, "rate_limited");

  const { handle } = await params;
  const target = await resolveTarget(decodeURIComponent(handle));
  if (!target) return err(404, "not_found");
  if (target.id === me.id) return err(400, "cannot_follow_self");

  try {
    const inserted = await db
      .insert(tables.userFollows)
      .values({ followerId: me.id, followeeId: target.id })
      .onConflictDoNothing()
      .returning();
    // Only fire a notification on a fresh follow, so a re-click of
    // "follow" after an unfollow doesn't spam the target's inbox.
    if (inserted.length > 0) {
      await db.insert(tables.notifications).values({
        userId: target.id,
        kind: "follow",
        actorId: me.id,
      });
    }
    return json({ ok: true, followed: true, handle: target.handle });
  } catch (e) {
    console.warn("[people/follow] insert failed", (e as Error).message);
    return err(500, "db_error");
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ handle: string }> },
) {
  if (!(await verifyCsrf(req.headers.get("x-csrf-token")))) return err(403, "bad_csrf");
  const me = await currentUser();
  if (!me) return err(401, "unauthorized");

  const rl = await rateLimit(`follow-user:${me.id}`, rateLimits.api.max, rateLimits.api.windowMs);
  if (!rl.ok) return err(429, "rate_limited");

  const { handle } = await params;
  const target = await resolveTarget(decodeURIComponent(handle));
  if (!target) return err(404, "not_found");

  try {
    await db
      .delete(tables.userFollows)
      .where(
        and(
          eq(tables.userFollows.followerId, me.id),
          eq(tables.userFollows.followeeId, target.id),
        ),
      );
    return json({ ok: true, followed: false, handle: target.handle });
  } catch (e) {
    console.warn("[people/follow] delete failed", (e as Error).message);
    return err(500, "db_error");
  }
}
