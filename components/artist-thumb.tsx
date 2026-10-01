"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { CoverArt } from "@/components/cover-art";
import { proxyImageUrl } from "@/lib/utils";

/**
 * Round artist thumb for shelves / rails.
 *
 * Two-stage image fill:
 *   • If a cached URL exists (server-side JOIN against the `artists`
 *     table gave us `initialImage`), show it immediately.
 *   • Otherwise fall back to the gradient CoverArt and, in the
 *     background, hit `/api/artists/[slug]` — that endpoint warms the
 *     iTunes / Wikipedia cache and writes a row into the `artists`
 *     table. Next visit picks up the real photo without a full render.
 *
 * The background hydrate is deduped per slug so a page rendering the
 * same artist in two shelves (e.g. followed + recommended) only fires
 * one request.
 */

const HYDRATING = new Set<string>();
const HYDRATED_IMAGES = new Map<string, string | null>();

export function ArtistThumb({
  slug,
  name,
  initialImage,
  sizeClass = "w-[130px] sm:w-[150px]",
}: {
  slug: string;
  name: string;
  initialImage: string | null;
  sizeClass?: string;
}) {
  const [image, setImage] = useState<string | null>(
    initialImage ?? HYDRATED_IMAGES.get(slug) ?? null,
  );

  useEffect(() => {
    if (image) return; // already have something to show
    if (HYDRATING.has(slug)) return; // sibling render is fetching
    HYDRATING.add(slug);
    let cancelled = false;
    fetch(`/api/artists/${encodeURIComponent(slug)}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((body) => {
        if (cancelled) return;
        const url = (body && typeof body === "object" && "image" in body
          ? (body.image as string | null)
          : null) ?? null;
        HYDRATED_IMAGES.set(slug, url);
        if (url) setImage(url);
      })
      .catch(() => {})
      .finally(() => {
        HYDRATING.delete(slug);
      });
    return () => {
      cancelled = true;
    };
  }, [slug, image]);

  const src = proxyImageUrl(image);

  return (
    <Link
      href={`/artists/${encodeURIComponent(slug)}`}
      className={`${sizeClass} shrink-0 snap-start text-center group`}
    >
      <div className="aspect-square w-full rounded-full overflow-hidden ring-1 ring-line-subtle group-hover:ring-accent-border transition duration-base bg-surface-2">
        {src ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={src}
            alt={name}
            loading="lazy"
            className="h-full w-full object-cover"
            referrerPolicy="no-referrer"
            onError={() => setImage(null)}
          />
        ) : (
          <CoverArt
            seed={name}
            title={name}
            size={150}
            rounded="rounded-full"
            className="!w-full !h-full"
          />
        )}
      </div>
      <div className="mt-2 text-body text-fg-strong truncate group-hover:text-accent-hover transition-colors duration-fast">
        {name}
      </div>
      <div className="text-caption text-fg-muted">Artist</div>
    </Link>
  );
}
