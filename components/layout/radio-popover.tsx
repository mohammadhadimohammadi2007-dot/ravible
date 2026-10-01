"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Loader2, Pause, Play, Radio as RadioIcon, X } from "lucide-react";
import { STATIONS, stationToSong } from "@/lib/radio";
import { RadioCover } from "@/components/radio-cover";
import { usePlayer, useToasts } from "@/lib/store";
import { cn } from "@/lib/utils";

/**
 * Sidebar-anchored radio picker. Click the "Radio" row in the sidebar,
 * a portal-rendered popover opens with a station per row. Each row has
 * a play/stop button, the station's tagline, and a live listener count
 * that's polled every 10 s from `/api/radio/counts`. No dedicated page,
 * no navigation — you can browse the site while the station streams
 * from the mini-player.
 */
export function RadioPopover({ onClose }: { onClose: () => void }) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [loadingId, setLoadingId] = useState<string | null>(null);

  const currentId = usePlayer((s) => s.currentId);
  const isPlaying = usePlayer((s) => s.isPlaying);
  const playTrack = usePlayer((s) => s.playTrack);
  const pause = usePlayer((s) => s.pause);
  const push = useToasts((s) => s.push);

  // Fetch listener counts every 10 seconds while the popover is open.
  const fetchCounts = useCallback(async () => {
    try {
      const res = await fetch("/api/radio/counts", { cache: "no-store" });
      if (!res.ok) return;
      const body = (await res.json()) as { counts: Record<string, number> };
      setCounts(body.counts ?? {});
    } catch {
      /* offline is fine; leave counts as-is */
    }
  }, []);

  useEffect(() => {
    fetchCounts();
    const t = setInterval(fetchCounts, 10_000);
    return () => clearInterval(t);
  }, [fetchCounts]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  if (typeof window === "undefined") return null;

  const handleToggle = (stationId: string) => {
    const songId = `radio:${stationId}`;
    const station = STATIONS.find((s) => s.id === stationId);
    if (!station) return;
    if (currentId === songId && isPlaying) {
      pause();
      return;
    }
    // Loading state hint — the ffmpeg spawn + first MP3 chunk takes a
    // couple of seconds on a cold station.
    setLoadingId(stationId);
    playTrack(stationToSong(station));
    push({
      title: `Tuning in — ${station.name}`,
      detail: station.tagline,
      kind: "song",
    });
    setTimeout(() => setLoadingId(null), 4000);
  };

  return createPortal(
    <div className="fixed inset-0 z-[150] flex items-end sm:items-center sm:justify-start pointer-events-none">
      <div
        className="absolute inset-0 pointer-events-auto bg-ink-950/40 backdrop-blur-sm sm:hidden"
        onClick={onClose}
      />
      <div
        ref={menuRef}
        className={cn(
          "pointer-events-auto relative w-full sm:w-[360px] card-elevated",
          "rounded-t-2xl sm:rounded-2xl shadow-lg",
          "sm:m-4 sm:ml-[248px] max-h-[85dvh] overflow-y-auto",
        )}
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-white/[0.05]">
          <div className="flex items-center gap-2">
            <RadioIcon size={14} className="text-iris-300" />
            <span className="text-[13px] text-pearl-50 font-medium">Radio</span>
            <span className="text-[10.5px] uppercase tracking-[0.14em] text-blush-400 inline-flex items-center gap-1">
              <span className="h-1.5 w-1.5 rounded-full bg-blush-400 animate-pulse" />
              Live
            </span>
          </div>
          <button
            onClick={onClose}
            aria-label="Close"
            className="h-8 w-8 grid place-items-center rounded-lg text-pearl-400 hover:text-pearl-100 hover:bg-white/[0.06]"
          >
            <X size={14} />
          </button>
        </div>

        <ul className="p-2">
          {STATIONS.map((station) => {
            const songId = `radio:${station.id}`;
            const active = currentId === songId;
            const showPause = active && isPlaying;
            const loading = loadingId === station.id;
            const count = counts[station.id] ?? 0;
            return (
              <li key={station.id}>
                <button
                  onClick={() => handleToggle(station.id)}
                  className={cn(
                    "w-full flex items-center gap-3 p-2 rounded-xl transition-colors text-left",
                    active ? "bg-white/[0.06]" : "hover:bg-white/[0.04]",
                  )}
                >
                  <RadioCover station={station} size={52} rounded="rounded-lg" />
                  <div className="min-w-0 flex-1">
                    <div className="text-[13.5px] text-pearl-50 truncate">{station.name}</div>
                    <div className="text-[11.5px] text-pearl-400 truncate leading-snug">
                      {station.tagline}
                    </div>
                    <div className="mt-1 flex items-center gap-1.5 text-[10.5px] text-pearl-500">
                      <span className="inline-flex items-center gap-1">
                        <span
                          className={cn(
                            "h-1.5 w-1.5 rounded-full",
                            count > 0 ? "bg-mint-400" : "bg-pearl-600",
                          )}
                        />
                        {count} {count === 1 ? "listener" : "listeners"}
                      </span>
                    </div>
                  </div>
                  <span
                    className={cn(
                      "h-10 w-10 shrink-0 grid place-items-center rounded-full",
                      active ? "bg-pearl-50 text-ink-950" : "bg-white/[0.06] text-pearl-100",
                    )}
                  >
                    {loading && !active ? (
                      <Loader2 size={16} className="animate-spin" />
                    ) : showPause ? (
                      <Pause size={16} fill="currentColor" />
                    ) : (
                      <Play size={16} fill="currentColor" className="translate-x-[1px]" />
                    )}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </div>,
    document.body,
  );
}
