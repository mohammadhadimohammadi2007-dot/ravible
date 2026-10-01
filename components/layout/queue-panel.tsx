"use client";

import { useEffect, useRef, useState } from "react";
import { GripVertical, ListX, Sparkles, Trash2, X } from "lucide-react";
import { usePlayer } from "@/lib/store";
import { CoverArt } from "@/components/cover-art";
import { formatTime, cn } from "@/lib/utils";
import { useQueueDrag } from "@/lib/hooks/use-queue-drag";

/**
 * "Up next" — the queue the player is actually holding.
 *
 * The queue has always existed in the store; there was simply no way to look
 * at it, so a listener could not tell what a shuffle had lined up or why
 * playback carried on past the album they picked. This surfaces `queueIds` in
 * order, lets a track be dropped, and puts the autoplay switch next to the
 * thing it affects — the tail of the queue — rather than in a settings page.
 *
 * Rendered as a popover anchored above the player bar. Desktop only; the
 * mobile bar routes to the now-playing sheet instead.
 */
export function QueuePanel({
  onClose,
  anchorRef,
}: {
  onClose: () => void;
  /**
   * The button that opened this. Its own clicks must not count as "outside":
   * the dismiss handler fires on mousedown and the button's toggle fires on
   * the click that follows, so without this the panel closed and immediately
   * reopened — pressing the queue button again appeared to do nothing.
   */
  anchorRef?: React.RefObject<HTMLElement | null>;
}) {
  const queueIds = usePlayer((s) => s.queueIds);
  const tracks = usePlayer((s) => s.tracks);
  const autoplay = usePlayer((s) => s.autoplay);
  const setAutoplay = usePlayer((s) => s.setAutoplay);
  const removeFromQueue = usePlayer((s) => s.removeFromQueue);
  const moveInQueue = usePlayer((s) => s.moveInQueue);
  const clearQueue = usePlayer((s) => s.clearQueue);
  const playFromQueue = usePlayer((s) => s.playFromQueue);
  const [armClear, setArmClear] = useState(false);
  // Disarm on its own so a stray click later can't clear the queue.
  useEffect(() => {
    if (!armClear) return;
    const t = setTimeout(() => setArmClear(false), 4000);
    return () => clearTimeout(t);
  }, [armClear]);

  const ref = useRef<HTMLDivElement | null>(null);

  // Dismiss on outside click or Escape, the way the other popovers behave.
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (anchorRef?.current?.contains(target)) return;
      if (ref.current && !ref.current.contains(target)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [onClose, anchorRef]);

  const upcoming = queueIds.map((id) => tracks[id]).filter(Boolean);
  const drag = useQueueDrag(moveInQueue);

  return (
    <div
      ref={ref}
      role="dialog"
      aria-label="Queue"
      className="absolute bottom-full right-0 mb-3 w-[360px] max-h-[min(60vh,480px)] flex flex-col rounded-2xl card-elevated shadow-2xl overflow-hidden"
    >
      <div className="flex items-center justify-between px-4 py-3 border-b border-white/[0.06] shrink-0">
        <div className="text-[13px] font-medium text-pearl-50">
          Up next
          {upcoming.length > 0 && (
            <span className="ml-2 text-[11px] text-pearl-500 font-normal">
              {upcoming.length} {upcoming.length === 1 ? "song" : "songs"}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          {/* Two-step clear: the first click arms it, the second clears.
              A single click used to wipe the whole queue with no undo. A
              modal can't be used here — the panel closes on any click
              outside itself, which a portalled dialog counts as. */}
          {upcoming.length > 0 &&
            (armClear ? (
              <button
                onClick={() => {
                  clearQueue();
                  setArmClear(false);
                }}
                aria-label="Confirm: clear the queue"
                className="h-7 px-2.5 rounded-full text-[11.5px] font-medium bg-blush-500/15 text-blush-300 hover:bg-blush-500/25 transition-colors duration-fast"
              >
                Clear all?
              </button>
            ) : (
              <button
                onClick={() => setArmClear(true)}
                title="Clear the queue"
                aria-label="Clear the queue"
                className="h-7 w-7 grid place-items-center rounded-full text-pearl-400 hover:text-pearl-50 hover:bg-surface-hover transition-colors duration-fast"
              >
                <Trash2 size={14} />
              </button>
            ))}
          <button
            onClick={onClose}
            aria-label="Close queue"
            className="h-7 w-7 grid place-items-center rounded-full text-pearl-400 hover:text-pearl-50 hover:bg-surface-hover transition-colors duration-fast"
          >
            <X size={15} />
          </button>
        </div>
      </div>

      <div className="overflow-y-auto flex-1 min-h-0">
        {upcoming.length === 0 ? (
          <div className="px-4 py-8 text-center">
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
                    "group transition-transform",
                    isBeingDragged
                      ? "z-10 opacity-90 scale-[1.02]"
                      : "will-change-transform",
                  )}
                  style={{
                    transform: `translateY(${drag.rowOffset(i)}px)`,
                    transitionDuration: isBeingDragged ? "0ms" : "180ms",
                  }}
                >
                  <div
                    className={cn(
                      "flex items-center gap-2 px-3 py-2 transition-colors duration-fast",
                      isBeingDragged
                        ? "bg-surface-hover rounded-lg shadow-2xl mx-1"
                        : "hover:bg-surface-hover",
                    )}
                  >
                    {/* Drag handle — the whole "grab and drag" affordance.
                        Touch-none stops the browser from stealing the drag
                        as a scroll gesture on trackpads and phones. */}
                    <button
                      type="button"
                      aria-label={`Drag ${song.title}`}
                      title="Drag to reorder"
                      {...drag.handleProps(song.id, i)}
                      className="h-7 w-5 -mx-1 grid place-items-center touch-none text-pearl-500 opacity-0 group-hover:opacity-100 focus:opacity-100 hover:text-pearl-100 cursor-grab active:cursor-grabbing transition-opacity duration-fast"
                    >
                      <GripVertical size={14} />
                    </button>
                    <span className="w-4 text-[11px] font-mono text-pearl-600 tabular-nums text-right shrink-0">
                      {i + 1}
                    </span>
                    <CoverArt
                      seed={song.album + song.artist}
                      title={song.title}
                      size={36}
                      rounded="rounded-md"
                      artworkUrl={song.artworkUrl}
                    />
                    {/* Tap the song to jump to it; what was ahead of it is skipped. */}
                    <button
                      type="button"
                      onClick={() => playFromQueue(queueIds.indexOf(song.id))}
                      title={`Play ${song.title} now`}
                      className="min-w-0 flex-1 text-left group/title"
                    >
                      <div className="text-[12.5px] text-pearl-100 truncate leading-tight group-hover/title:underline underline-offset-2">
                        {song.title}
                      </div>
                      <div className="text-[11px] text-pearl-500 truncate leading-tight mt-0.5">
                        {song.artist}
                      </div>
                    </button>
                    <span className="text-[11px] font-mono text-pearl-600 tabular-nums shrink-0">
                      {formatTime(song.durationSec)}
                    </span>
                    <button
                      onClick={() => removeFromQueue(song.id)}
                      aria-label={`Remove ${song.title} from the queue`}
                      title="Remove"
                      className="h-7 w-7 grid place-items-center rounded-full text-pearl-500 opacity-0 group-hover:opacity-100 focus:opacity-100 hover:text-pearl-50 hover:bg-white/[0.06] transition-all duration-fast shrink-0"
                    >
                      <X size={14} />
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* Autoplay sits with the queue because it describes what happens at the
          end of it — a setting about this list, shown on this list. */}
      <button
        onClick={() => setAutoplay(!autoplay)}
        role="switch"
        aria-checked={autoplay}
        className="flex items-center gap-2.5 px-4 py-3 border-t border-white/[0.06] text-left hover:bg-surface-hover transition-colors duration-fast shrink-0"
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
