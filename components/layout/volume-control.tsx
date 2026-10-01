"use client";

import { useRef, useState } from "react";
import * as Slider from "@radix-ui/react-slider";
import { Volume, Volume1, Volume2, VolumeX } from "lucide-react";
import { usePlayer } from "@/lib/store";
import { cn } from "@/lib/utils";

/**
 * Volume, restored to the desktop bar.
 *
 * It was dropped once on the reasoning that the OS mixer does this better.
 * That holds for the machine's overall level, not for balancing one browser
 * tab against everything else on the desktop — which is the adjustment people
 * actually reach for while a track is playing, and the reason every web player
 * ships one. The store already persisted `volume` and the AudioEngine already
 * applied it; only the control was missing.
 *
 * Muting remembers the level it muted from, so unmuting returns to where the
 * listener had it rather than to a default.
 */
export function VolumeControl() {
  const volume = usePlayer((s) => s.volume);
  const setVolume = usePlayer((s) => s.setVolume);
  const [hovered, setHovered] = useState(false);
  // Not state: restoring on unmute must not trigger a render of its own, and
  // the value is only ever read inside the click handler.
  const beforeMute = useRef(0.7);

  const muted = volume === 0;
  const Icon = muted ? VolumeX : volume < 0.34 ? Volume : volume < 0.67 ? Volume1 : Volume2;

  const toggleMute = () => {
    if (muted) {
      setVolume(beforeMute.current || 0.7);
    } else {
      beforeMute.current = volume;
      setVolume(0);
    }
  };

  return (
    <div
      className="flex items-center gap-1.5"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <button
        onClick={toggleMute}
        aria-label={muted ? "Unmute" : "Mute"}
        title={muted ? "Unmute" : "Mute"}
        className="h-9 w-9 grid place-items-center rounded-full text-pearl-300 hover:text-pearl-50 hover:bg-surface-hover transition-colors duration-fast ease-standard shrink-0"
      >
        <Icon size={17} />
      </button>
      <Slider.Root
        className="relative flex items-center select-none touch-none w-[88px] h-4 cursor-pointer group"
        value={[muted ? 0 : volume]}
        min={0}
        max={1}
        step={0.01}
        onValueChange={(v) => setVolume(v[0])}
        aria-label="Volume"
      >
        <Slider.Track className="bg-white/[0.08] relative grow rounded-full h-[3px]">
          <Slider.Range
            className={cn(
              "absolute h-full rounded-full transition-colors duration-fast",
              hovered ? "bg-iris-400" : "bg-pearl-300",
            )}
          />
        </Slider.Track>
        {/* Thumb appears on hover/focus only — a permanently visible dot on a
            secondary control competes with the seek bar for attention. */}
        <Slider.Thumb
          className="block h-3 w-3 rounded-full bg-pearl-50 opacity-0 group-hover:opacity-100 focus:opacity-100 focus:outline-none transition-opacity duration-fast"
          aria-label="Volume"
        />
      </Slider.Root>
    </div>
  );
}
