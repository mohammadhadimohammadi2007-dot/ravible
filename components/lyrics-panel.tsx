"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { usePlayer } from "@/lib/store";
import { cn } from "@/lib/utils";

type SyncedLine = { t: number; text: string };
type Payload = {
  found: boolean;
  plain: string | null;
  synced: SyncedLine[] | null;
};

/**
 * Lyrics for the current track.
 *
 * Two modes, decided by what the source has:
 *
 *   synced — one timestamp per line, so the line being sung is highlighted
 *            and scrolled to. Position comes from the player store's
 *            `progressSec`, which the audio element already updates ~4x/s;
 *            nothing new needs to be wired to the <audio> element.
 *   plain  — a single block, rendered as-is.
 *
 * Fetch is keyed on artist+title+duration and the server caches hard, so
 * flipping the panel open and shut costs nothing after the first look.
 */
export function LyricsPanel({
  artist,
  title,
  durationSec,
  className,
}: {
  artist: string;
  title: string;
  durationSec: number;
  className?: string;
}) {
  const [data, setData] = useState<Payload | null>(null);
  const [state, setState] = useState<"idle" | "loading" | "error">("idle");
  const progressSec = usePlayer((s) => s.progressSec);

  useEffect(() => {
    if (!artist || !title) return;
    let cancelled = false;
    setState("loading");
    setData(null);
    const params = new URLSearchParams({
      artist,
      title,
      duration: String(Math.round(durationSec || 0)),
    });
    fetch(`/api/lyrics?${params}`, { cache: "no-store" })
      .then(async (r) => {
        if (!r.ok) throw new Error(String(r.status));
        return (await r.json()) as Payload;
      })
      .then((body) => {
        if (cancelled) return;
        setData(body);
        setState("idle");
      })
      .catch(() => {
        if (!cancelled) setState("error");
      });
    return () => {
      cancelled = true;
    };
  }, [artist, title, durationSec]);

  const synced = data?.synced ?? null;

  /**
   * Persian lyrics need more than a different font.
   *
   * They were being drawn by whatever the OS fell back to — Tahoma, usually —
   * at a Latin line-height, centred as left-to-right text. Persian script has
   * taller ascenders and descenders and needs the looser leading Vazirmatn is
   * designed for, and the paragraph direction has to be right-to-left or any
   * line mixing Latin (a name, a bracketed note) reorders on screen.
   *
   * Detection is on the lyrics themselves rather than the track's language
   * tag, which the sources rarely carry. One Arabic-script character is
   * enough — a Persian lyric sheet is never mostly Latin.
   */
  const isRtl = useMemo(() => {
    const sample = synced ? synced.map((l) => l.text).join(" ") : (data?.plain ?? "");
    return /[؀-ۿݐ-ݿﭐ-﷿ﹰ-﻿]/.test(sample);
  }, [synced, data?.plain]);

  const scriptClass = isRtl ? "font-fa leading-loose" : "leading-snug";

  /**
   * Index of the line currently being sung: the last one whose timestamp has
   * passed. Binary search because this recomputes on every progress tick and
   * a long song is several hundred lines.
   */
  const activeIndex = useMemo(() => {
    if (!synced || synced.length === 0) return -1;
    let lo = 0;
    let hi = synced.length - 1;
    let found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (synced[mid].t <= progressSec) {
        found = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return found;
  }, [synced, progressSec]);

  // Keep the active line in view. We scroll ONLY the nearest scrollable
  // ancestor (found by walking up the DOM) with a direct `scrollTo` on
  // that element, never `scrollIntoView` — `scrollIntoView` walks up
  // every scrollable ancestor and yanks the whole page along, so as
  // soon as a song started the outer sheet would jump from the artwork
  // to the lyrics on its own. Direct `scrollTo` on the container the
  // lyrics live in leaves every parent alone.
  const activeRef = useRef<HTMLParagraphElement | null>(null);
  useEffect(() => {
    const el = activeRef.current;
    if (!el) return;
    let scroller: HTMLElement | null = el.parentElement;
    while (scroller) {
      const style = getComputedStyle(scroller);
      const overflow = `${style.overflowY} ${style.overflow}`;
      if (/auto|scroll|overlay/.test(overflow)) break;
      scroller = scroller.parentElement;
    }
    if (!scroller) return;
    const containerRect = scroller.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    // Line's current offset relative to the container's viewport, plus
    // the container's current scroll, gives the absolute target that
    // puts the line's centre on the container's centre.
    const target =
      scroller.scrollTop +
      (elRect.top - containerRect.top) -
      containerRect.height / 2 +
      elRect.height / 2;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    scroller.scrollTo({ top: Math.max(0, target), behavior: reduce ? "auto" : "smooth" });
  }, [activeIndex]);

  if (state === "loading") {
    return (
      <div className={cn("flex items-center justify-center gap-2 py-10 text-pearl-400 text-[13px]", className)}>
        <Loader2 size={14} className="animate-spin" />
        Looking for lyrics…
      </div>
    );
  }

  if (state === "error") {
    return (
      <div className={cn("py-10 text-center text-[13px] text-pearl-500", className)}>
        Couldn&apos;t load lyrics right now.
      </div>
    );
  }

  if (!data?.found) {
    return (
      <div className={cn("py-10 text-center text-[13px] text-pearl-500", className)}>
        No lyrics found for this track.
      </div>
    );
  }

  if (synced && synced.length > 0) {
    return (
      <div className={cn("py-4", className)} dir={isRtl ? "rtl" : "ltr"}>
        {synced.map((line, i) => {
          const isActive = i === activeIndex;
          const isPast = i < activeIndex;
          return (
            <p
              key={`${line.t}-${i}`}
              ref={isActive ? activeRef : undefined}
              className={cn(
                "px-1 py-1.5 text-center transition-colors duration-300",
                scriptClass,
                isActive
                  ? "text-pearl-50 text-[17px] font-medium"
                  : isPast
                    ? "text-pearl-500 text-[15px]"
                    : "text-pearl-400 text-[15px]",
              )}
            >
              {/* Instrumental gaps come through as empty lines; a dot keeps
                  the rhythm of the scroll instead of collapsing the space. */}
              {line.text || "·"}
            </p>
          );
        })}
      </div>
    );
  }

  return (
    <p
      dir={isRtl ? "rtl" : "ltr"}
      className={cn(
        "py-4 px-1 text-center text-[15px] text-pearl-300 whitespace-pre-line",
        isRtl ? "font-fa leading-loose" : "leading-relaxed",
        className,
      )}
    >
      {data.plain}
    </p>
  );
}
