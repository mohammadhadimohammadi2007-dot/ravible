"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2, Pause, Play, Users } from "lucide-react";
import { STATIONS, stationToSong, type RadioStation } from "@/lib/radio";
import { RadioCover } from "@/components/radio-cover";
import { usePlayer, useToasts } from "@/lib/store";
import { cn } from "@/lib/utils";

export default function RadioPage() {
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [loadingId, setLoadingId] = useState<string | null>(null);

  const currentId = usePlayer((s) => s.currentId);
  const isPlaying = usePlayer((s) => s.isPlaying);
  const playTrack = usePlayer((s) => s.playTrack);
  const pause = usePlayer((s) => s.pause);
  const push = useToasts((s) => s.push);

  const fetchCounts = useCallback(async () => {
    try {
      const res = await fetch("/api/radio/counts", { cache: "no-store" });
      if (!res.ok) return;
      const body = (await res.json()) as { counts: Record<string, number> };
      setCounts(body.counts ?? {});
    } catch {
      /* silent — leave counts as-is */
    }
  }, []);

  useEffect(() => {
    fetchCounts();
    const t = setInterval(fetchCounts, 10_000);
    return () => clearInterval(t);
  }, [fetchCounts]);

  const totalListeners = Object.values(counts).reduce((a, b) => a + b, 0);

  return (
    <div className="space-y-8 pb-8">
      <header>
        <div className="text-[10.5px] uppercase tracking-[0.16em] text-iris-300 inline-flex items-center gap-2">
          <span className="h-1.5 w-1.5 rounded-full bg-blush-400 animate-pulse" />
          {/* Count only once there is one — "0 listeners" undersold it. */}
          {totalListeners > 0
            ? `Live · ${totalListeners} ${totalListeners === 1 ? "listener" : "listeners"} across all stations`
            : "Live · 24/7"}
        </div>
        <h1 className="mt-1 font-display font-semibold text-pearl-50 text-[36px] leading-tight tracking-tight">
          Radio
        </h1>
        <p className="mt-1 text-[13px] text-pearl-400 max-w-2xl">
          Live stations — everyone tuned in hears the same second.
        </p>
      </header>

      {/* Two up on phones, four-five on desktop. It was one card per row on a
          phone — each station a full screen tall — and three huge squares
          across on a laptop. */}
      <section className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5 gap-3 sm:gap-4">
        {STATIONS.map((station) => (
          <StationCard
            key={station.id}
            station={station}
            listenerCount={counts[station.id] ?? 0}
            loading={loadingId === station.id}
            active={currentId === `radio:${station.id}`}
            isPlaying={isPlaying}
            onToggle={() => {
              const songId = `radio:${station.id}`;
              if (currentId === songId && isPlaying) {
                pause();
                return;
              }
              setLoadingId(station.id);
              playTrack(stationToSong(station));
              push({
                title: `Tuning in — ${station.name}`,
                detail: station.tagline,
                kind: "song",
              });
              setTimeout(() => setLoadingId(null), 4000);
            }}
          />
        ))}
      </section>

    </div>
  );
}

function StationCard({
  station,
  listenerCount,
  loading,
  active,
  isPlaying,
  onToggle,
}: {
  station: RadioStation;
  listenerCount: number;
  loading: boolean;
  active: boolean;
  isPlaying: boolean;
  onToggle: () => void;
}) {
  const showPause = active && isPlaying;

  return (
    <div className="group relative card rounded-2xl p-2.5 sm:p-3 flex flex-col gap-3 hover:bg-white/[0.04] transition-colors min-w-0">
      <div className="relative">
        <RadioCover station={station} size={280} className="!w-full !h-auto aspect-square" />
        <button
          onClick={onToggle}
          aria-label={showPause ? "Pause" : "Play"}
          style={!active ? ({ "--reveal-off": "translateY(0.5rem)" } as React.CSSProperties) : undefined}
          className={cn(
            "absolute bottom-2 right-2 sm:bottom-3 sm:right-3 h-10 w-10 sm:h-12 sm:w-12 rounded-full grid place-items-center transition-all shadow-lg",
            "bg-pearl-50 text-ink-950",
            // On touch devices there's no hover event to reveal the button,
            // so it stays visible by default and hover on desktop only
            // sharpens the affordance. `reveal` keys this to the pointer
            // (globals.css) rather than the `sm:` width proxy, which hid the
            // button on touchscreen laptops. Non-active state keeps it subtle.
            active
              ? "opacity-100 scale-100"
              : "reveal",
            "hover:scale-105 active:scale-95",
          )}
        >
          {loading && !active ? (
            <Loader2 size={18} className="animate-spin" />
          ) : showPause ? (
            <Pause size={18} fill="currentColor" />
          ) : (
            <Play size={18} fill="currentColor" className="translate-x-[1px]" />
          )}
        </button>
        {active && (
          <span className="absolute top-3 left-3 inline-flex items-center gap-1.5 rounded-full bg-blush-500/90 px-2.5 py-1 text-[10.5px] font-semibold text-white uppercase tracking-wide shadow-lg">
            <span className="h-1.5 w-1.5 rounded-full bg-white animate-pulse" />
            Live
          </span>
        )}
        {/* Hidden at zero — a "0" on every card said the place was empty. */}
        {listenerCount > 0 && (
          <span className="absolute top-3 right-3 inline-flex items-center gap-1 rounded-full bg-ink-950/70 px-2 py-1 text-[10.5px] font-medium text-pearl-100 backdrop-blur-sm">
            <Users size={11} />
            {listenerCount}
          </span>
        )}
      </div>

      <div className="min-w-0 px-0.5">
        <h3 className="text-[14px] sm:text-[15.5px] text-pearl-50 font-medium truncate">
          {station.name}
        </h3>
        <p className="mt-0.5 text-[11.5px] sm:text-[12.5px] text-pearl-400 leading-snug line-clamp-2">
          {station.tagline}
        </p>
        <div className="mt-2.5 hidden sm:flex flex-wrap gap-1.5">
          {station.tags.map((t) => (
            <span
              key={t}
              className="text-[10.5px] rounded-full border border-white/[0.06] bg-white/[0.02] px-2 py-0.5 text-pearl-300"
            >
              {t}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}
