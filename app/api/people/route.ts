import { NextRequest } from "next/server";
import { and, desc, eq, ilike, inArray, ne, notInArray, or } from "drizzle-orm";
import { sql } from "drizzle-orm";
import { db, tables } from "@/lib/db";
import { currentUser } from "@/lib/auth/user";
import { err, json } from "@/lib/http";

/**
 * Combined "People" endpoint — one route, four flavours, so the /people
 * page can flip tabs without wiring up four sibling endpoints:
 *
 *   GET /api/people?tab=discover              — suggested (not-yet-followed)
 *   GET /api/people?tab=following             — accounts the caller follows
 *   GET /api/people?tab=followers             — accounts that follow the caller
 *   GET /api/people?tab=friends               — mutual follows
 *   GET /api/people?tab=discover&q=alex       — same tab, with a name/handle filter
 *
 * Each row is a `PersonCard` the UI renders directly, tagged with the
 * relationship state (`isFollowing`, `isFollower`) so the Follow button
 * can render its own next-action label without a second round-trip.
 *
 * Anonymous callers get 401 — the whole page is behind sign-in.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export type PersonCard = {
  id: string;
  handle: string;
  name: string;
  avatarData: string | null;
  followersCount: number;
  isFollowing: boolean;
  isFollower: boolean;
  isFriend: boolean;
};

async function loadRelations(meId: string) {
  // Every read here is best-effort — a missing table in a partly-migrated
  // deployment shouldn't blank out the whole People page. Empty sets are
  // a perfectly acceptable "we don't know yet" answer.
  try {
    const [followingRows, followerRows] = await Promise.all([
      db
        .select({ id: tables.userFollows.followeeId })
        .from(tables.userFollows)
        .where(eq(tables.userFollows.followerId, meId)),
      db
        .select({ id: tables.userFollows.followerId })
        .from(tables.userFollows)
        .where(eq(tables.userFollows.followeeId, meId)),
    ]);
    return {
      following: new Set(followingRows.map((r) => r.id)),
      followers: new Set(followerRows.map((r) => r.id)),
    };
  } catch (e) {
    console.warn("[people] loadRelations failed", (e as Error).message);
    return { following: new Set<string>(), followers: new Set<string>() };
  }
}

async function loadHiddenIds(meId: string): Promise<Set<string>> {
  try {
    const rows = await db
      .select({
        blocker: tables.userBlocks.blockerId,
        blocked: tables.userBlocks.blockedId,
      })
      .from(tables.userBlocks)
      .where(
        or(
          eq(tables.userBlocks.blockerId, meId),
          eq(tables.userBlocks.blockedId, meId),
        ),
      );
    const hidden = new Set<string>();
    for (const r of rows) hidden.add(r.blocker === meId ? r.blocked : r.blocker);
    return hidden;
  } catch (e) {
    // Missing user_blocks table (unmigrated deploy) → treat as "no one
    // is blocked", so the rest of the page still renders.
    console.warn("[people] loadHiddenIds failed", (e as Error).message);
    return new Set();
  }
}

async function hydrate(
  meId: string,
  candidateIds: string[],
  following: Set<string>,
  followers: Set<string>,
): Promise<PersonCard[]> {
  if (candidateIds.length === 0) return [];
  const rows = await db
    .select({
      id: tables.users.id,
      handle: tables.users.handle,
      name: tables.users.name,
      avatarData: tables.users.avatarData,
      // Live followers count per candidate — cheap here because we always
      // limit the candidate set to ≤ 24 rows before hydrating.
      followersCount: sql<number>`(
        SELECT COUNT(*)::int FROM ${tables.userFollows}
        WHERE ${tables.userFollows.followeeId} = ${tables.users.id}
      )`,
    })
    .from(tables.users)
    .where(and(ne(tables.users.id, meId), inArray(tables.users.id, candidateIds)));

  // Preserve the input ordering rather than whatever the DB returns.
  const byId = new Map(rows.map((r) => [r.id, r]));
  return candidateIds
    .map((id) => byId.get(id))
    .filter((r): r is NonNullable<typeof r> => !!r)
    .map((r) => ({
      id: r.id,
      handle: r.handle,
      name: r.name,
      avatarData: r.avatarData ?? null,
      followersCount: r.followersCount,
      isFollowing: following.has(r.id),
      isFollower: followers.has(r.id),
      isFriend: following.has(r.id) && followers.has(r.id),
    }));
}

export async function GET(req: NextRequest) {
  const me = await currentUser();
  if (!me) return err(401, "unauthorized");

  const { searchParams } = new URL(req.url);
  const tab = (searchParams.get("tab") ?? "discover").toLowerCase();
  const q = (searchParams.get("q") ?? "").trim().slice(0, 60);

  const [{ following, followers }, hiddenIds] = await Promise.all([
    loadRelations(me.id),
    loadHiddenIds(me.id),
  ]);

  let candidateIds: string[] = [];

  if (tab === "following") {
    candidateIds = [...following].filter((id) => !hiddenIds.has(id));
  } else if (tab === "followers") {
    candidateIds = [...followers].filter((id) => !hiddenIds.has(id));
  } else if (tab === "friends") {
    candidateIds = [...following].filter((id) => followers.has(id) && !hiddenIds.has(id));
  } else {
    // discover — everyone but me, minus follows and blocks. Newest first,
    // capped at 24. Optional `q` narrows by name/handle substring.
    //
    // When a query is present we DO include people the caller already
    // follows: a search for "kera" that omits your friend Kera is worse
    // than useless. Suggestions with no query stay strict (follows are
    // already visible in the inbox anyway).
    const excludeIds = q
      ? [me.id, ...hiddenIds]
      : [me.id, ...following, ...hiddenIds];
    const conds = [notInArray(tables.users.id, excludeIds)];
    if (q) {
      const like = `%${q}%`;
      conds.push(or(ilike(tables.users.name, like), ilike(tables.users.handle, like))!);
    }
    try {
      const rows = await db
        .select({ id: tables.users.id })
        .from(tables.users)
        .where(and(...conds))
        .orderBy(desc(tables.users.createdAt))
        .limit(24);
      candidateIds = rows.map((r) => r.id);
    } catch (e) {
      console.warn("[people] discover query failed", (e as Error).message);
    }
  }

  let people: PersonCard[] = [];
  try {
    people = await hydrate(me.id, candidateIds, following, followers);
  } catch (e) {
    console.warn("[people] hydrate failed", (e as Error).message);
  }

  if (q && tab !== "discover") {
    const needle = q.toLowerCase();
    people = people.filter(
      (p) => p.name.toLowerCase().includes(needle) || p.handle.toLowerCase().includes(needle),
    );
  }

  return json({
    tab,
    query: q,
    people,
    counts: {
      following: following.size,
      followers: followers.size,
      friends: [...following].filter((id) => followers.has(id)).length,
    },
  });
}
