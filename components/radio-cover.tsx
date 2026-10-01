"use client";

import { cn } from "@/lib/utils";
import type { RadioStation } from "@/lib/radio";

/**
 * Animated cover tile for a radio station. Instead of shipping GIFs
 * (heavy + hard to tint per station), we render a gradient background
 * with a floating emoji "sprite" and a stack of subtle circular pulses.
 * All animation is pure CSS keyframes so it stays crisp at any size.
 */
export function RadioCover({
  station,
  size = 200,
  className,
  rounded = "rounded-2xl",
}: {
  station: RadioStation;
  size?: number;
  className?: string;
  rounded?: string;
}) {
  const { emoji, from, via, to } = station.vibe;

  // A station with its own artwork shows that instead of the generated tile.
  // The gradient stays underneath as the background so a slow-loading or
  // broken image degrades to the old look rather than a blank square.
  if (station.imageUrl) {
    return (
      <div
        className={cn("relative overflow-hidden shrink-0", rounded, className)}
        style={{
          width: size,
          height: size,
          background: `linear-gradient(135deg, ${from} 0%, ${via} 50%, ${to} 100%)`,
        }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={station.imageUrl}
          alt={station.name}
          className="h-full w-full object-cover"
          loading="lazy"
          referrerPolicy="no-referrer"
          // A missing file would otherwise leave a broken-image glyph and the
          // alt text sitting on top of the gradient. Hiding the element on
          // error makes the fallback a clean gradient tile instead.
          onError={(e) => {
            e.currentTarget.style.display = "none";
          }}
        />
      </div>
    );
  }

  return (
    <div
      className={cn(
        "relative overflow-hidden shrink-0",
        rounded,
        className,
      )}
      style={{
        width: size,
        height: size,
        background: `linear-gradient(135deg, ${from} 0%, ${via} 50%, ${to} 100%)`,
      }}
    >
      {/* Slow rotating vinyl label */}
      <div
        className="absolute rounded-full bg-black/25 mix-blend-multiply radio-vinyl"
        style={{
          top: "50%",
          left: "50%",
          width: size * 0.9,
          height: size * 0.9,
          transform: "translate(-50%, -50%)",
        }}
      />
      <div
        className="absolute rounded-full bg-white/12 radio-ring-2"
        style={{
          top: "50%",
          left: "50%",
          width: size * 0.55,
          height: size * 0.55,
          transform: "translate(-50%, -50%)",
        }}
      />
      {/* Floating emoji sprite */}
      <div
        className="absolute inset-0 grid place-items-center pointer-events-none"
        aria-hidden
      >
        <span
          className="radio-bob"
          style={{ fontSize: size * 0.32, filter: "drop-shadow(0 4px 8px rgba(0,0,0,0.35))" }}
        >
          {emoji}
        </span>
      </div>
      {/* Corner noise / grain overlay for texture */}
      <div className="absolute inset-0 grain opacity-40 pointer-events-none" />

      <style jsx>{`
        @keyframes radio-vinyl-spin {
          from {
            transform: translate(-50%, -50%) rotate(0deg);
          }
          to {
            transform: translate(-50%, -50%) rotate(360deg);
          }
        }
        @keyframes radio-ring-pulse {
          0%, 100% {
            transform: translate(-50%, -50%) scale(1);
            opacity: 0.35;
          }
          50% {
            transform: translate(-50%, -50%) scale(1.15);
            opacity: 0.15;
          }
        }
        @keyframes radio-bob-anim {
          0%, 100% {
            transform: translateY(0) rotate(-6deg);
          }
          50% {
            transform: translateY(-6%) rotate(6deg);
          }
        }
        .radio-vinyl {
          animation: radio-vinyl-spin 22s linear infinite;
        }
        .radio-ring-2 {
          animation: radio-ring-pulse 4s ease-in-out infinite;
        }
        .radio-bob {
          display: inline-block;
          animation: radio-bob-anim 3.5s ease-in-out infinite;
        }
        @media (prefers-reduced-motion: reduce) {
          .radio-vinyl,
          .radio-ring-2,
          .radio-bob {
            animation: none;
          }
        }
      `}</style>
    </div>
  );
}
