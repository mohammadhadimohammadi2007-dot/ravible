import { eq, count } from "drizzle-orm";
import { currentUser } from "@/lib/auth/user";
import { db, tables } from "@/lib/db";
import { err, json } from "@/lib/http";

/**
 * Full profile of the signed-in user — includes avatar, preferences, badges,
 * account age, and rooms-hosted count. Called by the settings/profile view.
 * The abbreviated `GET /api/auth/session` payload skips the count to stay
 * cheap on every page load.
 */
export async function GET() {
  const user = await currentUser();
  if (!user) return err(401, "unauthenticated");

  const [{ value: roomsHosted } = { value: 0 }] = await db
    .select({ value: count() })
    .from(tables.rooms)
    .where(eq(tables.rooms.ownerId, user.id));

  return json({ user: { ...user, roomsHosted } });
}
