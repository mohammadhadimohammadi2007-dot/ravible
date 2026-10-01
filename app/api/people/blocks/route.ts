import { NextRequest } from "next/server";
import { desc, eq } from "drizzle-orm";
import { db, tables } from "@/lib/db";
import { currentUser } from "@/lib/auth/user";
import { err, json } from "@/lib/http";

/**
 * GET /api/people/blocks
 *
 * Everyone the caller has blocked, newest-first (most-recent block on
 * top so an accidental block is quick to reverse). Powers the "Blocked"
 * sheet on /people. Unblock is POSTed to /api/people/:handle/block
 * (DELETE); this endpoint is read-only.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest) {
  const me = await currentUser();
  if (!me) return err(401, "unauthorized");

  const rows = await db
    .select({
      id: tables.users.id,
      handle: tables.users.handle,
      name: tables.users.name,
      avatarData: tables.users.avatarData,
      blockedAt: tables.userBlocks.createdAt,
    })
    .from(tables.userBlocks)
    .innerJoin(tables.users, eq(tables.users.id, tables.userBlocks.blockedId))
    .where(eq(tables.userBlocks.blockerId, me.id))
    .orderBy(desc(tables.userBlocks.createdAt))
    .limit(200);

  return json({
    blocks: rows.map((r) => ({
      id: r.id,
      handle: r.handle,
      name: r.name,
      avatarData: r.avatarData,
      blockedAt: r.blockedAt.getTime(),
    })),
  });
}
