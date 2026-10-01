"use client";

import { Play, Heart, Plus, Pause } from "lucide-react";
import Link from "next/link";
import { useRouter, usePathname } from "next/navigation";
import { useCallback } from "react";
import { CoverArt } from "@/components/cover-art";
import { formatTime, cn, slugify, splitArtists } from "@/lib/utils";
import { usePlayer, useToasts } from "@/lib/store";
import { useSession } from "@/components/session-provider";
import type { Song } from "@/lib/mock-data";
import { AddToPlaylistButton } from "@/components/add-to-playlist";

/**
 * Fire a byte-0 GET at /api/tracks/stream on first hover of a song card.
 * That's enough to make the server run yt-dlp / audius resolve and memoise
 * the direct URL — when the user actually clicks play a moment later, the
 * request skips the ~1–2 s resolve step and starts streaming from the CDN
 * almost immediately. We abort quickly to avoid downloading the whole
 * track for songs the user only hovered.
 *
 * Dedupe cache is module-level so a long browsing session doesn't re-warm
 * the same URL every time a virtualised list re-mounts the card. Old code
 * kept the Set inside the hook, which meant every re-mount had a fresh
 * empty Set and would happily hit the server again.
 */
const prefetchedStreams = new Set<string>();

function usePrefetchStream(streamUrl: string | undefined) {
  return useCallback(() => {
    if (!streamUrl || prefetchedStreams.has(streamUrl)) return;
    prefetchedStreams.add(streamUrl);
    const ac = new AbortController();
    // Range: bytes=0-0 → just prods the server to resolve + memoise the URL,
    // no full-file cache pass. Kill the request after 3 s no matter what.
    fetch(streamUrl, { signal: ac.signal, headers: { Range: "bytes=0-0" } }).catch(() => {});
    setTimeout(() => ac.abort(), 3000);
  }, [streamUrl]);
}

/**
 * Placeholders that have been standing in for a genre.
 *
 * "Search" is the `tracks.genre` column default in the schema and was also
 * hard-coded by the artist page; "Album" was the album page's. Both reached
 * the row chip and read as though every track on an album belonged to a genre
 * called Album. A missing genre should show nothing, not a stand-in.
 */
const GENRE_PLACEHOLDERS = new Set([
  // Source markers various code paths wrote into the genre column.
  "search", "album", "spotify", "suggested", "radio",
  // Catch-alls that occupy the chip without telling anyone anything.
  "music", "unknown", "other", "single", "none",
]);

function isRealGenre(genre: string | null | undefined): boolean {
  const g = (genre ?? "").trim();
  return g.length > 0 && !GENRE_PLACEHOLDERS.has(g.toLowerCase());
}

export function SongCard({
  song,
  index,
  list,
  action,
  withinAlbum = false,
  compact = false,
}: {
  song: Song;
  index?: number;
  /**
   * The list this card belongs to, in display order. When given, pressing
   * play queues everything after this song so playback continues down the
   * page instead of stopping at the end of one track. Optional so cards in
   * one-off contexts keep the old single-song behaviour.
   */
  list?: Song[];
  /**
   * Replaces the default like / add-to-playlist / queue cluster with a single
   * caller-supplied control. Used by the suggestion shelves.
   */
  action?: React.ReactNode;
  /**
   * This row sits on the page for the album it belongs to, so drop the facts
   * that page already states: the album name in the subtitle and the genre
   * chip. Both were identical on all forty-eight rows of "48 Golden Hits of
   * Ebi", under a header carrying the same two words.
   */
  withinAlbum?: boolean;
  /**
   * A plain list row instead of a bordered card — for long ranked lists
   * (an artist's top songs) where a card per row took ~70 px each and
   * read as a stack of separate boxes rather than one list.
   */
  compact?: boolean;
}) {
  const playTrack = usePlayer((s) => s.playTrack);
  const playAll = usePlayer((s) => s.playAll);
  const addToQueue = usePlayer((s) => s.addToQueue);
  const loadTrack = usePlayer((s) => s.loadTrack);
  const toggleLike = usePlayer((s) => s.toggleLike);
  const liked = usePlayer((s) => !!s.liked[song.id]);
  const currentId = usePlayer((s) => s.currentId);
  const isPlaying = usePlayer((s) => s.isPlaying);
  const push = useToasts((s) => s.push);
  const active = currentId === song.id;
  const showingPause = active && isPlaying;

  const router = useRouter();
  const pathname = usePathname();
  const { user, waitForSession } = useSession();
  const prefetch = usePrefetchStream(song.streamUrl);

  // Every action gates through this — guests get bounced to /sign-in with a
  // `next` param that returns them to where they were, so a friend clicking
  // a shared search result lands back on the same page after signing in.
  // While the session lookup is still in flight `user` is null even for a
  // signed-in listener, so wait for it rather than bouncing them.
  const requireAuth = async (): Promise<boolean> => {
    if (user) return true;
    if (await waitForSession()) return true;
    push({
      title: "Sign in to keep listening",
      detail: "Free — takes 10 seconds.",
    });
    router.push(`/sign-in?next=${encodeURIComponent(pathname || "/")}`);
    return false;
  };

  const onPlay = async () => {
    if (showingPause) {
      usePlayer.getState().pause();
      return;
    }
    if (!(await requireAuth())) return;
    // Start here and queue the remainder of the list, so the page keeps
    // playing on its own. Falls back to the single track when this card
    // has no list context.
    const from = list ? list.findIndex((t) => t.id === song.id) : -1;
    if (from >= 0) playAll(list!.slice(from));
    else playTrack(song);
    push({
      title: `Playing "${song.title}"`,
      kind: "song",
    });
  };

  const onLike = async () => {
    if (!(await requireAuth())) return;
    loadTrack(song);
    toggleLike(song);
  };

  const onQueue = async () => {
    if (!(await requireAuth())) return;
    loadTrack(song);
    addToQueue(song.id);
    push({ title: "Added to queue", detail: song.title, kind: "queue" });
  };

  return (
    // No translate-on-hover: any Y shift makes the mouse cross the card edge,
    // which unhovers → the card drops back → hovers again → flickers.
    //
    // `min-w-0 w-full` on the outermost element is load-bearing: as a grid
    // child, the card's default `min-width: auto` resolves to its content's
    // min-content, which is larger than the viewport on narrow phones and
    // pushes horizontal scroll. Explicit `min-w-0` overrides that default.
    <div
      onMouseEnter={prefetch}
      onTouchStart={prefetch}
      className={cn(
        compact
          ? "group relative rounded-xl px-2 py-1.5 flex items-center gap-3 transition-colors min-w-0 w-full"
          : "group relative card rounded-2xl p-3 sm:p-3.5 flex items-center gap-3 sm:gap-3.5 transition-colors min-w-0 w-full",
        compact
          ? active
            ? "bg-iris-500/[0.08]"
            : "hover:bg-white/[0.04]"
          : active
            ? "border-iris-500/25 bg-iris-500/[0.03]"
            : "hover:border-white/[0.12]",
      )}
    >
      <div className="relative shrink-0">
        <CoverArt
          seed={song.album + song.artist}
          title={song.title}
          size={56}
          rounded="rounded-xl"
          artworkUrl={song.artworkUrl}
          artist={song.artist}
          album={song.album}
          className={compact ? "!w-11 !h-11" : "sm:!w-16 sm:!h-16"}
        />
        <button
          aria-label={showingPause ? "Pause" : "Play"}
          onClick={onPlay}
          className={cn(
            "absolute inset-0 grid place-items-center rounded-xl",
            // Touch devices never hover, so the play affordance stays
            // visible — otherwise the whole cover looks like decoration
            // with no cue that it's tappable. `reveal` keys this to the
            // pointer (see globals.css) instead of the old `sm:` width
            // proxy, which hid the cue on touchscreen laptops. The touch
            // overlay is a bit lighter than the hover state so the artwork
            // still reads through.
            active
              ? "bg-black/40 opacity-100"
              : "bg-black/25 sm:bg-black/45 reveal",
          )}
        >
          <span className="h-9 w-9 grid place-items-center rounded-full bg-pearl-50 text-ink-950">
            {showingPause ? (
              <Pause size={14} fill="currentColor" />
            ) : (
              <Play size={14} fill="currentColor" className="translate-x-[1px]" />
            )}
          </span>
        </button>
      </div>

      {/* min-w-0 on EVERY flex/grid parent in the chain is required — one
          missing link and the truncate below is defeated by min-content sizing. */}
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2 min-w-0">
          {typeof index === "number" && (
            <span className="hidden sm:inline text-[11px] font-mono text-pearl-500 w-6 tabular-nums shrink-0">
              {(index + 1).toString().padStart(2, "0")}
            </span>
          )}
          <div className="min-w-0 flex-1">
            {/* The title plays the song, like the cover does — only the small
                cover overlay used to, so tapping the name (the obvious
                target) did nothing. A tap on the song already playing is a
                no-op rather than a pause. */}
            <button
              type="button"
              onClick={() => {
                if (!showingPause) onPlay();
              }}
              className={cn(
                "block max-w-full text-left text-sm truncate hover:underline underline-offset-2",
                active ? "text-iris-300" : "text-pearl-50",
              )}
            >
              {song.title}
            </button>
            <div className="text-[12px] text-pearl-400 truncate">
              <ArtistLinks raw={song.artist} />
              {!withinAlbum && (
                <>
                  <span className="text-pearl-500"> · </span>
                  <span>{song.album}</span>
                </>
              )}
            </div>
          </div>
        </div>
      </div>

      <div className="hidden md:flex items-center gap-2 text-[11.5px] text-pearl-400 shrink-0">
        {!withinAlbum && isRealGenre(song.genre) && (
          <span className="chip">{song.genre}</span>
        )}
        <span className="font-mono tabular-nums w-10 text-right">{formatTime(song.durationSec)}</span>
      </div>

      {/* A caller can replace the whole cluster with one purposeful button.
          The suggestion shelves do: there the only sensible action is "keep
          this", and the default three (like / add-to-playlist / queue) both
          crowd the row and bury it. */}
      <div className="flex items-center gap-0.5 shrink-0">
        {action ?? (
          <>
            <IconGhost label="Like" active={liked} onClick={onLike}>
              <Heart size={14} fill={liked ? "currentColor" : "none"} />
            </IconGhost>
            <AddToPlaylistButton song={song} />
            <IconGhost label="Queue" onClick={onQueue}>
              <Plus size={14} />
            </IconGhost>
          </>
        )}
      </div>
    </div>
  );
}

/**
 * Renders a comma/ampersand-separated artist string as one link per name,
 * so tapping "Rupert Pope" doesn't take you to a profile literally titled
 * "Rupert Pope & John Robertson".
 */
function ArtistLinks({ raw }: { raw: string }) {
  const names = splitArtists(raw);
  if (names.length === 0) return <span>{raw}</span>;
  return (
    <>
      {names.map((n, i) => (
        <span key={n + i}>
          {i > 0 && <span className="text-pearl-500">, </span>}
          <Link
            href={`/artists/${encodeURIComponent(slugify(n))}`}
            onClick={(e) => e.stopPropagation()}
            className="hover:text-pearl-100 hover:underline underline-offset-2 transition-colors"
          >
            {n}
          </Link>
        </span>
      ))}
    </>
  );
}

function IconGhost({
  children,
  active,
  onClick,
  label,
}: {
  children: React.ReactNode;
  active?: boolean;
  onClick?: () => void;
  label: string;
}) {
  return (
    <button
      aria-label={label}
      title={label}
      onClick={onClick}
      className={cn(
        "h-8 w-8 grid place-items-center rounded-lg text-pearl-300 hover:text-pearl-50 hover:bg-white/[0.05] transition-colors",
        active && "text-blush-400 hover:text-blush-400",
      )}
    >
      {children}
    </button>
  );
}
