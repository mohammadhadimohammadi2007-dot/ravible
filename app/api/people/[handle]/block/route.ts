import { NextRequest } from "next/server";
import { and, eq, or } from "drizzle-orm";
import { db, tables } from "@/lib/db";
import { currentUser } from "@/lib/auth/user";
import { verifyCsrf } from "@/lib/auth/csrf";
import { rateLimit, rateLimits } from "@/lib/auth/rate-limit";
import { err, json } from "@/lib/http";

/**
 * Block / unblock a user.
 *
 *   POST   /api/people/:handle/block   — block them
 *   DELETE /api/people/:handle/block   — unblock
 *
 * Blocking is one-way and personal — see `user_blocks` in the schema.
 * As a side effect, a fresh block also drops any follow relationships
 * we hold with them (both directions), so their profile can't sneak
 * back into "Following" or "Followers" tabs.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function resolveTarget(handleRaw: string) {
  const handle = handleRaw.replace(/^@/, "").toLowerCase().trim();
  if (!handle) return null;
  const [row] = await db
    .select({ id: tables.users.id, handle: tables.users.handle })
    .from(tables.users)
    .where(eq(tables.users.handle, handle))
    .limit(1);
  return row ?? null;
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ handle: string }> },
) {
  if (!(await verifyCsrf(req.headers.get("x-csrf-token")))) return err(403, "bad_csrf");
  const me = await currentUser();
  if (!me) return err(401, "unauthorized");
  const rl = await rateLimit(`block:${me.id}`, rateLimits.api.max, rateLimits.api.windowMs);
  if (!rl.ok) return err(429, "rate_limited");

  const { handle } = await params;
  const target = await resolveTarget(decodeURIComponent(handle));
  if (!target) return err(404, "not_found");
  if (target.id === me.id) return err(400, "cannot_block_self");

  try {
    await db
      .insert(tables.userBlocks)
      .values({ blockerId: me.id, blockedId: target.id })
      .onConflictDoNothing();
    // Break any existing follow ties in either direction — a block is
    // definitely a "get them out of my feed" intent.
    await db
      .delete(tables.userFollows)
      .where(
        and(
          eq(tables.userFollows.followerId, me.id),
          eq(tables.userFollows.followeeId, target.id),
        ),
      );
    await db
      .delete(tables.userFollows)
      .where(
        and(
          eq(tables.userFollows.followerId, target.id),
          eq(tables.userFollows.followeeId, me.id),
        ),
      );
    // Wipe the DM thread between us. Leaving the history in the inbox
    // and then re-surfacing it if the block is later lifted is the
    // opposite of what a caller expects when they hit Block.
    await db
      .delete(tables.dmMessages)
      .where(
        or(
          and(
            eq(tables.dmMessages.fromUserId, me.id),
            eq(tables.dmMessages.toUserId, target.id),
          ),
          and(
            eq(tables.dmMessages.fromUserId, target.id),
            eq(tables.dmMessages.toUserId, me.id),
          ),
        ),
      );
    return json({ ok: true, blocked: true, handle: target.handle });
  } catch (e) {
    console.warn("[people/block] insert failed", (e as Error).message);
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
  const rl = await rateLimit(`block:${me.id}`, rateLimits.api.max, rateLimits.api.windowMs);
  if (!rl.ok) return err(429, "rate_limited");

  const { handle } = await params;
  const target = await resolveTarget(decodeURIComponent(handle));
  if (!target) return err(404, "not_found");

  try {
    await db
      .delete(tables.userBlocks)
      .where(
        and(
          eq(tables.userBlocks.blockerId, me.id),
          eq(tables.userBlocks.blockedId, target.id),
        ),
      );
    return json({ ok: true, blocked: false, handle: target.handle });
  } catch (e) {
    console.warn("[people/block] delete failed", (e as Error).message);
    return err(500, "db_error");
  }
}
