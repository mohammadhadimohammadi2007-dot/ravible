"use client";

import { useRef, useState } from "react";
import * as Slider from "@radix-ui/react-slider";
import {
  Heart,
  ListMusic,
  Maximize2,
  PanelRight,
  Mic2,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
} from "lucide-react";
import { usePathname } from "next/navigation";
import { usePlayer, useUI } from "@/lib/store";
import { AddToPlaylistButton } from "@/components/add-to-playlist";
import { CoverArt } from "@/components/cover-art";
import { LoadingRing } from "@/components/loading-ring";
import { QueuePanel } from "@/components/layout/queue-panel";
import { VolumeControl } from "@/components/layout/volume-control";
import { formatTime, cn } from "@/lib/utils";

export function MiniPlayer() {
  // Room pages render their own big player and route control events through
  // the socket. Showing the global mini-player there would let a user click
  // play/pause locally, which the next server tick would then override —
  // hide the bar entirely on room routes to keep control ownership clear.
  const pathname = usePathname();
  const nowPlayingOpen = useUI((s) => s.nowPlayingOpen);
  if (pathname?.startsWith("/rooms/") && pathname !== "/rooms") return null;
  // When the full-screen "now playing" sheet is open, hide the mini-player.
  // The sheet already carries the primary play control, and on mobile the
  // z-stack was showing the mini-player peeking through above the safe area.
  if (nowPlayingOpen) return null;

  return <MiniPlayerBar />;
}

/**
 * The dot under an engaged toggle. Colour alone carries the on/off state
 * otherwise, which fails for anyone who can't separate the two hues — the
 * dot gives the same information a second way.
 */
function ActiveDot() {
  return (
    <span
      aria-hidden
      className="absolute bottom-[3px] left-1/2 -translate-x-1/2 h-[3px] w-[3px] rounded-full bg-current"
    />
  );
}

const REPEAT_LABEL = {
  off: "Repeat",
  all: "Repeating the queue",
  one: "Repeating this track",
} as const;

function MiniPlayerBar() {
  const {
    isPlaying,
    isLoading,
    progressSec,
    toggle,
    seek,
    toggleLike,
    liked,
    current,
    next,
    prev,
    queueIds,
    shuffle,
    toggleShuffle,
    repeatMode,
    cycleRepeat,
  } = usePlayer();
  const openNowPlaying = useUI((s) => s.openNowPlaying);
  const panelOpen = useUI((s) => s.panelOpen);
  const togglePanel = useUI((s) => s.togglePanel);
  const [queueOpen, setQueueOpen] = useState(false);
  const queueBtnRef = useRef<HTMLButtonElement | null>(null);

  const song = current();
  const hasAudio = !!(song?.streamUrl || song?.previewUrl);

  if (!hasAudio) return null;
  const isLiked = !!liked[song.id];
  const isRadio = song.id.startsWith("radio:");
  // Prev is always available (it just seeks to 0 if there's no history).
  // Next is only meaningful when the queue actually has a follow-up — for
  // radio streams and end-of-queue there's nowhere to skip to.
  const canSkipNext = !isRadio && queueIds.length > 0;

  // Progress fraction for the top-of-bar thin progress line on mobile.
  // Kept out of Slider on mobile so the mini-player is a single compact
  // row (~ 60 px total) — the previous full seek row nearly doubled the
  // bar's height. Full seek lives inside the now-playing sheet.
  // `resolvedDurationSec` — the real audio length reported by the
  // `<audio>` element on `loadedmetadata` — wins over the catalog
  // `durationSec` when we have it. The old code showed iTunes' 1:45
  // total while a 2:01 YouTube upload played, so the progress bar
  // wandered past 100% before the track ended.
  const displayDurationSec = song.resolvedDurationSec ?? song.durationSec;
  const progressPct = !isRadio && displayDurationSec > 0
    ? Math.min(100, Math.max(0, (progressSec / displayDurationSec) * 100))
    : 0;

  return (
    // Spotify layout: tab bar hugs the very bottom edge-to-edge,
    // mini-player floats right above it with a clear ~28 px air gap so
    // the two never read as one merged block. Tab bar's content is
    // ~54 px tall above the safe area; mini-player bottom sits at
    // safe + 84 px so 84 − 54 = 30 px of breathing room shows through.
    // Desktop overrides — floats 12 px from viewport bottom.
    <div
      className={cn(
        "app-chrome fixed z-40",
        // Mobile: a floating card inset from the edges, sitting above the tab
        // bar. This is where it was before — the detached look was never the
        // problem; the tab bar below it was.
        "left-2 right-2 bottom-[calc(max(1rem,env(safe-area-inset-bottom,1rem))+52px)]",
        // Desktop: a floating card inset from the sidebar and the bottom edge.
        "lg:left-[264px] lg:right-2 lg:bottom-3",
        // The right rail is permanent on 2xl+ (see NowPlayingPanel), so the
        // bar yields that space there. Below 2xl there's no rail, so the bar
        // keeps its full width. Kept in sync with the panel's breakpoint.
        panelOpen && "2xl:right-[392px]",
      )}
    >
      {/* Anchored to the fixed wrapper, not the card — the card clips its
          overflow to keep the rounded corners, which would cut the popover. */}
      {queueOpen && (
        <QueuePanel onClose={() => setQueueOpen(false)} anchorRef={queueBtnRef} />
      )}

      <div className="relative overflow-hidden rounded-2xl card-elevated shadow-lg">
        {/* Thin progress line pinned to the top edge of the bar — songs
            only. Radios have no seek; leaving the line off makes it
            obvious the stream is live. */}
        {!isRadio && (
          <div
            aria-hidden
            className="absolute left-0 right-0 top-0 h-[2px] bg-white/[0.06] pointer-events-none sm:hidden"
          >
            <div
              className="h-full progress-fill transition-[width] duration-slow"
              style={{ width: `${progressPct}%` }}
            />
          </div>
        )}

        {/* ── MOBILE layout — Spotify-shaped chunky row ─────────────
            Bumped from 52 px to ~72 px tall to match how every native
            music app draws a mini-player: fat enough that the cover
            reads clearly and the play button is a comfortable thumb
            target. Cover / title-artist / heart / play. Full transport
            (prev-next-seek-loop) still lives in the now-playing sheet. */}
        <div className="sm:hidden flex items-center gap-3 px-3 py-3 min-w-0">
          <button
            onClick={() => openNowPlaying()}
            className="flex items-center gap-3 min-w-0 flex-1 text-left active:opacity-80 transition-opacity"
            aria-label="Open now playing"
          >
            <CoverArt
              seed={song.album + song.artist}
              title={song.title}
              size={48}
              rounded="rounded-lg"
              artworkUrl={song.artworkUrl}
              artist={song.artist}
              album={song.album}
            />
            <div className="min-w-0 flex-1">
              <div className="text-[14px] font-medium text-pearl-50 truncate leading-tight flex items-center gap-1.5">
                {song.title}
                {isRadio && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-blush-500/15 text-blush-300 text-[9.5px] px-1.5 py-0.5 font-semibold uppercase tracking-wide shrink-0">
                    <span className="h-1 w-1 rounded-full bg-blush-400 animate-pulse" />
                    Live
                  </span>
                )}
              </div>
              <div className="text-[12px] text-pearl-400 truncate leading-tight mt-1">
                {song.artist}
              </div>
            </div>
          </button>

          <div className="flex items-center gap-1 shrink-0">
            <button
              aria-label={isLiked ? "Remove from liked" : "Like"}
              onClick={() => toggleLike(song)}
              className={cn(
                "h-11 w-11 grid place-items-center rounded-full text-pearl-300 active:bg-white/[0.06] transition-colors",
                isLiked && "text-blush-400",
              )}
            >
              <Heart size={22} fill={isLiked ? "currentColor" : "none"} />
            </button>
            <div className="relative shrink-0 text-accent-hover">
              <LoadingRing show={isLoading} />
              <button
                onClick={toggle}
                aria-label={isPlaying ? "Pause" : "Play"}
                className="relative h-11 w-11 rounded-full bg-pearl-50 text-ink-950 grid place-items-center active:scale-95 transition-transform"
              >
                {isPlaying ? (
                  <Pause size={19} fill="currentColor" />
                ) : (
                  <Play size={19} fill="currentColor" className="translate-x-[1px]" />
                )}
              </button>
            </div>
          </div>
        </div>

        {/* ── DESKTOP layout (sm+) ───────────────────────────────────────
            Three columns, the shape every desktop player has settled on:
            what's playing on the left, transport dead-centre, utilities on
            the right. The centre column is the reason for the change — with
            transport pushed to the right edge, the play button drifted with
            the window width and never sat where the eye looks for it.

            The outer columns are equal width so the centre stays optically
            centred no matter how long a title runs. */}
        <div className="hidden sm:grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-4 px-4 py-2 min-w-0">
          {/* ── Left: what's playing ─────────────────────────────────── */}
          <div className="flex items-center gap-2 min-w-0">
            <button
              onClick={() => openNowPlaying()}
              className="flex items-center gap-3 min-w-0 text-left hover:opacity-90 transition-opacity"
              aria-label="Open now playing"
            >
              <CoverArt
                seed={song.album + song.artist}
                title={song.title}
                size={48}
                rounded="rounded-lg"
                artworkUrl={song.artworkUrl}
                artist={song.artist}
                album={song.album}
              />
              <div className="min-w-0">
                <div className="text-[13.5px] text-pearl-50 truncate flex items-center gap-2">
                  {song.title}
                  {isRadio && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-blush-500/15 text-blush-300 text-[9.5px] px-1.5 py-0.5 font-semibold uppercase tracking-wide shrink-0">
                      <span className="h-1.5 w-1.5 rounded-full bg-blush-400 animate-pulse" />
                      Live
                    </span>
                  )}
                </div>
                <div className="text-[11.5px] text-pearl-400 truncate mt-0.5">
                  {isRadio ? song.album : `${song.artist} · ${song.album}`}
                </div>
              </div>
            </button>

            {/* Save actions belong with the track, not with the transport. */}
            <div className="flex items-center shrink-0">
              <button
                aria-label={isLiked ? "Remove from liked" : "Like"}
                title={isLiked ? "Remove from liked" : "Like"}
                onClick={() => toggleLike(song)}
                className={cn(
                  "h-9 w-9 grid place-items-center rounded-full text-pearl-300 hover:text-pearl-50 hover:bg-surface-hover transition-colors duration-fast ease-standard",
                  isLiked && "text-blush-400 hover:text-blush-400",
                )}
              >
                <Heart size={17} fill={isLiked ? "currentColor" : "none"} />
              </button>
              {!isRadio && <AddToPlaylistButton song={song} />}
            </div>
          </div>

          {/* ── Centre: transport over the seek bar ──────────────────── */}
          <div className="flex flex-col items-center gap-1.5 w-[min(46vw,600px)]">
            <div className="flex items-center gap-1">
              {/* Shuffle and repeat are meaningless for a live stream, so they
                  are dropped rather than shown dead. */}
              {!isRadio && (
                <button
                  onClick={toggleShuffle}
                  aria-label={shuffle ? "Turn off shuffle" : "Shuffle"}
                  aria-pressed={shuffle}
                  title={shuffle ? "Shuffle is on" : "Shuffle"}
                  className={cn(
                    "relative h-9 w-9 grid place-items-center rounded-full transition-colors duration-fast ease-standard shrink-0",
                    shuffle
                      ? "text-iris-400 hover:text-iris-300"
                      : "text-pearl-400 hover:text-pearl-50 hover:bg-surface-hover",
                  )}
                >
                  <Shuffle size={16} />
                  {shuffle && <ActiveDot />}
                </button>
              )}
              <button
                onClick={prev}
                aria-label="Previous"
                title="Previous"
                className="h-9 w-9 grid place-items-center rounded-full text-pearl-200 hover:text-pearl-50 hover:bg-surface-hover transition-colors duration-fast ease-standard shrink-0"
              >
                <SkipBack size={18} fill="currentColor" />
              </button>
              <div className="relative shrink-0 text-accent-hover mx-1">
                <LoadingRing show={isLoading} />
                <button
                  onClick={toggle}
                  aria-label={isPlaying ? "Pause" : "Play"}
                  className="relative h-10 w-10 rounded-full bg-pearl-50 text-ink-950 grid place-items-center hover:scale-[1.06] active:scale-95 transition-transform"
                >
                  {isPlaying ? (
                    <Pause size={18} fill="currentColor" />
                  ) : (
                    <Play size={18} fill="currentColor" className="translate-x-[1px]" />
                  )}
                </button>
              </div>
              <button
                onClick={next}
                disabled={!canSkipNext}
                aria-label="Next"
                title={canSkipNext ? "Next" : "Nothing else in the queue"}
                className="h-9 w-9 grid place-items-center rounded-full text-pearl-200 hover:text-pearl-50 hover:bg-surface-hover disabled:opacity-30 disabled:cursor-not-allowed transition-colors duration-fast ease-standard shrink-0"
              >
                <SkipForward size={18} fill="currentColor" />
              </button>
              {!isRadio && (
                <button
                  onClick={cycleRepeat}
                  aria-label={REPEAT_LABEL[repeatMode]}
                  title={REPEAT_LABEL[repeatMode]}
                  className={cn(
                    "relative h-9 w-9 grid place-items-center rounded-full transition-colors duration-fast ease-standard shrink-0",
                    repeatMode !== "off"
                      ? "text-iris-400 hover:text-iris-300"
                      : "text-pearl-400 hover:text-pearl-50 hover:bg-surface-hover",
                  )}
                >
                  {repeatMode === "one" ? <Repeat1 size={16} /> : <Repeat size={16} />}
                  {repeatMode !== "off" && <ActiveDot />}
                </button>
              )}
            </div>

            {/* Seek — songs only. A radio stream has no position to scrub to,
                so the row collapses instead of showing a dead track. */}
            {!isRadio ? (
              <div className="flex items-center gap-2 w-full">
                <span className="text-[10.5px] font-mono text-pearl-400 tabular-nums w-9 text-right">
                  {formatTime(progressSec)}
                </span>
                <Slider.Root
                  className="relative flex items-center select-none touch-none flex-1 h-3.5 cursor-pointer group/seek"
                  value={[progressSec]}
                  min={0}
                  max={displayDurationSec}
                  step={1}
                  onValueChange={(v) => seek(v[0])}
                >
                  <Slider.Track className="bg-white/[0.08] relative grow rounded-full h-[3px]">
                    <Slider.Range className="absolute h-full rounded-full progress-fill" />
                  </Slider.Track>
                  <Slider.Thumb
                    className="block h-3 w-3 rounded-full bg-pearl-50 opacity-0 group-hover/seek:opacity-100 focus:opacity-100 focus:outline-none transition-opacity duration-fast"
                    aria-label="Seek"
                  />
                </Slider.Root>
                <span className="text-[10.5px] font-mono text-pearl-400 tabular-nums w-9">
                  {formatTime(displayDurationSec)}
                </span>
              </div>
            ) : (
              <div className="h-3.5" />
            )}
          </div>

          {/* ── Right: utilities ─────────────────────────────────────── */}
          <div className="flex items-center gap-0.5 justify-end">
            {!isRadio && (
              <button
                onClick={() => openNowPlaying({ lyrics: true })}
                aria-label="Lyrics"
                title="Lyrics"
                className="h-9 w-9 grid place-items-center rounded-full text-pearl-300 hover:text-pearl-50 hover:bg-surface-hover transition-colors duration-fast ease-standard shrink-0"
              >
                <Mic2 size={16} />
              </button>
            )}
            <button
              ref={queueBtnRef}
              onClick={() => setQueueOpen((v) => !v)}
              aria-label="Queue"
              aria-expanded={queueOpen}
              title="Queue"
              className={cn(
                "relative h-9 w-9 grid place-items-center rounded-full transition-colors duration-fast ease-standard shrink-0",
                queueOpen
                  ? "text-iris-400"
                  : "text-pearl-300 hover:text-pearl-50 hover:bg-surface-hover",
              )}
            >
              <ListMusic size={16} />
              {/* The count is the useful part — it says whether pressing this
                  will show anything before the panel opens. */}
              {queueIds.length > 0 && (
                <span className="absolute -top-0.5 -right-0.5 min-w-[15px] h-[15px] px-1 rounded-full bg-iris-500 text-[9px] font-semibold text-pearl-50 grid place-items-center tabular-nums">
                  {queueIds.length > 99 ? "99+" : queueIds.length}
                </span>
              )}
            </button>
            <VolumeControl />
            <button
              onClick={togglePanel}
              aria-label={panelOpen ? "Hide now playing panel" : "Show now playing panel"}
              aria-pressed={panelOpen}
              title={panelOpen ? "Hide details" : "Show details"}
              className={cn(
                "hidden 2xl:grid h-9 w-9 place-items-center rounded-full transition-colors duration-fast ease-standard shrink-0",
                panelOpen
                  ? "text-iris-400"
                  : "text-pearl-300 hover:text-pearl-50 hover:bg-surface-hover",
              )}
            >
              <PanelRight size={16} />
            </button>
            <button
              onClick={() => openNowPlaying()}
              aria-label="Open now playing"
              title="Now playing"
              className="h-9 w-9 grid place-items-center rounded-full text-pearl-300 hover:text-pearl-50 hover:bg-surface-hover transition-colors duration-fast ease-standard shrink-0"
            >
              <Maximize2 size={15} />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
