import type { NextRequest } from "next/server";
import { currentUser } from "@/lib/auth/user";
import { verifyCsrf } from "@/lib/auth/csrf";
import { err, json } from "@/lib/http";
import { reorderPlaylistTrackSchema } from "@/lib/validation";
import { reorderPlaylistTrack } from "@/lib/playlists";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  if (!(await verifyCsrf(req.headers.get("x-csrf-token")))) return err(403, "bad_csrf");
  const user = await currentUser();
  if (!user) return err(401, "unauthenticated");
  const { id } = await ctx.params;

  const body = await req.json().catch(() => null);
  const parsed = reorderPlaylistTrackSchema.safeParse(body);
  if (!parsed.success) return err(400, "invalid_input");

  const res = await reorderPlaylistTrack({
    playlistId: id,
    ownerId: user.id,
    trackId: parsed.data.trackId,
    toIndex: parsed.data.toIndex,
  });
  if (!res.ok) return err(res.error === "not_found" ? 404 : 400, res.error);
  return json({ ok: true });
}
