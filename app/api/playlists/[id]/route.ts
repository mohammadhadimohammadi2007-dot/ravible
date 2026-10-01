import type { NextRequest } from "next/server";
import { currentUser } from "@/lib/auth/user";
import { verifyCsrf } from "@/lib/auth/csrf";
import { err, json } from "@/lib/http";
import { updatePlaylistSchema } from "@/lib/validation";
import { deletePlaylist, loadPlaylist, updatePlaylist } from "@/lib/playlists";
import { audit } from "@/lib/audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const user = await currentUser();
  const detail = await loadPlaylist(id, user?.id ?? null);
  if (!detail) return err(404, "not_found");
  return json({ playlist: detail });
}

export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  if (!(await verifyCsrf(req.headers.get("x-csrf-token")))) return err(403, "bad_csrf");
  const user = await currentUser();
  if (!user) return err(401, "unauthenticated");
  const { id } = await ctx.params;

  const body = await req.json().catch(() => null);
  const parsed = updatePlaylistSchema.safeParse(body);
  if (!parsed.success) return err(400, "invalid_input", parsed.error.message);

  const row = await updatePlaylist(id, user.id, parsed.data);
  if (!row) return err(404, "not_found");
  await audit("playlist.updated", { userId: user.id, metadata: { playlistId: id } });
  return json({ playlist: row });
}

export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  if (!(await verifyCsrf(req.headers.get("x-csrf-token")))) return err(403, "bad_csrf");
  const user = await currentUser();
  if (!user) return err(401, "unauthenticated");
  const { id } = await ctx.params;
  const ok = await deletePlaylist(id, user.id);
  if (!ok) return err(404, "not_found");
  await audit("playlist.deleted", { userId: user.id, metadata: { playlistId: id } });
  return json({ ok: true });
}
