import type { NextRequest } from "next/server";
import { currentUser } from "@/lib/auth/user";
import { verifyCsrf } from "@/lib/auth/csrf";
import { err, json, clientIp } from "@/lib/http";
import { rateLimit } from "@/lib/auth/rate-limit";
import { createPlaylistSchema } from "@/lib/validation";
import {
  createPlaylist,
  listFollowedPlaylists,
  listUserPlaylists,
  PlaylistError,
} from "@/lib/playlists";
import { audit } from "@/lib/audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const user = await currentUser();
    if (!user) return err(401, "unauthenticated");
    const [owned, followed] = await Promise.all([
      listUserPlaylists(user.id),
      listFollowedPlaylists(user.id),
    ]);
    // Return them separately AND as a merged list so existing callers
    // (the sidebar) keep working while new callers can distinguish.
    const playlists = [
      ...owned.map((p) => ({ ...p, isOwner: true, followed: false })),
      ...followed.map((p) => ({ ...p, isOwner: false, followed: true })),
    ];
    return json({ playlists, owned, followed });
  } catch (e) {
    // Log the exception; hand the client a code. A driver error message can
    // name tables, columns and connection strings.
    console.error("[/api/playlists GET] failed:", e);
    return err(500, "list_failed");
  }
}

export async function POST(req: NextRequest) {
  if (!(await verifyCsrf(req.headers.get("x-csrf-token")))) return err(403, "bad_csrf");
  const user = await currentUser();
  if (!user) return err(401, "unauthenticated");

  const ip = clientIp(req);
  const rl = await rateLimit(`playlist-create:${user.id}:${ip}`, 20, 60 * 60 * 1000);
  if (!rl.ok) return err(429, "rate_limited");

  const body = await req.json().catch(() => null);
  const parsed = createPlaylistSchema.safeParse(body);
  if (!parsed.success) return err(400, "invalid_input", parsed.error.message);

  try {
    const row = await createPlaylist({
      ownerId: user.id,
      name: parsed.data.name,
      description: parsed.data.description,
      coverData: parsed.data.coverData ?? null,
      visibility: parsed.data.visibility,
    });
    await audit("playlist.created", { userId: user.id, metadata: { playlistId: row.id } });
    return json({ playlist: row }, { status: 201 });
  } catch (e) {
    if (e instanceof PlaylistError) return err(409, e.code, e.message);
    throw e;
  }
}
