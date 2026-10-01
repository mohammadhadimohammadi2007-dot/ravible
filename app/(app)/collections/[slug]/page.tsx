"use client";

import { useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { Play, Shuffle } from "lucide-react";
import { SongCard } from "@/components/song-card";
import { usePlayer } from "@/lib/store";
import type { Song } from "@/lib/mock-data";
import { cn } from "@/lib/utils";

type Collection = {
  slug: string;
  title: string;
  subtitle: string;
  gradient: string;
  icon: string;
};

/**
 * A featured collection's page — the site's own "default playlist" (Radio
 * Abi, Türkçe Pop, …). The tracklist is resolved live by
 * `/api/collections/[slug]`, then loaded into the player so any card plays
 * through the standard pipeline. Structurally a twin of the Vibe page.
 */
export default function CollectionPage() {
  const params = useParams<{ slug: string }>();
  const router = useRouter();
  const slug = params.slug;
  const [data, setData] = useState<{ collection: Collection; tracks: Song[] } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const loadTracks = usePlayer((s) => s.loadTracks);
  const playTrack = usePlayer((s) => s.playTrack);

  useEffect(() => {
    if (!slug) return;
    setLoading(true);
    setError(null);
    fetch(`/api/collections/${encodeURIComponent(slug)}`)
      .then((r) => {
        if (r.status === 404) throw new Error("not_found");
        if (!r.ok) throw new Error(`http_${r.status}`);
        return r.json();
      })
      .then((body: { collection: Collection; tracks: Song[] }) => {
        setData(body);
        loadTracks(body.tracks);
      })
      .catch((e) => setError((e as Error).message))
      .finally(() => setLoading(false));
  }, [slug, loadTracks]);

  if (loading) return <div className="p-8 text-pearl-400">Loading…</div>;
  if (error === "not_found" || !data) {
    return (
      <div className="p-8 text-center">
        <div className="text-pearl-100 text-[15px]">Collection not found.</div>
        <button onClick={() => router.push("/search")} className="mt-4 chip">
          Back to search
        </button>
      </div>
    );
  }

  const { collection, tracks } = data;

  const playAll = () => {
    if (tracks.length === 0) return;
    playTrack(tracks[0]);
  };
  const shuffleAll = () => {
    if (tracks.length === 0) return;
    const idx = Math.floor(Math.random() * tracks.length);
    playTrack(tracks[idx]);
  };

  return (
    <div className="space-y-6 pb-8">
      <div
        className={cn(
          "rounded-3xl p-8 sm:p-10 relative overflow-hidden bg-gradient-to-br",
          collection.gradient,
        )}
      >
        <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-black/30 to-black/10 pointer-events-none" />
        <div className="relative z-10">
          <div className="text-[11px] uppercase tracking-[0.16em] text-white/70">
            Playlist
          </div>
          <h1 className="mt-1.5 font-display font-semibold text-white text-[36px] sm:text-[46px] leading-tight tracking-tight">
            {collection.icon && <span className="mr-2">{collection.icon}</span>}
            {collection.title}
          </h1>
          {collection.subtitle && (
            <p className="mt-2 text-white/85 text-[13px]">{collection.subtitle}</p>
          )}
          <div className="mt-5 flex items-center gap-2">
            <button
              onClick={playAll}
              className="h-11 px-5 rounded-full bg-pearl-50 text-ink-950 font-medium text-[13.5px] flex items-center gap-2 hover:scale-[1.03] transition-transform"
            >
              <Play size={16} fill="currentColor" className="translate-x-[1px]" />
              Play
            </button>
            <button
              onClick={shuffleAll}
              className="h-11 px-5 rounded-full bg-white/[0.12] text-white font-medium text-[13.5px] flex items-center gap-2 hover:bg-white/[0.18] transition-colors"
            >
              <Shuffle size={15} />
              Shuffle
            </button>
          </div>
        </div>
        <div className="absolute inset-0 pointer-events-none grain opacity-20" />
      </div>

      {tracks.length === 0 ? (
        <div className="card rounded-2xl p-10 text-center text-pearl-400 text-sm">
          No songs in this collection yet.
        </div>
      ) : (
        <div className="grid gap-2.5">
          {tracks.map((s, i) => (
            <SongCard key={s.id} song={s} index={i} list={tracks} />
          ))}
        </div>
      )}
    </div>
  );
}
