"use client";

import Link from "next/link";
import { Disc3, ListMusic, MessageCircle, Play, UserPlus } from "lucide-react";
import { Avatar } from "@/components/avatar";
import { usePlayer, useToasts } from "@/lib/store";
import { cn } from "@/lib/utils";
import type { Song } from "@/lib/mock-data";

/**
 * The shared renderer for the activity feed behind the bell. Both surfaces
 * consume it: the desktop popover (`NotificationsPopover`) and the phone's
 * full-page `/notifications` route. Keeping the row markup in one place means
 * the two never drift apart — they differ only in the chrome around this list.
 *
 * Items arrive already merged and sorted from `/api/notifications/feed`; this
 * component is pure presentation. `onNavigate` lets the popover close itself
 * when a row is followed (the page passes nothing).
 */

export type Actor = {
  id: string;
  handle: string | null;
  name: string | null;
  avatarData: string | null;
};

export type FeedItem =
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
      readAt: number | null;
      artist: { slug: string; name: string; image: string | null };
      album: { id: string; title: string; coverUrl: string | null; year: string | null };
    };

/** Compact "3m" / "5h" / "2d" / "Mar 4" relative timestamp. */
function timeAgo(ts: number): string {
  const diff = Date.now() - ts;
  const m = Math.floor(diff / 60_000);
  if (m < 1) return "now";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  const d = Math.floor(h / 24);
  if (d < 7) return `${d}d`;
  return new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function actorName(a: Actor | null): string {
  return a?.name || (a?.handle ? `@${a.handle}` : "Someone");
}

function KindBadge({ kind }: { kind: FeedItem["kind"] }) {
  const map = {
    follow: { Icon: UserPlus, tint: "bg-iris-500/90" },
    playlist_follow: { Icon: ListMusic, tint: "bg-mint-500/90" },
    dm: { Icon: MessageCircle, tint: "bg-blush-500/90" },
    release: { Icon: Disc3, tint: "bg-amber-500/90" },
  } as const;
  const { Icon, tint } = map[kind];
  return (
    <span
      className={cn(
        "absolute -bottom-0.5 -right-0.5 h-4 w-4 grid place-items-center rounded-full text-white ring-2 ring-ink-950",
        tint,
      )}
    >
      <Icon size={9} strokeWidth={2.5} />
    </span>
  );
}

/** Map an album track (from `/api/albums/:id`) into a playable Song. */
type AlbumTrack = {
  id: string;
  title: string;
  durationSec: number;
  previewUrl: string | null;
  artworkUrl: string | null;
  album: string;
  artist: string;
};
function trackToSong(
  t: AlbumTrack,
  a: { artist: string; title: string; genre: string | null },
): Song {
  const artist = t.artist || a.artist;
  return {
    id: t.id,
    title: t.title,
    artist,
    album: t.album || a.title,
    artworkUrl: t.artworkUrl ?? undefined,
    previewUrl: t.previewUrl ?? undefined,
    // Same convention the album page uses — the engine hits /api/tracks/stream
    // first and falls back to the preview.
    streamUrl: `/api/tracks/stream?q=${encodeURIComponent(`${t.title} ${artist}`)}`,
    durationSec: t.durationSec,
    genre: a.genre ?? "",
  };
}

function Row({ item, onNavigate }: { item: FeedItem; onNavigate?: () => void }) {
  const unread = item.readAt == null;
  const playAll = usePlayer((s) => s.playAll);
  const push = useToasts((s) => s.push);

  // A release row isn't a link — clicking it starts the album playing in
  // place (matching "tap the release, the song plays"). We fetch the album's
  // tracks on demand, queue them, and toast what's spinning up.
  const playRelease = async (albumId: string, artistName: string) => {
    onNavigate?.();
    try {
      const r = await fetch(`/api/albums/${encodeURIComponent(albumId)}`, {
        cache: "no-store",
      });
      if (!r.ok) throw new Error(String(r.status));
      const body = (await r.json()) as {
        title: string;
        artist: string;
        genre: string | null;
        tracks: AlbumTrack[];
      };
      const songs = body.tracks.map((t) => trackToSong(t, body));
      if (songs.length === 0) {
        push({ title: "Nothing to play here yet", detail: body.title, kind: "error" });
        return;
      }
      playAll(songs);
      push({ title: `Playing ${body.title}`, detail: body.artist || artistName, kind: "song" });
    } catch {
      push({ title: "Couldn't start playback", detail: artistName, kind: "error" });
    }
  };

  // Resolve destination + visual per kind.
  let href = "/";
  let leading: React.ReactNode = null;
  let line: React.ReactNode = null;
  let sub: React.ReactNode = null;

  if (item.kind === "release") {
    leading = (
      <div className="relative h-11 w-11 rounded-lg overflow-hidden bg-white/[0.05] shrink-0 group">
        {item.album.coverUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={item.album.coverUrl}
            alt={item.album.title}
            className="h-full w-full object-cover"
            referrerPolicy="no-referrer"
          />
        ) : (
          <div className="h-full w-full grid place-items-center text-pearl-500">
            <Disc3 size={18} />
          </div>
        )}
        {/* Play affordance — signals the row plays rather than navigates. */}
        <span className="absolute inset-0 grid place-items-center bg-ink-950/45 opacity-0 group-hover:opacity-100 transition-opacity">
          <Play size={16} className="text-white translate-x-[1px]" fill="currentColor" />
        </span>
      </div>
    );
    line = (
      <>
        <span className="text-pearl-400">New from </span>
        <span className="text-pearl-50 font-medium">{item.artist.name}</span>
      </>
    );
    sub = (
      <span className="text-pearl-500 truncate block">
        {item.album.title}
        {item.album.year ? ` · ${item.album.year}` : ""}
      </span>
    );
  } else if (item.kind === "dm") {
    // Deep-link straight into the conversation, not just the inbox.
    href = item.actor?.handle
      ? `/people?to=${encodeURIComponent(item.actor.handle)}`
      : "/people";
    leading = <Avatar name={actorName(item.actor)} src={item.actor?.avatarData} size={44} />;
    line = (
      <>
        <span className="text-pearl-50 font-medium">{actorName(item.actor)}</span>{" "}
        <span className="text-pearl-400">
          sent you {item.unread > 1 ? `${item.unread} messages` : "a message"}
        </span>
      </>
    );
    sub = <span className="text-pearl-500 truncate block">{item.preview}</span>;
  } else {
    // follow | playlist_follow — same member of the union
    const isPlaylist = item.kind === "playlist_follow";
    href = isPlaylist
      ? item.entityId
        ? `/playlists/${item.entityId}`
        : "/library"
      : item.actor?.handle
        ? `/profile/${item.actor.handle}`
        : "/people";
    leading = <Avatar name={actorName(item.actor)} src={item.actor?.avatarData} size={44} />;
    line = (
      <>
        <span className="text-pearl-50 font-medium">{actorName(item.actor)}</span>{" "}
        <span className="text-pearl-400">
          {isPlaylist ? "followed your playlist" : "started following you"}
        </span>
      </>
    );
  }

  const rowClass = cn(
    "w-full text-left flex items-start gap-3 px-3 py-2.5 rounded-xl transition-colors",
    unread ? "bg-white/[0.035] hover:bg-white/[0.06]" : "hover:bg-white/[0.04]",
  );

  const inner = (
    <>
      <div className="relative shrink-0">
        {leading}
        <KindBadge kind={item.kind} />
      </div>
      <div className="min-w-0 flex-1">
        <div className="text-[13px] leading-snug">{line}</div>
        {sub && <div className="text-[12px] leading-snug mt-0.5">{sub}</div>}
      </div>
      <div className="flex flex-col items-end gap-1 shrink-0 pl-1">
        <span className="text-[10.5px] text-pearl-500 tabular-nums whitespace-nowrap">
          {timeAgo(item.createdAt)}
        </span>
        {unread && <span className="h-2 w-2 rounded-full bg-iris-400" />}
      </div>
    </>
  );

  // Release rows play in place; every other kind navigates.
  if (item.kind === "release") {
    return (
      <button
        type="button"
        onClick={() => playRelease(item.album.id, item.artist.name)}
        className={rowClass}
      >
        {inner}
      </button>
    );
  }

  return (
    <Link href={href} onClick={onNavigate} className={rowClass}>
      {inner}
    </Link>
  );
}

export function NotificationsList({
  items,
  loading,
  onNavigate,
}: {
  items: FeedItem[];
  loading?: boolean;
  onNavigate?: () => void;
}) {
  if (loading) {
    return (
      <div className="p-3 space-y-2">
        {Array.from({ length: 5 }).map((_, i) => (
          <div key={i} className="flex items-center gap-3 px-3 py-2.5">
            <div className="h-11 w-11 rounded-full bg-white/[0.05] animate-pulse shrink-0" />
            <div className="flex-1 space-y-2">
              <div className="h-3 w-2/3 rounded bg-white/[0.05] animate-pulse" />
              <div className="h-2.5 w-1/3 rounded bg-white/[0.04] animate-pulse" />
            </div>
          </div>
        ))}
      </div>
    );
  }

  if (items.length === 0) {
    return (
      <div className="px-6 py-14 text-center">
        <div className="mx-auto h-12 w-12 rounded-full bg-white/[0.05] grid place-items-center text-pearl-500 mb-3">
          <MessageCircle size={20} />
        </div>
        <div className="text-[13.5px] text-pearl-200 font-medium">You&apos;re all caught up</div>
        <div className="text-[12px] text-pearl-500 mt-1">
          New follows, messages and releases from artists you follow show up here.
        </div>
      </div>
    );
  }

  return (
    <div className="p-1.5">
      {items.map((item) => (
        <Row key={item.id} item={item} onNavigate={onNavigate} />
      ))}
    </div>
  );
}
