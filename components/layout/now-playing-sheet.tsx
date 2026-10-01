"use client";

import { useEffect, useRef, useState } from "react";
import * as Slider from "@radix-ui/react-slider";
import Link from "next/link";
import {
  ChevronDown,
  Flag,
  GripVertical,
  Heart,
  ListMusic,
  ListX,
  Pause,
  Play,
  Plus,
  Repeat,
  Repeat1,
  Share2,
  Shuffle,
  SkipBack,
  SkipForward,
  Sparkles,
  X,
} from "lucide-react";
import { CoverArt } from "@/components/cover-art";
import { LyricsPanel } from "@/components/lyrics-panel";
import { ReportTrackDialog } from "@/components/report-track-dialog";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { LoadingRing } from "@/components/loading-ring";
import { RadioCover } from "@/components/radio-cover";
import { getStation } from "@/lib/radio";
import { formatTime, cn, slugify, splitArtists } from "@/lib/utils";
import { usePlayer, useUI, useToasts } from "@/lib/store";
import { AddToPlaylistButton } from "@/components/add-to-playlist";
import { useFocusTrap } from "@/lib/hooks/use-focus-trap";
import { useQueueDrag } from "@/lib/hooks/use-queue-drag";
import type { Song } from "@/lib/mock-data";

/**
 * Full-screen "now playing" overlay. Opens when the user taps the cover or
 * title in the mini-player. Contains:
 *   - large cover art (uses the animated RadioCover when a station is on air)
 *   - track / artist / album typography
 *   - interactive seek slider with times (songs only)
 *   - a single play/pause button
 *   - like button on the top bar (songs only; radio has no notion of "liked")
 */
export function NowPlayingSheet() {
  const open = useUI((s) => s.nowPlayingOpen);
  const close = useUI((s) => s.closeNowPlaying);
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
    tracks,
    removeFromQueue,
    moveInQueue,
    clearQueue,
    playFromQueue,
    autoplay,
    setAutoplay,
  } = usePlayer();
  const push = useToasts((s) => s.push);
  const [confirmClear, setConfirmClear] = useState(false);
  // Read by the sheet's Escape handler: Escape inside the confirm dialog
  // should only close the dialog, not the whole player underneath it.
  const confirmClearRef = useRef(false);
  confirmClearRef.current = confirmClear;

  const song = current();
  const hasAudio = !!(song?.streamUrl || song?.previewUrl);

  // Sheet lifecycle:
  //   • Push a history entry when we open so the OS back gesture dismisses
  //     the sheet instead of navigating the whole page away — matches how
  //     every native music app handles a full-screen "now playing" view.
  //   • popstate then means "the user backed out of the sheet" and we just
  //     flip our state (no extra history call, which would loop).
  //   • Escape and background-tap close via the state hook, and both go
  //     through history.back() so the pushed entry gets popped cleanly.
  // Sheet lifecycle:
  //   • Push a history entry when we open so the OS back gesture dismisses
  //     the sheet instead of navigating the whole page away — matches how
  //     every native music app handles a full-screen "now playing" view.
  //   • popstate then means "the user backed out of the sheet" and we just
  //     flip our state (no extra history call, which would loop).
  //   • Escape / background-tap / the chevron close via `close()`, and the
  //     cleanup pops the entry we pushed so history stays tidy.
  //   • poppedByBrowser tracks whether the state was already consumed by a
  //     real back navigation — if so, calling history.back() again in the
  //     cleanup would leave the current page, not just the sheet.
  useEffect(() => {
    if (!open) return;
    const marker = { __ravibleNowPlaying: true } as const;
    window.history.pushState(marker, "");
    let poppedByBrowser = false;

    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !confirmClearRef.current) close();
    };
    const onPop = () => {
      poppedByBrowser = true;
      close();
    };

    window.addEventListener("keydown", onKey);
    window.addEventListener("popstate", onPop);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("popstate", onPop);
      document.body.style.overflow = prevOverflow;
      if (!poppedByBrowser && window.history.state && "__ravibleNowPlaying" in window.history.state) {
        window.history.back();
      }
    };
  }, [open, close]);

  const trapRef = useFocusTrap<HTMLDivElement>(open && hasAudio);

  // The sheet has two view modes: the player (cover, controls, and the
  // lyrics section that scrolls in from below) and the queue, which is a
  // full-screen list on mobile — the queue used to sit inside the cover
  // slot and get clipped to a card, but that made a long "up next" hard
  // to read and lost the room to drag rows around.
  //
  // Lyrics are NOT a viewMode of their own — they are a second section
  // stacked below the player in the same scroller. Scrolling down reveals
  // them; scrolling back up returns to the artwork. Scroll snapping is
  // deliberately OFF (proximity, not mandatory) so a user who has NOT
  // pulled the page never lands on lyrics by accident — a mandatory snap
  // would auto-scroll to the second pane whenever the browser chrome
  // moved the viewport a hair (address bar collapsing, safe-area
  // adjustments, orientation change).
  type ViewMode = "cover" | "queue";
  const [viewMode, setViewMode] = useState<ViewMode>("cover");
  const [reportOpen, setReportOpen] = useState(false);
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const lyricsAnchorRef = useRef<HTMLDivElement | null>(null);

  if (!open) return null;
  if (!hasAudio) {
    close();
    return null;
  }

  const isLiked = !!liked[song.id];
  const isRadio = song.id.startsWith("radio:");
  const station = isRadio ? getStation(song.id.slice("radio:".length)) : undefined;
  const canSkipNext = !isRadio && queueIds.length > 0;

  // Share the track. On phones this opens the native share sheet (Web Share
  // API); everywhere else it copies the link. The link is a self-contained
  // /listen deep link: whoever opens it lands on a "press play" card for THIS
  // song and can hear it, no library needed. A radio station has no track to
  // deep-link to, so it shares the Radio page instead.
  async function shareSong() {
    if (!song) return;
    const origin = window.location.origin;
    let url: string;
    if (isRadio) {
      url = `${origin}/radio`;
    } else {
      const params = new URLSearchParams({ t: song.title, a: song.artist });
      if (song.album) params.set("al", song.album);
      if (song.durationSec) params.set("d", String(song.durationSec));
      if (song.artworkUrl) params.set("img", song.artworkUrl);
      if (song.previewUrl) params.set("p", song.previewUrl);
      url = `${origin}/listen?${params.toString()}`;
    }
    const label = isRadio ? song.title : `${song.title} — ${song.artist}`;
    try {
      if (navigator.share) {
        await navigator.share({ title: song.title, text: `${label} · on Ravible`, url });
      } else {
        await navigator.clipboard.writeText(`${label}\n${url}`);
        push({ title: "Link copied", detail: label, kind: "success" });
      }
    } catch {
      /* user dismissed the share sheet, or clipboard was blocked — no-op */
    }
  }

  return (
    <div
      ref={trapRef}
      tabIndex={-1}
      className="fixed inset-0 z-50 flex flex-col animate-in fade-in duration-200 focus:outline-none"
      role="dialog"
      aria-modal="true"
      aria-label="Now playing"
    >
      {/* Fully opaque backdrop — an 80% overlay used to let the page
          underneath bleed through (visible enough on radio, where the
          large gradient cover left plenty of empty space around the
          controls). A solid fill removes the distraction. */}
      <button
        aria-label="Close now playing"
        onClick={close}
        className="absolute inset-0 bg-ink-950 backdrop-blur-xl"
      />

      {/* Queue view — full-screen replacement for the whole sheet body on
          mobile. Used to sit inside the cover slot, which clipped a long
          "up next" to a small card and left no room for the drag handles.
          This mode is entered by the queue button in the player's bottom
          utility row; a back arrow at the top returns to the player. */}
      {viewMode === "queue" ? (
        // Queue view: one big scroller that owns the whole space. The
        // sticky top bar keeps the back arrow and clear button in reach
        // without stealing height from the list, and the safe-area
        // padding at the bottom keeps the last row above the phone's
        // home indicator. Previous version wrapped the list in a nested
        // flex column whose height depended on the sibling controls —
        // on some phones the intermediate wrapper collapsed and the list
        // ended up locked to the visible viewport with no way to scroll
        // to see the rest of the queue.
        <div
          className="relative flex-1 min-h-0 overflow-y-auto text-pearl-50 overscroll-contain"
          style={{ paddingBottom: "max(1rem, env(safe-area-inset-bottom, 1rem))" }}
        >
          <div
            className="pointer-events-none sticky top-0 -mb-[420px] h-[420px] opacity-70"
            style={{
              background:
                "radial-gradient(120% 60% at 50% 0%, rgba(124,92,255,0.28), transparent 70%)",
            }}
          />
          <div className="sticky top-0 z-10 flex items-center justify-between px-4 pt-4 sm:pt-6 pb-3 bg-ink-950/85 backdrop-blur">
            <button
              onClick={() => setViewMode("cover")}
              aria-label="Back to the player"
              className="h-10 w-10 grid place-items-center rounded-full text-pearl-200 hover:bg-white/[0.06] active:bg-white/[0.1] transition-colors"
            >
              <ChevronDown size={22} className="rotate-90" />
            </button>
            <div className="text-[10.5px] uppercase tracking-[0.18em] text-pearl-400">
              Up next
            </div>
            {queueIds.length > 0 ? (
              <button
                onClick={() => setConfirmClear(true)}
                aria-label="Clear the queue"
                className="h-10 px-3 rounded-full text-[11.5px] text-pearl-400 hover:text-pearl-50 hover:bg-white/[0.06] active:bg-white/[0.1] transition-colors"
              >
                Clear
              </button>
            ) : (
              <span className="h-10 w-10" aria-hidden />
            )}
          </div>
          {/* What's on now, above what's next — the list started straight at
              the following song, so there was no anchor for "next after
              what?". */}
          <div className="px-4 pt-1 pb-3">
            <div className="text-[10.5px] uppercase tracking-[0.16em] text-pearl-500 mb-2">
              Now playing
            </div>
            <div className="flex items-center gap-3 rounded-xl bg-iris-500/[0.08] px-2 py-2">
              <CoverArt
                seed={song.album + song.artist}
                title={song.title}
                size={44}
                rounded="rounded-lg"
                artworkUrl={song.artworkUrl}
              />
              <div className="min-w-0 flex-1">
                <div className="text-[13.5px] text-iris-200 truncate">{song.title}</div>
                <div className="text-[11.5px] text-pearl-400 truncate">{song.artist}</div>
              </div>
            </div>
          </div>
          <QueueList
            queueIds={queueIds}
            tracks={tracks}
            autoplay={autoplay}
            setAutoplay={setAutoplay}
            onRemove={removeFromQueue}
            onMove={moveInQueue}
            onPlay={playFromQueue}
          />
          {/* One tap used to wipe a hand-built queue with no way back. */}
          <ConfirmDialog
            open={confirmClear}
            onOpenChange={setConfirmClear}
            title="Clear the queue?"
            description={`${queueIds.length} ${queueIds.length === 1 ? "song" : "songs"} will be removed from Up next. The current song keeps playing.`}
            confirmLabel="Clear"
            onConfirm={clearQueue}
          />
        </div>
      ) : (
      <>
      {/* Scroller. Player mode is one long page whose lower half is the
          lyrics section — the user reveals it by scrolling down. Snap is
          DELIBERATELY off (no `snap-mandatory`): a mandatory snap
          auto-scrolls into the lyrics pane whenever the browser chrome
          moves the viewport even slightly, and the user asked never to
          be moved off the artwork without touching the screen. */}
      <div
        ref={scrollerRef}
        className="relative flex-1 flex flex-col text-pearl-50 overflow-y-auto"
      >
        <div
          className="absolute inset-x-0 top-0 h-[420px] opacity-70 pointer-events-none"
          style={{
            background:
              "radial-gradient(120% 60% at 50% 0%, rgba(124,92,255,0.28), transparent 70%)",
          }}
        />

        {/* ── Pane 1: the player itself. Sized to fill the viewport so
            scrolling reveals lyrics under it rather than partial content. */}
        <section
          className={cn(
            "relative flex flex-col min-h-[100dvh]",
            !isRadio && "snap-start",
          )}
        >

        {/* Top bar */}
        <div className="relative flex items-center justify-between px-4 pt-4 sm:pt-6">
          <button
            onClick={close}
            aria-label="Minimise"
            className="h-10 w-10 grid place-items-center rounded-full text-pearl-200 hover:bg-white/[0.06] active:bg-white/[0.1] transition-colors"
          >
            <ChevronDown size={22} />
          </button>
          <div className="text-[10.5px] uppercase tracking-[0.18em] text-pearl-400">
            Now playing
          </div>
          {/* Add-to-playlist "+" — the like button moved down to the track row,
              so this corner now carries the other save action. Radio has no
              track to add, so it falls back to a spacer that keeps the title
              balanced. */}
          {isRadio ? (
            <span className="h-10 w-10" aria-hidden />
          ) : (
            <AddToPlaylistButton
              song={song}
              triggerLabel="Add to a playlist"
              triggerClassName="h-10 w-10 grid place-items-center rounded-full text-pearl-200 hover:bg-white/[0.06] active:bg-white/[0.1] transition-colors"
              triggerIcon={<Plus size={22} />}
            />
          )}
        </div>

        {/* Cover slot — just the artwork now. The queue moved to its own
            full-screen mode (see the QueuePane block above the player
            pane); tucking it inside the cover cropped a long list to a
            small card and gave the drag handles no room to work. The
            cover picks the SMALLEST of three limits so it fits every
            phone: 78% of the width (leaves side gutters), 45% of the
            dynamic viewport height (leaves room for title, seek,
            transport and utilities under it) and 420 px so it never
            gets absurd on tablets. `aspect-square` keeps it square,
            `mx-auto` centres it, and the parent's `flex items-center`
            still centres it vertically.
            On short viewports 45dvh alone was too big: the controls under
            it need ~380 px, and with `min-h-0` the slot shrank below the
            cover, so the centred artwork spilled over the title and top
            bar. The height term now subtracts that space (floored at
            160 px), and the slot no longer shrinks under its content — if
            it still can't fit, the pane grows and scrolls instead. */}
        <div className="relative flex-1 flex items-center justify-center px-6 pt-4 pb-6">
          <div
            className="aspect-square mx-auto shrink-0"
            style={{ width: "min(78vw, 45dvh, max(160px, calc(100dvh - 380px)), 420px)" }}
          >
            {isRadio && station ? (
              <RadioCover
                station={station}
                size={420}
                rounded="rounded-3xl"
                className="!w-full !h-full shadow-accent"
              />
            ) : (
              <CoverArt
                seed={song.album + song.artist}
                title={song.title}
                size={420}
                rounded="rounded-3xl"
                artworkUrl={song.artworkUrl}
                className="shadow-accent !w-full !h-full"
              />
            )}
          </div>
        </div>

        {/* Track + save — Spotify's signature row: title and artist on the
            left, left-aligned, with the like button on the right of the same
            line. This used to be a centred block with the heart up in the top
            bar; both moved here to match. */}
        <div className="relative px-6 flex items-end justify-between gap-3">
          <div className="min-w-0">
            <div className="font-display font-semibold text-[24px] sm:text-[30px] leading-tight tracking-tight break-words">
              {song.title}
            </div>
            <div className="mt-1 text-[14px] text-pearl-400 break-words">
              {isRadio ? (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-blush-500/15 text-blush-300 text-[11px] px-2 py-0.5 font-semibold uppercase tracking-wide">
                  <span className="h-1.5 w-1.5 rounded-full bg-blush-400 animate-pulse" />
                  Live
                </span>
              ) : (
                <>
                  {splitArtists(song.artist).map((n, i, arr) => (
                    <span key={n + i}>
                      {i > 0 && <span className="text-pearl-500">, </span>}
                      <Link
                        href={`/artists/${encodeURIComponent(slugify(n))}`}
                        onClick={close}
                        className="hover:text-pearl-50 hover:underline underline-offset-2 transition-colors"
                      >
                        {n}
                      </Link>
                      {i === arr.length - 1 && song.album ? (
                        <>
                          {" "}
                          <span className="text-pearl-500">·</span> {song.album}
                        </>
                      ) : null}
                    </span>
                  ))}
                </>
              )}
            </div>
          </div>
          {!isRadio && (
            <button
              onClick={() => toggleLike(song)}
              aria-label={isLiked ? "Remove from liked" : "Like"}
              className={cn(
                "shrink-0 h-11 w-11 grid place-items-center rounded-full transition-colors duration-fast ease-standard",
                isLiked
                  ? "text-blush-400"
                  : "text-pearl-300 hover:text-pearl-50 hover:bg-surface-hover",
              )}
            >
              <Heart size={23} fill={isLiked ? "currentColor" : "none"} />
            </button>
          )}
        </div>

        {/* Seek — songs only. Radios are a live stream, so a seek bar
            would be misleading (and the underlying element has no valid
            currentTime range to snap to). */}
        {!isRadio && (() => {
          // `resolvedDurationSec` — populated by AudioEngine on
          // `loadedmetadata` — is the audio file's true length. The
          // catalog `durationSec` is iTunes' guess and can be off by
          // 15 seconds either way (the "2:01 / 1:45" progress-bar
          // overshoot). Prefer the resolved value whenever we have it.
          const displayDurationSec = song.resolvedDurationSec ?? song.durationSec;
          return (
          <div className="relative px-6 mt-6">
            <Slider.Root
              className="relative flex items-center select-none touch-none w-full h-6 cursor-pointer"
              value={[progressSec]}
              min={0}
              max={displayDurationSec}
              step={1}
              onValueChange={(v) => seek(v[0])}
              aria-label="Seek"
            >
              <Slider.Track className="bg-white/[0.08] relative grow rounded-full h-[4px]">
                <Slider.Range className="absolute h-full rounded-full progress-fill" />
              </Slider.Track>
              <Slider.Thumb
                className="block h-4 w-4 rounded-full bg-pearl-50 focus:outline-none active:scale-125 transition-transform"
                aria-label="Seek"
              />
            </Slider.Root>
            <div className="mt-1.5 flex items-center justify-between text-[11px] font-mono text-pearl-400 tabular-nums">
              <span>{formatTime(progressSec)}</span>
              <span>–{formatTime(Math.max(0, displayDurationSec - progressSec))}</span>
            </div>
          </div>
          );
        })()}

        {/* Transport — Spotify's one-line row: shuffle · prev · play · next ·
            repeat, spread across the width. Shuffle and repeat used to live in
            a separate pill row below; they're inline now, which is the layout
            everyone recognises. A radio stream has nowhere to shuffle, skip or
            repeat to, so it keeps just the play button, centred. */}
        <div
          className={cn(
            "relative px-6 mt-6 flex items-center",
            isRadio ? "justify-center" : "justify-between",
          )}
        >
          {!isRadio && (
            <button
              onClick={toggleShuffle}
              aria-label={shuffle ? "Turn off shuffle" : "Shuffle"}
              aria-pressed={shuffle}
              className={cn(
                "relative h-11 w-11 grid place-items-center rounded-full transition-colors duration-fast ease-standard",
                shuffle ? "text-accent-hover" : "text-pearl-300 hover:text-pearl-50",
              )}
            >
              <Shuffle size={20} />
              {shuffle && (
                <span aria-hidden className="absolute bottom-1 left-1/2 -translate-x-1/2 h-1 w-1 rounded-full bg-current" />
              )}
            </button>
          )}
          {!isRadio && (
            <button
              onClick={prev}
              aria-label="Previous"
              className="h-12 w-12 grid place-items-center rounded-full text-pearl-100 hover:text-pearl-50 active:scale-95 transition-transform duration-fast ease-standard"
            >
              <SkipBack size={26} fill="currentColor" />
            </button>
          )}
          <div className="relative text-accent-hover">
            <LoadingRing show={isLoading} inset={-8} />
            <button
              onClick={toggle}
              aria-label={isPlaying ? "Pause" : "Play"}
              className="relative h-16 w-16 rounded-full bg-pearl-50 text-ink-950 grid place-items-center hover:scale-[1.04] active:scale-95 transition-transform shadow-accent"
            >
              {isPlaying ? (
                <Pause size={26} fill="currentColor" />
              ) : (
                <Play size={26} fill="currentColor" className="translate-x-[1.5px]" />
              )}
            </button>
          </div>
          {!isRadio && (
            <button
              onClick={next}
              disabled={!canSkipNext}
              aria-label="Next"
              title={canSkipNext ? "Next" : "Nothing else in the queue"}
              className="h-12 w-12 grid place-items-center rounded-full text-pearl-100 hover:text-pearl-50 active:scale-95 disabled:opacity-30 disabled:cursor-not-allowed transition-transform duration-fast ease-standard"
            >
              <SkipForward size={26} fill="currentColor" />
            </button>
          )}
          {!isRadio && (
            <button
              onClick={cycleRepeat}
              aria-label={
                repeatMode === "off"
                  ? "Repeat"
                  : repeatMode === "all"
                    ? "Repeating the queue"
                    : "Repeating this track"
              }
              aria-pressed={repeatMode !== "off"}
              className={cn(
                "relative h-11 w-11 grid place-items-center rounded-full transition-colors duration-fast ease-standard",
                repeatMode !== "off" ? "text-accent-hover" : "text-pearl-300 hover:text-pearl-50",
              )}
            >
              {repeatMode === "one" ? <Repeat1 size={20} /> : <Repeat size={20} />}
              {repeatMode !== "off" && (
                <span aria-hidden className="absolute bottom-1 left-1/2 -translate-x-1/2 h-1 w-1 rounded-full bg-current" />
              )}
            </button>
          )}
        </div>

        {/* Bottom utility row — Spotify's share / devices strip. Ours carries
            share on the left and lyrics on the right, both icon-only so they
            read as quiet secondary actions. Carries the safe-area padding as
            the sheet's last row. */}
        <div
          className="relative px-6 mt-5 flex items-center justify-between"
          style={{ paddingBottom: "max(1.5rem, env(safe-area-inset-bottom, 1.5rem))" }}
        >
          <button
            onClick={shareSong}
            aria-label="Share"
            title="Share"
            className="h-11 w-11 grid place-items-center rounded-full text-pearl-300 hover:text-pearl-50 hover:bg-surface-hover active:scale-95 transition-all duration-fast ease-standard"
          >
            <Share2 size={20} />
          </button>
          {!isRadio && (
            <button
              onClick={() => setReportOpen(true)}
              aria-label="Report a problem with this song"
              title="Report a problem"
              className="h-11 w-11 grid place-items-center rounded-full text-pearl-300 hover:text-pearl-50 hover:bg-surface-hover active:scale-95 transition-all duration-fast ease-standard"
            >
              <Flag size={19} />
            </button>
          )}
          {!isRadio && (
            <button
              onClick={() => setViewMode("queue")}
              aria-label="Show queue"
              title="Queue"
              className="relative h-11 w-11 grid place-items-center rounded-full text-pearl-300 hover:text-pearl-50 hover:bg-surface-hover transition-colors duration-fast ease-standard"
            >
              <ListMusic size={20} />
              {queueIds.length > 0 && (
                <span className="absolute -top-0.5 -right-0.5 min-w-[16px] h-[16px] px-1 rounded-full bg-iris-500 text-[9.5px] font-semibold text-pearl-50 grid place-items-center tabular-nums">
                  {queueIds.length > 99 ? "99+" : queueIds.length}
                </span>
              )}
            </button>
          )}
        </div>

        {/* Hint tucked between the utility row and the safe-area edge that
            the reader can scroll for lyrics. Hidden on radio since there
            are none. */}
        {!isRadio && (
          <button
            type="button"
            onClick={() =>
              lyricsAnchorRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })
            }
            aria-label="Show lyrics"
            className="relative mx-auto mb-2 flex flex-col items-center gap-0.5 text-pearl-500/70 active:text-pearl-300 transition-colors"
          >
            <ChevronDown size={14} className="animate-bounce" />
            <span className="text-[10.5px] uppercase tracking-[0.16em]">Lyrics</span>
          </button>
        )}
        </section>

        {/* ── Pane 2: lyrics. Sits under the player pane in the same
            scroller so a natural downward scroll reveals it and scrolling
            back up returns to the artwork.
            The inner wrapper is ITS OWN scroll container: without one,
            `LyricsPanel` calls `scrollIntoView()` on the active line and
            the browser walks up to the nearest scrollable ancestor (the
            outer sheet scroller) and yanks the whole page down every
            time the song moves to the next line. Bounding the height and
            giving it `overflow-y-auto` keeps that auto-scroll inside the
            lyrics only. */}
        {!isRadio && (
          <section
            ref={lyricsAnchorRef}
            className="relative h-[100dvh] px-6 pt-4 pb-10 flex flex-col"
          >
            {/* A way back up. Once the lyrics filled the screen there was no
                visible control, and `overscroll-contain` (now dropped) kept a
                swipe at the top of the lyrics from reaching the player. */}
            <button
              type="button"
              onClick={() => scrollerRef.current?.scrollTo({ top: 0, behavior: "smooth" })}
              aria-label="Back to the player"
              className="mx-auto mb-3 flex items-center gap-1.5 rounded-full px-3 h-8 text-[11px] uppercase tracking-[0.14em] text-pearl-400 hover:text-pearl-100 hover:bg-white/[0.06] transition-colors"
            >
              <ChevronDown size={14} className="rotate-180" />
              Player
            </button>
            <div className="mx-auto w-full max-w-[min(92vw,520px)] flex-1 min-h-0 overflow-y-auto">
              <LyricsPanel
                artist={song.artist}
                title={song.title}
                durationSec={song.durationSec}
              />
            </div>
          </section>
        )}

      </div>
      </>
      )}
      <ReportTrackDialog
        trackId={song.id}
        trackTitle={song.title}
        open={reportOpen}
        onOpenChange={setReportOpen}
      />
    </div>
  );
}

/**
 * "Up next" as it renders inside the mobile sheet's full-screen queue mode.
 *
 * The wrapper header (title + Clear + count) lives in the sheet itself —
 * this component just renders the list rows and the Autoplay switch at the
 * bottom, so a caller can slot it into a page frame however they like.
 * Layout is designed for touch: bigger rows, always-visible drag handle
 * and remove button (a hover reveal makes no sense with no mouse), and
 * the list is scrollable inside whatever parent frames it.
 */
function QueueList({
  queueIds,
  tracks,
  autoplay,
  setAutoplay,
  onRemove,
  onMove,
  onPlay,
}: {
  queueIds: string[];
  tracks: Record<string, Song>;
  autoplay: boolean;
  setAutoplay: (v: boolean) => void;
  onRemove: (id: string) => void;
  onMove: (from: number, to: number) => void;
  onPlay: (index: number) => void;
}) {
  const upcoming = queueIds.map((id) => tracks[id]).filter(Boolean);
  const drag = useQueueDrag(onMove);

  return (
    <div>
      <div className={cn(drag.isDragging && "touch-none select-none")}>
        {upcoming.length === 0 ? (
          <div className="px-4 py-10 text-center">
            <ListX size={22} className="mx-auto text-pearl-600" />
            <p className="mt-2.5 text-[12.5px] text-pearl-400">Nothing queued</p>
            <p className="mt-1 text-[11.5px] text-pearl-600 leading-relaxed">
              {autoplay
                ? "When this track ends, similar songs keep playing."
                : "Playback will stop when this track ends."}
            </p>
          </div>
        ) : (
          <ul className="py-1.5">
            {upcoming.map((song, i) => {
              const isBeingDragged = drag.draggingId === song.id;
              return (
                <li
                  key={song.id}
                  ref={drag.registerRow(i)}
                  className={cn(
                    "transition-transform",
                    isBeingDragged
                      ? "z-10 opacity-90 scale-[1.02] shadow-2xl"
                      : "will-change-transform",
                  )}
                  style={{
                    transform: `translateY(${drag.rowOffset(i)}px)`,
                    transitionDuration: isBeingDragged ? "0ms" : "180ms",
                  }}
                >
                  <div
                    className={cn(
                      "flex items-center gap-2 px-3 py-2.5",
                      isBeingDragged && "bg-surface-hover rounded-lg mx-1",
                    )}
                  >
                    {/* Drag handle — grab, drag the row, drop. Touch-none so
                        the browser doesn't try to scroll the list at the same
                        time; pointer capture keeps subsequent move events
                        flowing to this button even if the finger drifts. */}
                    <button
                      type="button"
                      aria-label={`Drag ${song.title}`}
                      title="Drag to reorder"
                      {...drag.handleProps(song.id, i)}
                      className="h-9 w-6 -mx-1 grid place-items-center touch-none text-pearl-500 active:text-pearl-100 cursor-grab active:cursor-grabbing"
                    >
                      <GripVertical size={16} />
                    </button>
                    <CoverArt
                      seed={song.album + song.artist}
                      title={song.title}
                      size={38}
                      rounded="rounded-md"
                      artworkUrl={song.artworkUrl}
                    />
                    {/* Tap the song to jump to it; what was ahead of it is skipped. */}
                    <button
                      type="button"
                      onClick={() => onPlay(queueIds.indexOf(song.id))}
                      className="min-w-0 flex-1 text-left"
                    >
                      <div className="text-[12.5px] text-pearl-100 truncate leading-tight">
                        {song.title}
                      </div>
                      <div className="text-[11px] text-pearl-500 truncate leading-tight mt-0.5">
                        {song.artist}
                      </div>
                    </button>
                    <button
                      onClick={() => onRemove(song.id)}
                      aria-label={`Remove ${song.title} from the queue`}
                      title="Remove"
                      className="h-8 w-8 grid place-items-center rounded-full text-pearl-400 active:bg-white/[0.08] transition-colors duration-fast shrink-0"
                    >
                      <X size={16} />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <button
        onClick={() => setAutoplay(!autoplay)}
        role="switch"
        aria-checked={autoplay}
        className="flex items-center gap-2.5 px-4 py-3 border-t border-white/[0.06] text-left active:bg-surface-hover transition-colors duration-fast shrink-0"
      >
        <Sparkles
          size={14}
          className={cn("shrink-0", autoplay ? "text-iris-400" : "text-pearl-600")}
        />
        <span className="flex-1 min-w-0">
          <span className="block text-[12.5px] text-pearl-100 leading-tight">Autoplay</span>
          <span className="block text-[11px] text-pearl-500 leading-tight mt-0.5">
            Keep playing similar music
          </span>
        </span>
        <span
          aria-hidden
          className={cn(
            "relative h-[18px] w-8 rounded-full transition-colors duration-fast shrink-0",
            autoplay ? "bg-iris-500" : "bg-white/[0.12]",
          )}
        >
          <span
            className={cn(
              "absolute top-[3px] h-3 w-3 rounded-full bg-pearl-50 transition-[left] duration-fast",
              autoplay ? "left-[17px]" : "left-[3px]",
            )}
          />
        </span>
      </button>
    </div>
  );
}

