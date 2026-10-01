import type { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { db, tables } from "@/lib/db";
import { err, json } from "@/lib/http";
import { listPublicPlaylistsOf } from "@/lib/playlists";

/**
 * GET /api/user/:handle/playlists — the target user's PUBLIC playlists,
 * safe to surface on their profile card. Unlisted / private are excluded
 * server-side; there's no auth requirement for the caller.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _req: NextRequest,
  ctx: { params: Promise<{ handle: string }> },
) {
  const { handle: raw } = await ctx.params;
  const handle = decodeURIComponent(raw).replace(/^@/, "").toLowerCase().trim();
  if (!handle) return err(400, "invalid_handle");

  const [u] = await db
    .select({ id: tables.users.id })
    .from(tables.users)
    .where(eq(tables.users.handle, handle))
    .limit(1);
  if (!u) return err(404, "not_found");

  const playlists = await listPublicPlaylistsOf(u.id);
  return json({ playlists });
}
