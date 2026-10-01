import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import { db, tables } from "@/lib/db";
import { currentUser } from "@/lib/auth/user";
import { err, json } from "@/lib/http";

/**
 * GET /api/notifications/feed
 *
 * The unified activity feed behind the bell. It braids together three
 * sources the plain `/api/notifications` badge endpoint never surfaced:
 *
 *   • "activity"  — rows from the `notifications` table (someone followed
 *                   you, someone followed a playlist of yours). These are
 *                   the items that carry the unread state.
 *   • "messages"  — unread inbound DMs, folded to one item per sender with
 *                   a short preview. Sourced live from `dm_messages` rather
 *                   than the notifications table so the count always agrees
 *                   with the People inbox.
 *   • "releases"  — recent albums from the artists you follow. There is no
 *                   per-user "seen" marker for these, so they are always
 *                   rendered as already-read discovery items and never move
 *                   the unread badge; we only keep albums tagged with the
 *                   current or previous year so the list reads as "new".
 *
 * Everything is merged, sorted newest-first and capped. `badgeCount` is the
 * number the bell shows: unread activity + unread DMs (releases excluded).
 *
 * Anonymous → 401. Every read is best-effort: a partly-migrated deploy that
 * is missing one table should still return the other sources rather than
 * 500 the whole bell.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Actor = {
  id: string;
  handle: string | null;
  name: string | null;
  avatarData: string | null;
};

type FeedItem =
  | {
      kind: "follow" | "playlist_follow";
      id: string;
      createdAt: number;
      readAt: number | null;
      actor: Actor | null;
      entityId: string | null;
    }
  | {
      kind: "dm";
      id: string;
      createdAt: number;
      readAt: number | null;
      actor: Actor | null;
      preview: string;
      unread: number;
    }
  | {
      kind: "release";
      id: string;
      createdAt: number;
      readAt: number | null; // now a real notification — unread until the center is opened
      artist: { slug: string; name: string; image: string | null };
      album: { id: string; title: string; coverUrl: string | null; year: string | null };
    };

type AlbumJson = {
  id?: string;
  title?: string;
  coverUrl?: string | null;
  year?: string | null;
  // Full iTunes release timestamp when we have it (ISO 8601). Older cache
  // rows written before this field existed only carry `year`.
  releaseDate?: string | null;
};

export async function GET() {
  const me = await currentUser();
  if (!me) return err(401, "unauthorized");

  const items: FeedItem[] = [];
  let activityUnread = 0;
  let dmUnread = 0;

  // Release notification rows are enriched after the main query — the
  // notifications table only stores `slug::albumId` in entityId, so the album
  // title / cover / artist name are looked up from the artists cache in one
  // extra round trip below.
  type PendingRelease = {
    id: string;
    slug: string;
    albumId: string;
    createdAt: number;
    readAt: number | null;
  };
  const pendingReleases: PendingRelease[] = [];

  /* ── Activity: rows from the notifications table ──────────────────── */
  try {
    const rows = await db
      .select({
        id: tables.notifications.id,
        kind: tables.notifications.kind,
        entityId: tables.notifications.entityId,
        createdAt: tables.notifications.createdAt,
        readAt: tables.notifications.readAt,
        actorId: tables.users.id,
        actorHandle: tables.users.handle,
        actorName: tables.users.name,
        actorAvatar: tables.users.avatarData,
      })
      .from(tables.notifications)
      .leftJoin(tables.users, eq(tables.notifications.actorId, tables.users.id))
      .where(eq(tables.notifications.userId, me.id))
      .orderBy(desc(tables.notifications.createdAt))
      .limit(40);

    for (const r of rows) {
      if (!r.readAt) activityUnread++;

      if (r.kind === "release") {
        // entityId is "slug::albumId" — defer to the enrichment pass.
        const sep = r.entityId?.indexOf("::") ?? -1;
        if (r.entityId && sep > 0) {
          pendingReleases.push({
            id: r.id,
            slug: r.entityId.slice(0, sep),
            albumId: r.entityId.slice(sep + 2),
            createdAt: r.createdAt.getTime(),
            readAt: r.readAt ? r.readAt.getTime() : null,
          });
        }
        continue;
      }

      const kind = r.kind === "playlist_follow" ? "playlist_follow" : "follow";
      items.push({
        kind,
        id: r.id,
        createdAt: r.createdAt.getTime(),
        readAt: r.readAt ? r.readAt.getTime() : null,
        entityId: r.entityId,
        actor: r.actorId
          ? {
              id: r.actorId,
              handle: r.actorHandle,
              name: r.actorName,
              avatarData: r.actorAvatar ?? null,
            }
          : null,
      });
    }
  } catch (e) {
    console.warn("[notifications/feed] activity read failed", (e as Error).message);
  }

  /* ── Messages: unread inbound DMs, one item per sender ────────────── */
  try {
    const rows = await db
      .select({
        fromUserId: tables.dmMessages.fromUserId,
        body: tables.dmMessages.body,
        createdAt: tables.dmMessages.createdAt,
      })
      .from(tables.dmMessages)
      .where(and(eq(tables.dmMessages.toUserId, me.id), isNull(tables.dmMessages.readAt)))
      .orderBy(desc(tables.dmMessages.createdAt))
      .limit(200);

    // Fold newest-first: first hit per sender is their latest unread line.
    const byPeer = new Map<string, { preview: string; createdAt: number; unread: number }>();
    for (const r of rows) {
      dmUnread++;
      const existing = byPeer.get(r.fromUserId);
      if (!existing) {
        byPeer.set(r.fromUserId, {
          preview: r.body,
          createdAt: r.createdAt.getTime(),
          unread: 1,
        });
      } else {
        existing.unread++;
      }
    }

    const peerIds = [...byPeer.keys()];
    if (peerIds.length > 0) {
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

      for (const pid of peerIds) {
        const info = byPeer.get(pid)!;
        const peer = peerMap.get(pid);
        if (!peer) continue;
        items.push({
          kind: "dm",
          id: `dm:${pid}`,
          createdAt: info.createdAt,
          readAt: null,
          actor: peer,
          preview: info.preview,
          unread: info.unread,
        });
      }
    }
  } catch (e) {
    console.warn("[notifications/feed] dm read failed", (e as Error).message);
  }

  /* ── Releases: enrich the release notifications from the artists cache ─ */
  // The poller (lib/release-poller.ts) writes release rows as they drop; here
  // we just turn each stored `slug::albumId` into a renderable, playable item.
  if (pendingReleases.length > 0) {
    try {
      const slugs = [...new Set(pendingReleases.map((p) => p.slug))];
      const artistRows = await db
        .select({
          slug: tables.artists.slug,
          name: tables.artists.name,
          image: tables.artists.image,
          albums: tables.artists.albums,
        })
        .from(tables.artists)
        .where(inArray(tables.artists.slug, slugs));

      const artistBySlug = new Map(artistRows.map((a) => [a.slug, a]));

      for (const p of pendingReleases) {
        const artist = artistBySlug.get(p.slug);
        const albums = (Array.isArray(artist?.albums) ? artist!.albums : []) as AlbumJson[];
        const album = albums.find((al) => al?.id === p.albumId);
        // If the album has aged out of the cached list, still show the ping
        // with a graceful fallback title so the notification isn't lost.
        items.push({
          kind: "release",
          id: p.id,
          createdAt: p.createdAt,
          readAt: p.readAt,
          artist: {
            slug: p.slug,
            name: artist?.name ?? p.slug,
            image: artist?.image ?? null,
          },
          album: {
            id: p.albumId,
            title: album?.title ? String(album.title) : "New release",
            coverUrl: album?.coverUrl ?? null,
            year: album?.year != null ? String(album.year) : null,
          },
        });
      }
    } catch (e) {
      console.warn("[notifications/feed] release enrich failed", (e as Error).message);
    }
  }

  // Merge, newest first, and cap the payload.
  items.sort((x, y) => y.createdAt - x.createdAt);
  const capped = items.slice(0, 50);

  return json({
    badgeCount: activityUnread + dmUnread,
    unreadActivity: activityUnread,
    unreadMessages: dmUnread,
    items: capped,
  });
}
