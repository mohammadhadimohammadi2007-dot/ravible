"use client";

import { useEffect, useState } from "react";
import { gradientFromSeed, hashString, cn, firstGlyph, proxyImageUrl } from "@/lib/utils";

type Props = {
  seed: string;
  title?: string;
  size?: number;
  className?: string;
  rounded?: string;
  artworkUrl?: string;
  /**
   * Optional metadata used by the fallback chain when the primary artwork
   * fails to load (or was never supplied). We try, in order:
 *   1. artworkUrl through the artwork proxy, then its original URL
   *   2. /api/cover?album=<album>&artist=<artist>         (album cover)
   *   3. /api/cover?artist=<artist>                       (artist cover)
   *   4. deterministic gradient (existing fallback)
   * Skipped tiers (missing artist/album) are omitted quietly.
   */
  artist?: string;
  album?: string;
  /**
   * Fill the container width and stay square, instead of locking to `size`.
   * `size` still sets the fallback initial's type size. Used where the cover
   * has to track a flexible column — the desktop now-playing panel — rather
   * than a fixed slot in a list.
   */
  fluid?: boolean;
};

/**
 * If a real cover URL is available (either the passed `artworkUrl` or one
 * of the fallback lookups below) render it in the rounded shell. When the
 * fallback chain exhausts, render a deterministic gradient with a subtle
 * "vinyl label" so seed / offline / imported tracks still look intentional.
 */
export function CoverArt({
  seed,
  title,
  size = 96,
  className,
  rounded = "rounded-xl",
  artworkUrl,
  artist,
  album,
  fluid = false,
}: Props) {
  const dim = fluid ? undefined : { width: size, height: size };
  const box = fluid ? "w-full aspect-square" : "shrink-0";

  // Fallback chain: which URL to attempt next after the current one errors.
  // Recomputed whenever the inputs change so a track switch doesn't inherit
  // the previous item's failure state.
  const chain: string[] = [];
  if (artworkUrl) {
    const proxied = proxyImageUrl(artworkUrl);
    if (proxied && proxied !== artworkUrl) chain.push(proxied);
    chain.push(artworkUrl);
  }
  if (artist && album) {
    chain.push(
      `/api/cover?album=${encodeURIComponent(album)}&artist=${encodeURIComponent(artist)}`,
    );
  }
  if (artist) chain.push(`/api/cover?artist=${encodeURIComponent(artist)}`);

  const chainKey = chain.join("|");
  const [index, setIndex] = useState(0);
  const [loadedUrl, setLoadedUrl] = useState<string>();
  useEffect(() => {
    // Chain composition changed (new track, new inputs) — reset to the
    // top of the chain. Without this a fresh row would inherit the
    // previous row's exhausted state and skip straight to the gradient.
    setIndex(0);
  }, [chainKey]);

  const currentUrl = chain[index];

  const [a, b, c] = gradientFromSeed(seed);
  const h = hashString(seed);
  const angle = (h % 180) - 90;
  const radius = 24 + (h % 20);
  const cx = 25 + (h % 40);
  const cy = 30 + ((h >> 3) % 30);
  const initial = firstGlyph(title ?? seed).toUpperCase();

  return (
    <div className={cn("relative overflow-hidden", box, rounded, className)} style={dim}>
      <div
        className="absolute inset-0"
        style={{ background: `linear-gradient(${angle}deg, ${a} 0%, ${b} 55%, ${c} 100%)` }}
      />
      <div
        className="absolute inset-0"
        style={{
          background: `radial-gradient(${radius * 3}% ${radius * 3}% at ${cx}% ${cy}%, rgba(255,255,255,0.35), transparent 60%)`,
          mixBlendMode: "screen",
        }}
      />
      <div
        className="absolute inset-0 opacity-40"
        style={{ background: "linear-gradient(180deg, rgba(0,0,0,0) 40%, rgba(0,0,0,0.35) 100%)" }}
      />
      <svg viewBox="0 0 100 100" className="absolute inset-0 h-full w-full opacity-40 mix-blend-overlay" aria-hidden>
        <circle cx="50" cy="50" r="42" fill="none" stroke="white" strokeOpacity="0.25" strokeWidth="0.4" />
        <circle cx="50" cy="50" r="30" fill="none" stroke="white" strokeOpacity="0.18" strokeWidth="0.3" />
        <circle cx="50" cy="50" r="18" fill="none" stroke="white" strokeOpacity="0.12" strokeWidth="0.3" />
      </svg>
      <span
        aria-hidden
        className="absolute left-3 bottom-2 font-display font-semibold text-white/85 leading-none"
        style={{ fontSize: size * 0.28 }}
      >
        {initial}
      </span>
      {currentUrl && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          key={currentUrl}
          ref={image => {
            if (image?.complete && image.naturalWidth > 0) setLoadedUrl(currentUrl);
          }}
          src={currentUrl}
          alt=""
          width={size}
          height={size}
          loading="lazy"
          className={cn("absolute inset-0 h-full w-full object-cover", loadedUrl !== currentUrl && "opacity-0")}
          referrerPolicy="no-referrer"
          onLoad={() => setLoadedUrl(currentUrl)}
          onError={() => {
            setLoadedUrl(undefined);
            setIndex((value) => value + 1);
          }}
        />
      )}
    </div>
  );
}
