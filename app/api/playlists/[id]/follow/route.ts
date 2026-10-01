import type { NextRequest } from "next/server";
import { db, tables } from "@/lib/db";
import { currentUser } from "@/lib/auth/user";
import { verifyCsrf } from "@/lib/auth/csrf";
import { rateLimit, rateLimits } from "@/lib/auth/rate-limit";
import { err, json } from "@/lib/http";
import { followPlaylist, unfollowPlaylist } from "@/lib/playlists";
import { audit } from "@/lib/audit";

/**
 * Follow / unfollow a public playlist.
 *
 *   POST   /api/playlists/:id/follow
 *   DELETE /api/playlists/:id/follow
 *
 * Follows are only allowed on `public` playlists; unlisted playlists are
 * link-only and private ones are the owner's alone. Composite PK makes
 * a duplicate follow a silent no-op.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  if (!(await verifyCsrf(req.headers.get("x-csrf-token")))) return err(403, "bad_csrf");
  const me = await currentUser();
  if (!me) return err(401, "unauthenticated");

  const rl = await rateLimit(`follow-playlist:${me.id}`, rateLimits.api.max, rateLimits.api.windowMs);
  if (!rl.ok) return err(429, "rate_limited");

  const { id } = await ctx.params;
  const res = await followPlaylist({ userId: me.id, playlistId: id });
  if (!res.ok) {
    if (res.error === "not_found") return err(404, "not_found");
    if (res.error === "not_public") return err(403, "not_public");
    if (res.error === "cannot_follow_own") return err(400, "cannot_follow_own");
    return err(400, res.error);
  }

  if (!res.alreadyFollowed) {
    // Notify the owner, mirroring the user-follow flow. Duplicate posts
    // skip this branch so re-clicks don't spam the inbox.
    await db.insert(tables.notifications).values({
      userId: res.ownerId,
      kind: "playlist_follow",
      actorId: me.id,
      entityId: id,
    }).catch(() => {});
    await audit("playlist.followed", { userId: me.id, metadata: { playlistId: id } });
  }

  return json({ ok: true, followed: true });
}

export async function DELETE(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  if (!(await verifyCsrf(req.headers.get("x-csrf-token")))) return err(403, "bad_csrf");
  const me = await currentUser();
  if (!me) return err(401, "unauthenticated");

  const rl = await rateLimit(`follow-playlist:${me.id}`, rateLimits.api.max, rateLimits.api.windowMs);
  if (!rl.ok) return err(429, "rate_limited");

  const { id } = await ctx.params;
  await unfollowPlaylist({ userId: me.id, playlistId: id });
  return json({ ok: true, followed: false });
}
