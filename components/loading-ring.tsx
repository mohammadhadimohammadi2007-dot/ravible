import { cn } from "@/lib/utils";

/**
 * Spinning arc rendered around a play button while the audio source is
 * loading. Absolutely positioned — drop it inside a `relative` parent that
 * contains the button. The `inset` offset determines how far out the ring
 * sits from the button edge.
 */
export function LoadingRing({
  show,
  inset = -5,
  className,
}: {
  show: boolean;
  /** Negative px value; ring extends this far beyond the parent bounds. */
  inset?: number;
  className?: string;
}) {
  if (!show) return null;
  return (
    <span
      aria-hidden
      className={cn(
        "pointer-events-none absolute z-10 animate-spin motion-reduce:animate-none",
        className,
      )}
      style={{ inset }}
    >
      <svg viewBox="0 0 100 100" className="h-full w-full">
        {/* Faint background circle so the arc reads as a partial fill of a
            full ring, not a stray comma of ink floating in space. */}
        <circle
          cx="50"
          cy="50"
          r="46"
          fill="none"
          stroke="currentColor"
          strokeOpacity="0.18"
          strokeWidth="6"
        />
        {/* Foreground arc — ~28% of the circumference. */}
        <circle
          cx="50"
          cy="50"
          r="46"
          fill="none"
          stroke="currentColor"
          strokeWidth="6"
          strokeLinecap="round"
          strokeDasharray="82 289"
        />
      </svg>
    </span>
  );
}
