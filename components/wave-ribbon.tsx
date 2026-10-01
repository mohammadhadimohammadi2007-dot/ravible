"use client";

import { useMemo } from "react";
import { hashString } from "@/lib/utils";

/**
 * Signature "sync ribbon" — a horizontal waveform of bars.
 * Uses CSS animation with deterministic per-bar delays so SSR & client match.
 */
export function WaveRibbon({
  seed = "default",
  bars = 48,
  className = "",
  height = 32,
  active = true,
}: {
  seed?: string;
  bars?: number;
  className?: string;
  height?: number;
  active?: boolean;
}) {
  const config = useMemo(() => {
    const h = hashString(seed);
    const round = (n: number, d = 3) => {
      const f = Math.pow(10, d);
      return Math.round(n * f) / f;
    };
    return Array.from({ length: bars }, (_, i) => {
      const v = Math.abs(Math.sin((i + h) * 0.35) * Math.cos((i + h) * 0.13));
      const height = round(0.2 + v * 0.8, 3);
      const delay = round(((i * 73 + h) % 100) / 100, 2);
      const dur = round(1.2 + (((i * 41 + h) % 100) / 100) * 1.4, 2);
      return { height, delay, dur };
    });
  }, [seed, bars]);

  return (
    <div
      className={"flex items-center gap-[2px] " + className}
      style={{ height }}
      aria-hidden
    >
      {config.map((c, i) => (
        <span
          key={i}
          className="rounded-full"
          style={{
            width: "2px",
            height: `${(c.height * 100).toFixed(1)}%`,
            background:
              i < bars * 0.35
                ? "linear-gradient(180deg, #B7A6FF, #7C5CFF)"
                : "linear-gradient(180deg, rgba(255,255,255,0.35), rgba(255,255,255,0.12))",
            transformOrigin: "center",
            animation: active
              ? `wave ${c.dur}s ease-in-out ${c.delay}s infinite`
              : "none",
          }}
        />
      ))}
    </div>
  );
}
