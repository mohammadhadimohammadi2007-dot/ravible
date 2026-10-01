"use client";

import { useEffect } from "react";
import { usePlayer } from "@/lib/store";

/**
 * Rehydrates the persisted player slice (likes, volume, loop) after the
 * client mounts. Previously this component also ran a 1-second setInterval
 * calling `usePlayer.tick()` to advance progressSec for seed songs that had
 * no audio source. That code path is gone — playback progress now comes
 * exclusively from AudioEngine's `timeupdate`, so a wall-clock timer is
 * both unnecessary and a source of phantom progress on paused audio.
 */
export function TickerProvider({ children }: { children: React.ReactNode }) {
  useEffect(() => {
    usePlayer.persist.rehydrate();
  }, []);
  return <>{children}</>;
}
