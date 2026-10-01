import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db, tables } from "@/lib/db";

/**
 * Everything the profile page needs, computed from data we actually store —
 * follows, likes, playlists, artist-follows, room memberships. There is no
 * play-history table yet, so the "listening" block is derived from the user's
 * likes and is labelled as such; nothing here is fabricated.
 *
 * Queries are individually defensive (each falls back to an empty/zero result)
 * so a partial database can't blank the whole page.
 */

export type ProfileFriend = {
  id: string;
  handle: string;
  name: string;
  avatarData: string | null;
  /** True when the user is an active member of a room that's currently playing. */
  inRoom: boolean;
};

export type ProfileActivity = {
  kind: "like" | "join" | "playlist";
  title: string;
  subtitle: string;
  at: string; // ISO
  artworkUrl?: string | null;
};

export type ListeningProfile = {
  label: string;
  blurb: string;
  topArtist: string | null;
  likedTracks: number;
  distinctArtists: number;
  distinctAlbums: number;
  genres: { name: string; pct: number }[];
};

export type ProfileData = {
  counts: {
    followers: number;
    following: number;
    friends: number;
    liked: number;
    playlists: number;
    artists: number;
    albums: number;
    joinedRooms: number;
    cafes: number;
    hosted: number;
    chats: number;
  };
  friends: ProfileFriend[];
  mutualFriends: ProfileFriend[];
  mutualCount: number;
  isFollowing: boolean;
  isFollower: boolean;
  recent: ProfileActivity[];
  listening: ListeningProfile | null;
};

async function safe<T>(p: Promise<T>, fallback: T): Promise<T> {
  try {
    return await p;
  } catch {
    return fallback;
  }
}

async function scalarCount(query: Promise<{ n: number }[]>): Promise<number> {
  const rows = await safe(query, [] as { n: number }[]);
  return Number(rows[0]?.n ?? 0);
}

/** Mutual-follow ids for a user (people they follow who also follow them back). */
async function friendIdsOf(userId: string): Promise<string[]> {
  const rows = await safe(
    db.execute<{ id: string }>(sql`
      SELECT f1.followee_id AS id
      FROM ${tables.userFollows} f1
      JOIN ${tables.userFollows} f2
        ON f2.follower_id = f1.followee_id AND f2.followee_id = f1.follower_id
      WHERE f1.follower_id = ${userId}
    `),
    [] as { id: string }[],
  );
  return rows.map((r) => r.id);
}

async function usersByIds(ids: string[]): Promise<Omit<ProfileFriend, "inRoom">[]> {
  if (ids.length === 0) return [];
  return safe(
    db
      .select({
        id: tables.users.id,
        handle: tables.users.handle,
        name: tables.users.name,
        avatarData: tables.users.avatarData,
      })
      .from(tables.users)
      .where(inArray(tables.users.id, ids)),
    [],
  );
}

/** Subset of the given ids that are active members of a currently-playing room. */
async function inRoomIds(ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await safe(
    db
      .selectDistinct({ userId: tables.roomMembers.userId })
      .from(tables.roomMembers)
      .innerJoin(tables.rooms, eq(tables.rooms.id, tables.roomMembers.roomId))
      .where(
        and(
          inArray(tables.roomMembers.userId, ids),
          isNull(tables.roomMembers.leftAt),
          eq(tables.rooms.isPlaying, true),
        ),
      ),
    [],
  );
  return new Set(rows.map((r) => r.userId));
}

export async function getProfileData(
  userId: string,
  viewerId: string | null,
): Promise<ProfileData> {
  const isSelf = viewerId === userId;

  const [
    followers,
    following,
    liked,
    playlistsAll,
    playlistsPublic,
    artists,
    joinedRooms,
    cafes,
    hosted,
    chats,
    ownerFriendIds,
    viewerFriendIds,
    isFollowing,
    isFollower,
  ] = await Promise.all([
    scalarCount(
      db
        .select({ n: sql<number>`count(*)::int` })
        .from(tables.userFollows)
        .where(eq(tables.userFollows.followeeId, userId)),
    ),
    scalarCount(
      db
        .select({ n: sql<number>`count(*)::int` })
        .from(tables.userFollows)
        .where(eq(tables.userFollows.followerId, userId)),
    ),
    scalarCount(
      db
        .select({ n: sql<number>`count(*)::int` })
        .from(tables.likes)
        .where(eq(tables.likes.userId, userId)),
    ),
    scalarCount(
      db
        .select({ n: sql<number>`count(*)::int` })
        .from(tables.playlists)
        .where(eq(tables.playlists.ownerId, userId)),
    ),
    scalarCount(
      db
        .select({ n: sql<number>`count(*)::int` })
        .from(tables.playlists)
        .where(
          and(
            eq(tables.playlists.ownerId, userId),
            eq(tables.playlists.visibility, "public"),
          ),
        ),
    ),
    scalarCount(
      db
        .select({ n: sql<number>`count(*)::int` })
        .from(tables.artistFollows)
        .where(eq(tables.artistFollows.userId, userId)),
    ),
    // Joined rooms: active memberships in `room`-kind rooms. For a visitor we
    // only count public rooms so private-room membership isn't leaked.
    scalarCount(
      db
        .select({ n: sql<number>`count(*)::int` })
        .from(tables.roomMembers)
        .innerJoin(tables.rooms, eq(tables.rooms.id, tables.roomMembers.roomId))
        .where(
          and(
            eq(tables.roomMembers.userId, userId),
            isNull(tables.roomMembers.leftAt),
            eq(tables.rooms.kind, "room"),
            isSelf ? undefined : eq(tables.rooms.visibility, "public"),
          ),
        ),
    ),
    // Cafés are public venues, so the count is the same for self and visitors.
    scalarCount(
      db
        .select({ n: sql<number>`count(*)::int` })
        .from(tables.roomMembers)
        .innerJoin(tables.rooms, eq(tables.rooms.id, tables.roomMembers.roomId))
        .where(
          and(
            eq(tables.roomMembers.userId, userId),
            isNull(tables.roomMembers.leftAt),
            eq(tables.rooms.kind, "cafe"),
          ),
        ),
    ),
    // Hosted rooms — public ones for visitors, all for self.
    scalarCount(
      db
        .select({ n: sql<number>`count(*)::int` })
        .from(tables.rooms)
        .where(
          and(
            eq(tables.rooms.ownerId, userId),
            eq(tables.rooms.kind, "room"),
            isSelf ? undefined : eq(tables.rooms.visibility, "public"),
          ),
        ),
    ),
    // DM threads — private, only computed for the owner's own view.
    isSelf
      ? scalarCount(
          db
            .select({
              n: sql<number>`count(distinct case when ${tables.dmMessages.fromUserId} = ${userId} then ${tables.dmMessages.toUserId} else ${tables.dmMessages.fromUserId} end)::int`,
            })
            .from(tables.dmMessages)
            .where(
              sql`${tables.dmMessages.fromUserId} = ${userId} OR ${tables.dmMessages.toUserId} = ${userId}`,
            ),
        )
      : Promise.resolve(0),
    friendIdsOf(userId),
    viewerId && !isSelf ? friendIdsOf(viewerId) : Promise.resolve<string[]>([]),
    viewerId && !isSelf
      ? scalarCount(
          db
            .select({ n: sql<number>`count(*)::int` })
            .from(tables.userFollows)
            .where(
              and(
                eq(tables.userFollows.followerId, viewerId),
                eq(tables.userFollows.followeeId, userId),
              ),
            ),
        )
      : Promise.resolve(0),
    viewerId && !isSelf
      ? scalarCount(
          db
            .select({ n: sql<number>`count(*)::int` })
            .from(tables.userFollows)
            .where(
              and(
                eq(tables.userFollows.followerId, userId),
                eq(tables.userFollows.followeeId, viewerId),
              ),
            ),
        )
      : Promise.resolve(0),
  ]);

  // Distinct albums among the owner's likes — a real "albums in library" number.
  const albums = await scalarCount(
    db
      .select({ n: sql<number>`count(distinct ${tables.tracks.album})::int` })
      .from(tables.likes)
      .innerJoin(tables.tracks, eq(tables.tracks.id, tables.likes.trackId))
      .where(
        and(eq(tables.likes.userId, userId), sql`${tables.tracks.album} <> ''`),
      ),
  );

  // Friends list (capped) + their "in a room" status.
  const friendIdsCapped = ownerFriendIds.slice(0, 24);
  const friendRows = await usersByIds(friendIdsCapped);
  const activeSet = await inRoomIds(friendIdsCapped);
  // Preserve the mutual-query order (most relevant first is not guaranteed, so
  // just sort in-room people to the front for a livelier rail).
  const friends: ProfileFriend[] = friendRows
    .map((u) => ({ ...u, inRoom: activeSet.has(u.id) }))
    .sort((a, b) => Number(b.inRoom) - Number(a.inRoom));

  // Mutual friends between the viewer and this profile (visitor view only).
  const viewerFriendSet = new Set(viewerFriendIds);
  const mutualIds = ownerFriendIds.filter((id) => viewerFriendSet.has(id));
  const mutualRows = await usersByIds(mutualIds.slice(0, 12));
  const mutualFriends: ProfileFriend[] = mutualRows.map((u) => ({
    ...u,
    inRoom: false,
  }));

  // Recent activity (owner's own view). Merge likes + room joins + created
  // playlists, newest first. All are real, timestamped actions.
  let recent: ProfileActivity[] = [];
  if (isSelf) {
    const [likeRows, joinRows, plRows] = await Promise.all([
      safe(
        db
          .select({
            title: tables.tracks.title,
            artist: tables.tracks.artist,
            artworkUrl: tables.tracks.artworkUrl,
            at: tables.likes.createdAt,
          })
          .from(tables.likes)
          .innerJoin(tables.tracks, eq(tables.tracks.id, tables.likes.trackId))
          .where(eq(tables.likes.userId, userId))
          .orderBy(desc(tables.likes.createdAt))
          .limit(6),
        [],
      ),
      safe(
        db
          .select({
            name: tables.rooms.name,
            kind: tables.rooms.kind,
            at: tables.roomMembers.joinedAt,
          })
          .from(tables.roomMembers)
          .innerJoin(tables.rooms, eq(tables.rooms.id, tables.roomMembers.roomId))
          .where(eq(tables.roomMembers.userId, userId))
          .orderBy(desc(tables.roomMembers.joinedAt))
          .limit(6),
        [],
      ),
      safe(
        db
          .select({
            name: tables.playlists.name,
            at: tables.playlists.createdAt,
          })
          .from(tables.playlists)
          .where(eq(tables.playlists.ownerId, userId))
          .orderBy(desc(tables.playlists.createdAt))
          .limit(6),
        [],
      ),
    ]);

    recent = [
      ...likeRows.map<ProfileActivity>((r) => ({
        kind: "like",
        title: r.title,
        subtitle: r.artist,
        at: r.at.toISOString(),
        artworkUrl: r.artworkUrl,
      })),
      ...joinRows.map<ProfileActivity>((r) => ({
        kind: "join",
        title: `Joined ${r.name}`,
        subtitle: r.kind === "cafe" ? "Café" : "Room",
        at: r.at.toISOString(),
      })),
      ...plRows.map<ProfileActivity>((r) => ({
        kind: "playlist",
        title: `Created ${r.name}`,
        subtitle: "Playlist",
        at: r.at.toISOString(),
      })),
    ]
      .sort((a, b) => (a.at < b.at ? 1 : -1))
      .slice(0, 6);
  }

  // Listening profile derived from likes (owner's own view).
  let listening: ListeningProfile | null = null;
  if (isSelf) {
    const rows = await safe(
      db
        .select({
          artist: tables.tracks.artist,
          album: tables.tracks.album,
          genre: tables.tracks.genre,
        })
        .from(tables.likes)
        .innerJoin(tables.tracks, eq(tables.tracks.id, tables.likes.trackId))
        .where(eq(tables.likes.userId, userId))
        .limit(500),
      [],
    );
    listening = buildListening(rows);
  }

  return {
    counts: {
      followers,
      following,
      friends: ownerFriendIds.length,
      liked,
      playlists: isSelf ? playlistsAll : playlistsPublic,
      artists,
      albums,
      joinedRooms,
      cafes,
      hosted,
      chats,
    },
    friends,
    mutualFriends,
    mutualCount: mutualIds.length,
    isFollowing: isFollowing > 0,
    isFollower: isFollower > 0,
    recent,
    listening,
  };
}

/** Turn a bag of liked (artist, album, genre) rows into a taste summary. */
function buildListening(
  rows: { artist: string; album: string | null; genre: string | null }[],
): ListeningProfile {
  const artistCount = new Map<string, number>();
  const genreCount = new Map<string, number>();
  const albums = new Set<string>();

  for (const r of rows) {
    if (r.artist) artistCount.set(r.artist, (artistCount.get(r.artist) ?? 0) + 1);
    if (r.album) albums.add(r.album.toLowerCase());
    const g = (r.genre ?? "").trim();
    if (g) genreCount.set(g, (genreCount.get(g) ?? 0) + 1);
  }

  const topArtist =
    [...artistCount.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;

  const genreTotal = [...genreCount.values()].reduce((a, b) => a + b, 0);
  const genres = [...genreCount.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([name, n]) => ({
      name,
      pct: genreTotal > 0 ? Math.round((n / genreTotal) * 100) : 0,
    }));

  // A light-touch "taste" label. Derived only from real data: the dominant
  // liked genre when we have genre coverage, otherwise a volume-based label.
  let label = "Getting started";
  let blurb = "Like some tracks and your taste profile will take shape.";
  if (rows.length > 0) {
    const topGenre = genres[0]?.name;
    if (topGenre) {
      label = `${topGenre} lover`;
      blurb = `Most of your likes lean ${topGenre.toLowerCase()}.`;
    } else if (artistCount.size >= 8) {
      label = "Genre hopper";
      blurb = "Your likes span a lot of different artists.";
    } else {
      label = "Curating a sound";
      blurb = "Your library is starting to have a shape.";
    }
  }

  return {
    label,
    blurb,
    topArtist,
    likedTracks: rows.length,
    distinctArtists: artistCount.size,
    distinctAlbums: albums.size,
    genres,
  };
}
