"use client";

import { useEffect } from "react";

/**
 * Best-effort server-side pre-resolve for a list the listener is browsing.
 *
 * When a results/playlist page renders, warm the top few tracks by firing a
 * `Range: bytes=0-0` request at `/api/tracks/stream`. That makes the server
 * resolve the track NOW (Innertube search + IOS getBasicInfo) and, via the
 * match cache, remember its videoId — so when the listener actually clicks,
 * the resolve skips the search and first-byte lands in ~0.6-1s instead of the
 * ~1.5s+ (and long tail) of a fully cold play.
 *
 * Deliberately conservative — each warm is a real resolve and the VPS caps
 * concurrent resolves, so we:
 *   • warm only the first `count` tracks (default 3),
 *   • dedupe globally for the session (a track is warmed at most once),
 *   • stagger the requests so a page render can't fire a burst,
 *   • do nothing on the server or for tracks without a streamUrl.
 */
const warmed = new Set<string>();

type Prewarmable = { id?: string; streamUrl?: string };

export function usePrewarm(songs: Prewarmable[] | null | undefined, count = 3) {
  // A stable primitive key so the effect only re-runs when the actual top
  // tracks change, not on every parent re-render.
  const key = (songs ?? [])
    .slice(0, count)
    .map((s) => s.streamUrl ?? "")
    .join("\n");

  useEffect(() => {
    if (typeof window === "undefined") return;
    const targets = (songs ?? [])
      .slice(0, count)
      .map((s) => s.streamUrl)
      .filter((u): u is string => !!u && !warmed.has(u));
    if (targets.length === 0) return;

    const controllers: AbortController[] = [];
    const timers: ReturnType<typeof setTimeout>[] = [];
    targets.forEach((base, i) => {
      warmed.add(base);
      const ac = new AbortController();
      controllers.push(ac);
      // First warm after a short beat (let the page settle), then space the
      // rest out so we never hand the resolver a burst.
      timers.push(
        setTimeout(() => {
          fetch(base, {
            headers: { Range: "bytes=0-0" },
            credentials: "include",
            signal: ac.signal,
          })
            .then((r) => r.body?.cancel().catch(() => 0))
            .catch(() => {});
          timers.push(setTimeout(() => ac.abort(), 15_000));
        }, 500 + i * 700),
      );
    });

    return () => {
      timers.forEach(clearTimeout);
      controllers.forEach((c) => c.abort());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, count]);
}
