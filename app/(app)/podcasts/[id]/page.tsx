"use client";

import { useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { Play, Rss } from "lucide-react";
import { CoverArt } from "@/components/cover-art";
import { usePlayer } from "@/lib/store";
import type { Song } from "@/lib/mock-data";

type PodcastMeta = {
  id: string;
  title: string;
  author: string;
  description: string;
  artworkUrl: string | null;
  feedUrl: string | null;
  genre: string | null;
};

type Episode = {
  id: string;
  title: string;
  description: string;
  pubDate: string | null;
  durationSec: number | null;
  audioUrl: string;
  artworkUrl: string | null;
};

function fmtDuration(sec: number | null): string {
  if (!sec || !Number.isFinite(sec)) return "";
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  if (m >= 60) {
    const h = Math.floor(m / 60);
    return `${h}h ${m % 60}m`;
  }
  return `${m}:${String(s).padStart(2, "0")}`;
}

function fmtDate(iso: string | null): string {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
  } catch {
    return "";
  }
}

function episodeToSong(podcast: PodcastMeta, ep: Episode): Song {
  return {
    id: `podcast-ep:${podcast.id}:${ep.id}`,
    title: ep.title,
    artist: podcast.title,
    album: podcast.author || "Podcast",
    durationSec: ep.durationSec ?? 0,
    genre: "Podcast",
    artworkUrl: ep.artworkUrl ?? podcast.artworkUrl ?? undefined,
    previewUrl: undefined,
    // Route through our proxy — episode audio hosts are frequently
    // unreachable from Iranian IPs directly.
    streamUrl: ep.audioUrl.startsWith("https://") ? ep.audioUrl : undefined,
  };
}

export default function PodcastPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const id = params.id;
  const [data, setData] = useState<{ podcast: PodcastMeta; episodes: Episode[] } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const loadTracks = usePlayer((s) => s.loadTracks);
  const playTrack = usePlayer((s) => s.playTrack);

  useEffect(() => {
    if (!id) return;
    setLoading(true);
    setError(null);
    fetch(`/api/podcasts/${encodeURIComponent(id)}`)
      .then((r) => {
        if (r.status === 404) throw new Error("not_found");
        if (!r.ok) throw new Error(`http_${r.status}`);
        return r.json();
      })
      .then((body: { podcast: PodcastMeta; episodes: Episode[] }) => {
        setData(body);
        // Register each episode as a Song in the store so the mini-
        // player, queue and now-playing panel can render them.
        loadTracks(body.episodes.map((ep) => episodeToSong(body.podcast, ep)));
      })
      .catch((e) => setError((e as Error).message))
      .finally(() => setLoading(false));
  }, [id, loadTracks]);

  if (loading) return <div className="p-8 text-pearl-400">Loading…</div>;
  if (error === "not_found" || !data) {
    return (
      <div className="p-8 text-center">
        <div className="text-pearl-100 text-[15px]">Podcast not found.</div>
        <button onClick={() => router.push("/search")} className="mt-4 chip">Back to search</button>
      </div>
    );
  }

  const { podcast, episodes } = data;
  const play = (ep: Episode) => playTrack(episodeToSong(podcast, ep));
  const playFirst = () => {
    if (episodes[0]) play(episodes[0]);
  };

  return (
    <div className="space-y-6 pb-8">
      <div className="flex flex-col sm:flex-row gap-6 items-start">
        <div className="w-40 sm:w-56 shrink-0 rounded-2xl overflow-hidden bg-ink-800 shadow-accent">
          <CoverArt
            seed={podcast.title + podcast.author}
            title={podcast.title}
            size={224}
            artworkUrl={podcast.artworkUrl ?? undefined}
            className="!w-full !h-auto aspect-square"
          />
        </div>
        <div className="flex-1 min-w-0">
          <div className="text-[11px] uppercase tracking-[0.16em] text-iris-300">Podcast</div>
          <h1 className="mt-1.5 font-display font-semibold text-pearl-50 text-[30px] sm:text-[38px] leading-tight tracking-tight break-words">
            {podcast.title}
          </h1>
          <div className="mt-1 text-[13px] text-pearl-300">{podcast.author}</div>
          {podcast.genre && (
            <div className="mt-2 text-[11.5px] text-pearl-400">{podcast.genre} · {episodes.length} episodes</div>
          )}
          {podcast.description && (
            <p className="mt-3 text-[12.5px] text-pearl-300 leading-relaxed line-clamp-6">
              {podcast.description}
            </p>
          )}
          <div className="mt-5 flex items-center gap-2">
            <button
              onClick={playFirst}
              disabled={episodes.length === 0}
              className="h-11 px-5 rounded-full bg-pearl-50 text-ink-950 font-medium text-[13.5px] flex items-center gap-2 hover:scale-[1.03] transition-transform disabled:opacity-40"
            >
              <Play size={16} fill="currentColor" className="translate-x-[1px]" />
              Play latest
            </button>
            {podcast.feedUrl && (
              <a
                href={podcast.feedUrl}
                target="_blank"
                rel="noreferrer"
                className="h-11 px-5 rounded-full bg-white/[0.06] text-pearl-100 font-medium text-[13.5px] flex items-center gap-2 hover:bg-white/[0.10] transition-colors"
                title="Subscribe in your podcast app"
              >
                <Rss size={14} />
                RSS
              </a>
            )}
          </div>
        </div>
      </div>

      {episodes.length === 0 ? (
        <div className="card rounded-2xl p-10 text-center text-pearl-400 text-sm">
          No episodes in the feed.
        </div>
      ) : (
        <div className="grid gap-2">
          {episodes.map((ep) => (
            <button
              key={ep.id}
              onClick={() => play(ep)}
              className="w-full text-left card rounded-2xl p-3 sm:p-4 flex items-center gap-4 hover:bg-white/[0.03] transition-colors group"
            >
              <div className="shrink-0 h-12 w-12 rounded-full bg-white/[0.06] grid place-items-center group-hover:bg-pearl-50 group-hover:text-ink-950 transition-colors">
                <Play size={16} fill="currentColor" className="translate-x-[1px]" />
              </div>
              <div className="flex-1 min-w-0">
                <div className="text-[13.5px] text-pearl-50 truncate">{ep.title}</div>
                <div className="mt-0.5 flex items-center gap-2 text-[11px] text-pearl-400">
                  {ep.pubDate && <span>{fmtDate(ep.pubDate)}</span>}
                  {ep.pubDate && ep.durationSec != null && <span>·</span>}
                  {ep.durationSec != null && <span>{fmtDuration(ep.durationSec)}</span>}
                </div>
                {ep.description && (
                  <div className="mt-1 text-[12px] text-pearl-300 line-clamp-2 leading-snug">
                    {ep.description}
                  </div>
                )}
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
