import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { db, tables } from "@/lib/db";
import { currentUser } from "@/lib/auth/user";
import { authorizeRoomView } from "@/lib/rooms/access";
import { roomMemberList } from "@/lib/rooms/members";
import { RoomView, type RoomViewData } from "@/components/room/room-view";

/**
 * Server-side fetch of the room + its live members so the first paint has
 * real data. Accepts either the room's cuid `id` or its slug.
 *
 * Access goes through the same `authorizeRoomView` gate as the API: a private
 * room renders only for its owner, an existing member, or a visitor arriving
 * with a valid `?invite=` code. Anyone else gets the 404 page — the SSR HTML
 * must not leak a private room's name, description or member list.
 */
export default async function RoomPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ invite?: string }>;
}) {
  const [{ id }, { invite }] = await Promise.all([params, searchParams]);
  const user = await currentUser();

  const access = await authorizeRoomView(decodeURIComponent(id), user?.id ?? null, invite ?? null);
  if (!access.ok) return notFound();

  const { room, role } = access;
  const [owner, members] = await Promise.all([
    db.query.users.findFirst({
      where: eq(tables.users.id, room.ownerId),
      columns: { id: true, name: true, handle: true },
    }),
    roomMemberList(room.id),
  ]);
  if (!owner) return notFound();

  const nowPlaying = room.nowPlayingTrackId
    ? await db.query.tracks.findFirst({ where: eq(tables.tracks.id, room.nowPlayingTrackId) })
    : null;

  const data: RoomViewData = {
    id: room.id,
    slug: room.slug,
    name: room.name,
    description: room.description ?? "",
    genre: room.genre,
    coverSeed: room.coverSeed ?? room.name,
    visibility: room.visibility,
    ownerId: room.ownerId,
    owner,
    // The invite code is a credential: it goes to the host only. Members and
    // invited guests get `null` and simply don't see the share affordance.
    inviteCode: role === "host" ? room.inviteCode : null,
    nowPlaying: nowPlaying
      ? {
          id: nowPlaying.id,
          title: nowPlaying.title,
          artist: nowPlaying.artist,
          album: nowPlaying.album ?? "",
          durationSec: Math.round(nowPlaying.durationMs / 1000),
          artworkUrl: nowPlaying.artworkUrl ?? undefined,
        }
      : null,
    members: members.map((m) => ({
      userId: m.userId,
      handle: m.handle,
      name: m.name,
      role: m.role,
    })),
  };

  return <RoomView data={data} />;
}
