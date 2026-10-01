"use client";

import { useEffect, useState } from "react";
import type { Song } from "@/lib/mock-data";
import { usePlayer } from "@/lib/store";
import { SongCard } from "@/components/song-card";
import { Skeleton } from "@/components/skeleton";

/**
 * Popular-right-now feed. Fetched client-side from /api/songs against a
 * curated query so the landing page has real, playable tracks.
 */
export function TrendingSongs({ query = "indie chill", limit = 6 }: { query?: string; limit?: number }) {
  const [songs, setSongs] = useState<Song[] | null>(null);
  const loadTracks = usePlayer((s) => s.loadTracks);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/songs?q=${encodeURIComponent(query)}`)
      .then((r) => r.json())
      .then((body: { songs: Song[] }) => {
        if (cancelled) return;
        const list = body.songs.slice(0, limit);
        setSongs(list);
        loadTracks(list);
      })
      .catch(() => {
        if (!cancelled) setSongs([]);
      });
    return () => {
      cancelled = true;
    };
  }, [query, limit, loadTracks]);

  if (!songs) {
    return (
      <div className="grid gap-2.5">
        {Array.from({ length: limit }).map((_, i) => (
          <Skeleton key={i} className="h-[92px] rounded-2xl" />
        ))}
      </div>
    );
  }

  if (songs.length === 0) {
    return (
      <div className="card rounded-2xl p-6 text-[13px] text-pearl-400">
        Couldn&apos;t reach the music catalogue. Try again in a minute.
      </div>
    );
  }

  return (
    <div className="grid gap-2.5">
      {songs.map((s, i) => (
        <SongCard key={s.id} song={s} index={i} list={songs} />
      ))}
    </div>
  );
}
