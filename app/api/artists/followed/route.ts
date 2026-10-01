import { desc } from "drizzle-orm";
import { eq } from "drizzle-orm";
import { db, tables } from "@/lib/db";
import { currentUser } from "@/lib/auth/user";
import { err, json } from "@/lib/http";

/**
 * List the current user's followed artists, newest first. Returns
 * `{ artists: [{ slug, name, followedAt }, …] }`. Empty array for
 * signed-in users with no follows; 401 for anonymous.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const user = await currentUser();
  if (!user) return err(401, "unauthorized");

  try {
    const rows = await db
      .select({
        slug: tables.artistFollows.artistSlug,
        name: tables.artistFollows.displayName,
        followedAt: tables.artistFollows.followedAt,
      })
      .from(tables.artistFollows)
      .where(eq(tables.artistFollows.userId, user.id))
      .orderBy(desc(tables.artistFollows.followedAt));

    return json({ artists: rows });
  } catch (e) {
    console.warn("[artists/followed] list failed", (e as Error).message);
    return json({ artists: [] });
  }
}
