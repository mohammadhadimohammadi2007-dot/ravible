import { NextRequest } from "next/server";
import { desc, eq, inArray, or } from "drizzle-orm";
import { db, tables } from "@/lib/db";
import { currentUser } from "@/lib/auth/user";
import { err, json } from "@/lib/http";

/**
 * GET /api/dm/threads
 *
 * The DM inbox: every distinct person the caller has messaged with, one
 * row per peer, sorted by most-recent-first with a preview of the last
 * message body and an unread count (inbound messages with no `read_at`).
 *
 * The People column on /people uses this to become a conversation list
 * instead of a suggested-follows list. Search still hits /api/people
 * when the user types a query.
 *
 * Implementation: pull the last N (500) messages the caller is party to
 * ordered newest → oldest, fold them into a Map keyed by peer id keeping
 * only the first (= latest) hit per peer plus a running unread tally,
 * then hydrate peer metadata in one round trip. Two queries, no raw SQL,
 * caps out at O(N) which comfortably covers even a chatty account for
 * years — the previous `DISTINCT ON` version was a Postgres-only trick
 * we did not need.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type ThreadRow = {
  peer: { id: string; handle: string; name: string; avatarData: string | null };
  lastMessage: { body: string; createdAt: number; mine: boolean };
  unread: number;
};

export async function GET(_req: NextRequest) {
  const me = await currentUser();
  if (!me) return err(401, "unauthorized");

  const rows = await db
    .select({
      fromUserId: tables.dmMessages.fromUserId,
      toUserId: tables.dmMessages.toUserId,
      body: tables.dmMessages.body,
      createdAt: tables.dmMessages.createdAt,
      readAt: tables.dmMessages.readAt,
    })
    .from(tables.dmMessages)
    .where(
      or(
        eq(tables.dmMessages.fromUserId, me.id),
        eq(tables.dmMessages.toUserId, me.id),
      ),
    )
    .orderBy(desc(tables.dmMessages.createdAt))
    .limit(500);

  // Fold by peer. `rows` is already newest-first, so the FIRST time we
  // see a peer id is that peer's latest message — later hits are older
  // history and we only use them for the unread tally.
  const byPeer = new Map<
    string,
    {
      lastMessage: { body: string; createdAt: number; mine: boolean };
      unread: number;
    }
  >();
  for (const r of rows) {
    const peerId = r.fromUserId === me.id ? r.toUserId : r.fromUserId;
    const existing = byPeer.get(peerId);
    if (!existing) {
      byPeer.set(peerId, {
        lastMessage: {
          body: r.body,
          createdAt: r.createdAt.getTime(),
          mine: r.fromUserId === me.id,
        },
        unread: r.toUserId === me.id && !r.readAt ? 1 : 0,
      });
    } else if (r.toUserId === me.id && !r.readAt) {
      existing.unread++;
    }
  }

  const peerIds = [...byPeer.keys()];
  if (peerIds.length === 0) return json({ threads: [] as ThreadRow[] });

  const peers = await db
    .select({
      id: tables.users.id,
      handle: tables.users.handle,
      name: tables.users.name,
      avatarData: tables.users.avatarData,
    })
    .from(tables.users)
    .where(inArray(tables.users.id, peerIds));
  const peerMap = new Map(peers.map((p) => [p.id, p]));

  const threads: ThreadRow[] = peerIds
    .map((pid) => {
      const p = peerMap.get(pid);
      const info = byPeer.get(pid);
      if (!p || !info) return null;
      return {
        peer: p,
        lastMessage: info.lastMessage,
        unread: info.unread,
      };
    })
    .filter((t): t is ThreadRow => t !== null)
    .sort((a, b) => b.lastMessage.createdAt - a.lastMessage.createdAt);

  return json({ threads });
}
