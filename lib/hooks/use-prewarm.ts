"use client";

import { useEffect } from "react";
import { useSession } from "@/components/session-provider";
import { isCellular } from "@/lib/stream-url";

const readyUntil = new Map<string, number>();
const inFlight = new Set<string>();
const WARM_TTL_MS = 5 * 60 * 1000;

type Prewarmable = { streamUrl?: string };

export function usePrewarm(songs: readonly Prewarmable[] | null | undefined, count = 3) {
  const { user } = useSession();
  const key = (songs ?? [])
    .map(song => song.streamUrl)
    .filter((url): url is string => !!url?.startsWith("/api/tracks/stream?"))
    .slice(0, count)
    .join("\n");
  const signedIn = !!user;
  const preference = user?.preferredQuality ?? "high";

  useEffect(() => {
    if (!signedIn || !key) return;
    const controller = new AbortController();
    const quality = preference === "auto" ? (isCellular() ? "low" : "high") : preference;
    const settle = setTimeout(async () => {
      for (const [url, expires] of readyUntil) {
        if (expires <= Date.now()) readyUntil.delete(url);
      }
      for (const base of key.split("\n")) {
        if (controller.signal.aborted) break;
        const url = new URL(base, window.location.origin);
        url.searchParams.set("quality", quality);
        url.searchParams.set("warm", "1");
        const target = url.toString();
        if (readyUntil.has(target) || inFlight.has(target)) continue;
        inFlight.add(target);
        try {
          const response = await fetch(target, {
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(25_000)]),
          });
          if (response.status === 204) readyUntil.set(target, Date.now() + WARM_TTL_MS);
        } catch {
          // Playback can still resolve this track when the user clicks.
        } finally {
          inFlight.delete(target);
        }
      }
    }, 350);
    return () => {
      clearTimeout(settle);
      controller.abort();
    };
  }, [key, preference, signedIn]);
}
