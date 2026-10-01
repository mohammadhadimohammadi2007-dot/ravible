import { and, asc, count, desc, eq, inArray, sql, sum } from "drizzle-orm";
import { db, tables } from "@/lib/db";
import type { Song } from "@/lib/mock-data";
import { warmFilePaths } from "@/lib/tg-stream";
import { playlistTitle } from "@/lib/utils";

/* ─── Types ─────────────────────────────────────────────────────────── */

export type PlaylistRow = typeof tables.playlists.$inferSelect;

export type PlaylistSummary = {
  id: string;
  name: string;
  description: string;
  coverData: string | null;
  coverSeed: string;
  visibility: "public" | "unlisted" | "private";
  trackCount: number;
  durationMs: number;
  updatedAt: string;
  ownerHandle: string;
  /** Only set when the caller asks for follow-annotated listings. */
  followed?: boolean;
  /** Whether the caller owns this playlist. Present in mixed owned+followed lists. */
  isOwner?: boolean;
};

export type PlaylistDetail = PlaylistSummary & {
  createdAt: string;
  importSource: string | null;
  tracks: Array<Song & { position: number; addedAt: string }>;
  followerCount: number;
  followed: boolean;
};

/* ─── Constants ─────────────────────────────────────────────────────── */

/**
 * Track positions use gaps of POSITION_STEP so an insert-between-two-rows
 * op only writes ONE row. When the gap between neighbours falls below 2 we
 * renumber the whole list — amortised O(n) over many moves.
 */
export const POSITION_STEP = 1000;

/** Cap the number of playlists a single user can own to protect the DB. */
export const MAX_PLAYLISTS_PER_USER = 200;
/** Cap tracks per playlist — Spotify's own limit is 10 000. We're smaller. */
export const MAX_TRACKS_PER_PLAYLIST = 2000;

/* ─── Reads ─────────────────────────────────────────────────────────── */

/**
 * List a user's playlists, newest-updated first. Track counts + total
 * duration are rolled up in one small follow-up GROUP BY so we don't N+1,
 * without needing raw-SQL LATERAL joins. Two round-trips vs. one is fine
 * at this scale (< 200 playlists per user by policy).
 */
export async function listUserPlaylists(userId: string): Promise<PlaylistSummary[]> {
  const base = await db
    .select({
      id: tables.playlists.id,
      name: tables.playlists.name,
      description: tables.playlists.description,
      coverData: tables.playlists.coverData,
      coverSeed: tables.playlists.coverSeed,
      visibility: tables.playlists.visibility,
      updatedAt: tables.playlists.updatedAt,
      ownerHandle: tables.users.handle,
    })
    .from(tables.playlists)
    .innerJoin(tables.users, eq(tables.users.id, tables.playlists.ownerId))
    .where(eq(tables.playlists.ownerId, userId))
    .orderBy(desc(tables.playlists.updatedAt))
    .limit(MAX_PLAYLISTS_PER_USER);

  if (base.length === 0) return [];

  const ids = base.map((p) => p.id);
  const aggs = await db
    .select({
      playlistId: tables.playlistTracks.playlistId,
      trackCount: count(tables.playlistTracks.trackId),
      durationMs: sum(tables.tracks.durationMs),
    })
    .from(tables.playlistTracks)
    .innerJoin(tables.tracks, eq(tables.tracks.id, tables.playlistTracks.trackId))
    .where(inArray(tables.playlistTracks.playlistId, ids))
    .groupBy(tables.playlistTracks.playlistId);

  const aggMap = new Map(
    aggs.map((a) => [a.playlistId, {
      trackCount: Number(a.trackCount),
      durationMs: Number(a.durationMs ?? 0),
    }]),
  );

  return base.map((p) => {
    const a = aggMap.get(p.id);
    return {
      id: p.id,
      name: p.name,
      description: p.description,
      coverData: p.coverData,
      coverSeed: p.coverSeed,
      visibility: p.visibility,
      trackCount: a?.trackCount ?? 0,
      durationMs: a?.durationMs ?? 0,
      updatedAt: p.updatedAt.toISOString(),
      ownerHandle: p.ownerHandle,
    };
  });
}

/**
 * List the public playlists of one specific user, for their profile page.
 * `unlisted` is deliberately excluded — those are link-only. `private` too.
 * Aggregates track counts / durations the same way listUserPlaylists does.
 */
export async function listPublicPlaylistsOf(userId: string): Promise<PlaylistSummary[]> {
  const base = await db
    .select({
      id: tables.playlists.id,
      name: tables.playlists.name,
      description: tables.playlists.description,
      coverData: tables.playlists.coverData,
      coverSeed: tables.playlists.coverSeed,
      visibility: tables.playlists.visibility,
      updatedAt: tables.playlists.updatedAt,
      ownerHandle: tables.users.handle,
    })
    .from(tables.playlists)
    .innerJoin(tables.users, eq(tables.users.id, tables.playlists.ownerId))
    .where(and(
      eq(tables.playlists.ownerId, userId),
      eq(tables.playlists.visibility, "public"),
    ))
    .orderBy(desc(tables.playlists.updatedAt))
    .limit(MAX_PLAYLISTS_PER_USER);

  if (base.length === 0) return [];

  const ids = base.map((p) => p.id);
  const aggs = await db
    .select({
      playlistId: tables.playlistTracks.playlistId,
      trackCount: count(tables.playlistTracks.trackId),
      durationMs: sum(tables.tracks.durationMs),
    })
    .from(tables.playlistTracks)
    .innerJoin(tables.tracks, eq(tables.tracks.id, tables.playlistTracks.trackId))
    .where(inArray(tables.playlistTracks.playlistId, ids))
    .groupBy(tables.playlistTracks.playlistId);

  const aggMap = new Map(
    aggs.map((a) => [a.playlistId, {
      trackCount: Number(a.trackCount),
      durationMs: Number(a.durationMs ?? 0),
    }]),
  );

  return base.map((p) => {
    const a = aggMap.get(p.id);
    return {
      id: p.id,
      name: p.name,
      description: p.description,
      coverData: p.coverData,
      coverSeed: p.coverSeed,
      visibility: p.visibility,
      trackCount: a?.trackCount ?? 0,
      durationMs: a?.durationMs ?? 0,
      updatedAt: p.updatedAt.toISOString(),
      ownerHandle: p.ownerHandle,
    };
  });
}

/**
 * List playlists the caller has followed but does NOT own. Same shape as
 * listUserPlaylists so the two lists can be rendered side by side.
 */
export async function listFollowedPlaylists(userId: string): Promise<PlaylistSummary[]> {
  const base = await db
    .select({
      id: tables.playlists.id,
      name: tables.playlists.name,
      description: tables.playlists.description,
      coverData: tables.playlists.coverData,
      coverSeed: tables.playlists.coverSeed,
      visibility: tables.playlists.visibility,
      updatedAt: tables.playlists.updatedAt,
      ownerHandle: tables.users.handle,
      followedAt: tables.playlistFollows.followedAt,
    })
    .from(tables.playlistFollows)
    .innerJoin(tables.playlists, eq(tables.playlists.id, tables.playlistFollows.playlistId))
    .innerJoin(tables.users, eq(tables.users.id, tables.playlists.ownerId))
    .where(eq(tables.playlistFollows.userId, userId))
    .orderBy(desc(tables.playlistFollows.followedAt));

  if (base.length === 0) return [];

  const ids = base.map((p) => p.id);
  const aggs = await db
    .select({
      playlistId: tables.playlistTracks.playlistId,
      trackCount: count(tables.playlistTracks.trackId),
      durationMs: sum(tables.tracks.durationMs),
    })
    .from(tables.playlistTracks)
    .innerJoin(tables.tracks, eq(tables.tracks.id, tables.playlistTracks.trackId))
    .where(inArray(tables.playlistTracks.playlistId, ids))
    .groupBy(tables.playlistTracks.playlistId);

  const aggMap = new Map(
    aggs.map((a) => [a.playlistId, {
      trackCount: Number(a.trackCount),
      durationMs: Number(a.durationMs ?? 0),
    }]),
  );

  return base.map((p) => {
    const a = aggMap.get(p.id);
    return {
      id: p.id,
      name: p.name,
      description: p.description,
      coverData: p.coverData,
      coverSeed: p.coverSeed,
      visibility: p.visibility,
      trackCount: a?.trackCount ?? 0,
      durationMs: a?.durationMs ?? 0,
      updatedAt: p.updatedAt.toISOString(),
      ownerHandle: p.ownerHandle,
      followed: true,
    };
  });
}

/**
 * Load one playlist plus every track, in order. Public / unlisted playlists
 * can be viewed by anyone with the link; private ones require the caller to
 * own the playlist. Returns null if the row doesn't exist OR the caller is
 * not allowed to see it (we don't leak existence).
 */
export async function loadPlaylist(
  playlistId: string,
  viewerId: string | null,
): Promise<PlaylistDetail | null> {
  const [row] = await db
    .select({
      playlist: tables.playlists,
      ownerHandle: tables.users.handle,
    })
    .from(tables.playlists)
    .innerJoin(tables.users, eq(tables.users.id, tables.playlists.ownerId))
    .where(eq(tables.playlists.id, playlistId))
    .limit(1);
  if (!row) return null;
  const p = row.playlist;
  if (p.visibility === "private" && p.ownerId !== viewerId) return null;

  const items = await db
    .select({
      position: tables.playlistTracks.position,
      addedAt: tables.playlistTracks.addedAt,
      track: tables.tracks,
    })
    .from(tables.playlistTracks)
    .innerJoin(tables.tracks, eq(tables.tracks.id, tables.playlistTracks.trackId))
    .where(eq(tables.playlistTracks.playlistId, playlistId))
    .orderBy(asc(tables.playlistTracks.position));

  const [{ value: followerCount }] = await db
    .select({ value: count() })
    .from(tables.playlistFollows)
    .where(eq(tables.playlistFollows.playlistId, playlistId));

  let followed = false;
  if (viewerId && viewerId !== p.ownerId) {
    const [fr] = await db
      .select({ userId: tables.playlistFollows.userId })
      .from(tables.playlistFollows)
      .where(and(
        eq(tables.playlistFollows.playlistId, playlistId),
        eq(tables.playlistFollows.userId, viewerId),
      ))
      .limit(1);
    followed = !!fr;
  }

  // Fire-and-forget: warm Telegram file_paths for any tg uploads in this
  // playlist so playback click-to-first-byte skips the getFile hop.
  warmFilePaths(items.filter((it) => it.track.source === "tg").map((it) => it.track.sourceUri ?? null));

  const tracks = items.map((it) => {
    const isTgUpload = it.track.source === "tg";
    // Telegram-hosted tracks resolve through /api/tg-stream/<trackId>, which
    // proxies bytes from api.telegram.org and gates on playlist visibility.
    const streamUrl = isTgUpload
      ? `/api/tg-stream/${encodeURIComponent(it.track.id)}`
      : `/api/tracks/stream?q=${encodeURIComponent(`${it.track.title} ${it.track.artist}`)}` +
        `&t=${encodeURIComponent(it.track.id)}` +
        `&title=${encodeURIComponent(it.track.title)}` +
        `&artist=${encodeURIComponent(it.track.artist)}` +
        `&d=${Math.round(it.track.durationMs / 1000)}`;
    return {
      id: it.track.id,
      title: it.track.title,
      artist: it.track.artist,
      album: it.track.album ?? "",
      durationSec: Math.round(it.track.durationMs / 1000),
      genre: it.track.genre ?? "Music",
      artworkUrl: it.track.artworkUrl ?? undefined,
      previewUrl: it.track.source === "itunes" ? (it.track.sourceUri ?? undefined) : undefined,
      streamUrl,
      position: it.position,
      addedAt: it.addedAt.toISOString(),
    };
  });
  const durationMs = items.reduce((n, it) => n + it.track.durationMs, 0);

  return {
    id: p.id,
    name: p.name,
    description: p.description,
    coverData: p.coverData,
    coverSeed: p.coverSeed,
    visibility: p.visibility,
    trackCount: items.length,
    durationMs,
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
    importSource: p.importSource,
    ownerHandle: row.ownerHandle,
    tracks,
    followerCount: Number(followerCount ?? 0),
    followed,
  };
}

/**
 * Follow a public playlist. Owner can't follow their own; unlisted and
 * private are refused. Returns `{ ok, alreadyFollowed }`.
 */
export async function followPlaylist(input: {
  userId: string;
  playlistId: string;
}): Promise<{ ok: true; alreadyFollowed: boolean; ownerId: string } | { ok: false; error: string }> {
  const [pl] = await db
    .select({ id: tables.playlists.id, ownerId: tables.playlists.ownerId, visibility: tables.playlists.visibility })
    .from(tables.playlists)
    .where(eq(tables.playlists.id, input.playlistId))
    .limit(1);
  if (!pl) return { ok: false, error: "not_found" };
  if (pl.ownerId === input.userId) return { ok: false, error: "cannot_follow_own" };
  if (pl.visibility !== "public") return { ok: false, error: "not_public" };

  const inserted = await db
    .insert(tables.playlistFollows)
    .values({ userId: input.userId, playlistId: input.playlistId })
    .onConflictDoNothing()
    .returning();

  return { ok: true, alreadyFollowed: inserted.length === 0, ownerId: pl.ownerId };
}

export async function unfollowPlaylist(input: {
  userId: string;
  playlistId: string;
}): Promise<boolean> {
  const [row] = await db
    .delete(tables.playlistFollows)
    .where(and(
      eq(tables.playlistFollows.userId, input.userId),
      eq(tables.playlistFollows.playlistId, input.playlistId),
    ))
    .returning({ userId: tables.playlistFollows.userId });
  return !!row;
}

/* ─── Writes ────────────────────────────────────────────────────────── */

export async function createPlaylist(input: {
  ownerId: string;
  name: string;
  description?: string;
  coverData?: string | null;
  visibility?: "public" | "unlisted" | "private";
  importSource?: string;
  importSourceId?: string;
}): Promise<PlaylistRow> {
  // Cap ownership. The COUNT and the INSERT share one transaction with the
  // owner's user row locked, so N concurrent creates can't all read the same
  // pre-insert total and all slip past the cap.
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT id FROM ${tables.users} WHERE id = ${input.ownerId} FOR UPDATE`);

    const [{ value: total }] = await tx
      .select({ value: count() })
      .from(tables.playlists)
      .where(eq(tables.playlists.ownerId, input.ownerId));
    if (total >= MAX_PLAYLISTS_PER_USER) {
      throw new PlaylistError("playlist_cap", `You've reached the ${MAX_PLAYLISTS_PER_USER}-playlist limit.`);
    }

    const [row] = await tx
      .insert(tables.playlists)
      .values({
        ownerId: input.ownerId,
        // Imports pass the source's title straight through, unvalidated —
        // an untitled Spotify list used to land here as a blank name.
        name: playlistTitle(input.name).slice(0, 120),
        description: (input.description ?? "").slice(0, 2000),
        coverData: input.coverData ?? null,
        coverSeed: input.name || "playlist",
        visibility: input.visibility ?? "private",
        importSource: input.importSource,
        importSourceId: input.importSourceId,
      })
      .returning();
    return row;
  });
}

export async function updatePlaylist(
  playlistId: string,
  ownerId: string,
  patch: {
    name?: string;
    description?: string;
    coverData?: string | null;
    visibility?: "public" | "unlisted" | "private";
  },
): Promise<PlaylistRow | null> {
  const set: Partial<typeof tables.playlists.$inferInsert> = { updatedAt: new Date() };
  if (patch.name !== undefined) set.name = patch.name.trim().slice(0, 120);
  if (patch.description !== undefined) set.description = patch.description.slice(0, 2000);
  if (patch.coverData !== undefined) set.coverData = patch.coverData;
  if (patch.visibility !== undefined) set.visibility = patch.visibility;

  const [row] = await db
    .update(tables.playlists)
    .set(set)
    .where(and(eq(tables.playlists.id, playlistId), eq(tables.playlists.ownerId, ownerId)))
    .returning();
  return row ?? null;
}

export async function deletePlaylist(playlistId: string, ownerId: string): Promise<boolean> {
  const [row] = await db
    .delete(tables.playlists)
    .where(and(eq(tables.playlists.id, playlistId), eq(tables.playlists.ownerId, ownerId)))
    .returning({ id: tables.playlists.id });
  return !!row;
}

/**
 * Append a track. Track row is expected to already exist (search/like flow
 * upserts it before this is called). Returns false if the playlist already
 * contains the track — the (playlistId, trackId) composite PK enforces
 * uniqueness at the DB level too.
 */
export async function addTrackToPlaylist(input: {
  playlistId: string;
  ownerId: string;
  trackId: string;
  addedBy: string;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const [pl] = await db
    .select({ id: tables.playlists.id })
    .from(tables.playlists)
    .where(and(eq(tables.playlists.id, input.playlistId), eq(tables.playlists.ownerId, input.ownerId)))
    .limit(1);
  if (!pl) return { ok: false, error: "not_found" };

  // Count + position + insert under the playlist row's lock. Two concurrent
  // adds used to be able to compute the same `nextPos`, producing duplicate
  // positions and a queue whose order depended on which row the sort happened
  // to visit first.
  const inserted = await db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT id FROM ${tables.playlists} WHERE id = ${input.playlistId} FOR UPDATE`,
    );

    const [{ value: n }] = await tx
      .select({ value: count() })
      .from(tables.playlistTracks)
      .where(eq(tables.playlistTracks.playlistId, input.playlistId));
    if (n >= MAX_TRACKS_PER_PLAYLIST) return "full" as const;

    // Derive the next position from the actual maximum, not the row count —
    // a count goes stale the moment anything is removed from the middle.
    const [tail] = await tx
      .select({ position: tables.playlistTracks.position })
      .from(tables.playlistTracks)
      .where(eq(tables.playlistTracks.playlistId, input.playlistId))
      .orderBy(desc(tables.playlistTracks.position))
      .limit(1);

    return tx
      .insert(tables.playlistTracks)
      .values({
        playlistId: input.playlistId,
        trackId: input.trackId,
        addedByUserId: input.addedBy,
        position: (tail?.position ?? 0) + POSITION_STEP,
      })
      .onConflictDoNothing()
      .returning({ pos: tables.playlistTracks.position });
  });

  if (inserted === "full") return { ok: false, error: "playlist_full" };
  if (inserted.length === 0) return { ok: false, error: "already_in_playlist" };

  await db
    .update(tables.playlists)
    .set({ updatedAt: new Date() })
    .where(eq(tables.playlists.id, input.playlistId));
  return { ok: true };
}

export async function removeTrackFromPlaylist(input: {
  playlistId: string;
  ownerId: string;
  trackId: string;
}): Promise<boolean> {
  const [pl] = await db
    .select({ id: tables.playlists.id })
    .from(tables.playlists)
    .where(and(eq(tables.playlists.id, input.playlistId), eq(tables.playlists.ownerId, input.ownerId)))
    .limit(1);
  if (!pl) return false;

  const [row] = await db
    .delete(tables.playlistTracks)
    .where(
      and(
        eq(tables.playlistTracks.playlistId, input.playlistId),
        eq(tables.playlistTracks.trackId, input.trackId),
      ),
    )
    .returning({ trackId: tables.playlistTracks.trackId });
  if (!row) return false;

  await db
    .update(tables.playlists)
    .set({ updatedAt: new Date() })
    .where(eq(tables.playlists.id, input.playlistId));
  return true;
}

/**
 * Move a single track to a new index. Uses gap positioning so we only
 * rewrite ONE row unless neighbours are already tightly packed, in which
 * case we renumber the list in a single UPDATE.
 */
export async function reorderPlaylistTrack(input: {
  playlistId: string;
  ownerId: string;
  trackId: string;
  toIndex: number;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const [pl] = await db
    .select({ id: tables.playlists.id })
    .from(tables.playlists)
    .where(and(eq(tables.playlists.id, input.playlistId), eq(tables.playlists.ownerId, input.ownerId)))
    .limit(1);
  if (!pl) return { ok: false, error: "not_found" };

  const items = await db
    .select({
      trackId: tables.playlistTracks.trackId,
      position: tables.playlistTracks.position,
    })
    .from(tables.playlistTracks)
    .where(eq(tables.playlistTracks.playlistId, input.playlistId))
    .orderBy(asc(tables.playlistTracks.position));

  const currentIndex = items.findIndex((it) => it.trackId === input.trackId);
  if (currentIndex < 0) return { ok: false, error: "not_in_playlist" };
  const clamped = Math.max(0, Math.min(input.toIndex, items.length - 1));
  if (clamped === currentIndex) return { ok: true };

  const without = items.filter((_, i) => i !== currentIndex);
  const before = without[clamped - 1]?.position;
  const after = without[clamped]?.position;

  let newPos: number;
  if (before === undefined) newPos = (after ?? POSITION_STEP * 2) - POSITION_STEP;
  else if (after === undefined) newPos = before + POSITION_STEP;
  else if (after - before > 1) newPos = Math.floor((before + after) / 2);
  else {
    // Gaps collapsed — renumber everything, place the moved track at
    // its intended index, then set nice round positions in one UPDATE
    // per row inside a transaction. n ≤ MAX_TRACKS_PER_PLAYLIST so this
    // is bounded.
    const reordered = [...without];
    reordered.splice(clamped, 0, items[currentIndex]);
    await db.transaction(async (tx) => {
      for (let i = 0; i < reordered.length; i++) {
        await tx
          .update(tables.playlistTracks)
          .set({ position: (i + 1) * POSITION_STEP })
          .where(
            and(
              eq(tables.playlistTracks.playlistId, input.playlistId),
              eq(tables.playlistTracks.trackId, reordered[i].trackId),
            ),
          );
      }
    });
    await db
      .update(tables.playlists)
      .set({ updatedAt: new Date() })
      .where(eq(tables.playlists.id, input.playlistId));
    return { ok: true };
  }

  await db
    .update(tables.playlistTracks)
    .set({ position: newPos })
    .where(
      and(
        eq(tables.playlistTracks.playlistId, input.playlistId),
        eq(tables.playlistTracks.trackId, input.trackId),
      ),
    );
  await db
    .update(tables.playlists)
    .set({ updatedAt: new Date() })
    .where(eq(tables.playlists.id, input.playlistId));
  return { ok: true };
}

/* ─── Errors ────────────────────────────────────────────────────────── */

export class PlaylistError extends Error {
  constructor(public code: string, message: string) {
    super(message);
    this.name = "PlaylistError";
  }
}

