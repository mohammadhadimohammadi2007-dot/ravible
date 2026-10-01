"use client";

import { cn } from "@/lib/utils";

/**
 * Ravible brand logo — the official artwork (ribbon "R" + equalizer bars,
 * iris→blush gradient) shipped as transparent-background assets in
 * public/brand/.
 *
 * `withWordmark` (default true) renders the full horizontal lockup
 * (mark + "Ravible"); pass false for the bare mark (app icon, tight spaces).
 * `size` is the rendered height in px.
 */
export function Logo({
  className,
  size = 32,
  withWordmark = true,
  fluid = false,
}: {
  className?: string;
  size?: number;
  withWordmark?: boolean;
  /**
   * Fill the parent's width instead of using a fixed `size` height. Use in a
   * container (like the sidebar header) where the logo should be as large as
   * the column allows — the horizontal lockup can't grow past the column's
   * width, so width-filling is its biggest legible size there.
   */
  fluid?: boolean;
}) {
  const src = withWordmark ? "/brand/ravible-logo.webp" : "/brand/ravible-mark.png";
  return (
    <span className={cn(fluid ? "block w-full" : "inline-flex items-center", className)}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={src}
        alt="Ravible"
        style={
          fluid
            ? { width: "100%", height: "auto", display: "block" }
            : { height: size, width: "auto", display: "block" }
        }
        draggable={false}
      />
    </span>
  );
}
