"use client";

import { use, useEffect, useState } from "react";
import Link from "next/link";
import { Disc3, Play, Shuffle } from "lucide-react";
import { SongCard } from "@/components/song-card";
import { CoverArt } from "@/components/cover-art";
import { usePlayer, useToasts } from "@/lib/store";
import { slugify, formatTime, formatDuration } from "@/lib/utils";
import { useDocumentTitle } from "@/lib/hooks/use-document-title";
import type { Song } from "@/lib/mock-data";
import { buildStreamUrl } from "@/lib/stream-url";

type AlbumProfile = {
  id: string;
  title: string;
  artist: string;
  coverUrl: string | null;
  year: string | null;
  genre: string | null;
  trackCount: number;
  tracks: {
    id: string;
    title: string;
    trackNumber: number;
    durationSec: number;
    previewUrl: string | null;
    artworkUrl: string | null;
    album: string;
    artist: string;
  }[];
};

export default function AlbumPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [data, setData] = useState<AlbumProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const loadTracks = usePlayer((s) => s.loadTracks);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    fetch(`/api/albums/${encodeURIComponent(id)}`, { cache: "no-store" })
      .then(async (r) => {
        if (!r.ok) throw new Error(String(r.status));
        return (await r.json()) as AlbumProfile;
      })
      .then((body) => {
        if (cancelled) return;
        setData(body);
        // Push into the player's track cache so mini-player / sheet can
        // read metadata for any of these ids without re-fetching.
        const songs = body.tracks.map((t) => toSong(t, body));
        loadTracks(songs);
      })
      .catch(() => !cancelled && setError("Couldn't load this album."))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [id, loadTracks]);

  // The route's metadata can only say "Album" — the name lives in the fetch.
  useDocumentTitle(data ? `${data.title} — ${data.artist}` : null);

  if (loading) return <AlbumSkeleton />;
  if (error || !data) {
    // Was a bare sentence in an empty card — no icon, and no way out of the
    // dead end. The artist page already had the right shape for this; the two
    // now match, so a failure looks the same wherever it happens.
    return (
      <div className="card rounded-2xl p-14 text-center space-y-4">
        <div className="mx-auto h-14 w-14 rounded-2xl grid place-items-center bg-surface-hover border border-line-subtle">
          <Disc3 size={20} className="text-fg-muted" />
        </div>
        <div>
          <div className="text-body-lg text-fg-strong">
            {error ?? "Album not found."}
          </div>
          <div className="mt-1 text-micro text-fg-muted">
            The catalogue may be briefly unreachable — try again in a moment, or
            head back to search.
          </div>
        </div>
        <div className="flex items-center justify-center gap-2">
          <button
            onClick={() => window.location.reload()}
            className="btn btn-ghost text-micro"
          >
            Try again
          </button>
          <Link href="/search" className="btn btn-primary text-micro">
            Back to search
          </Link>
        </div>
      </div>
    );
  }

  const total = data.tracks.reduce((n, t) => n + t.durationSec, 0);
  const artistSlug = slugify(data.artist);
  const songs = data.tracks.map((t) => toSong(t, data));

  return (
    <div className="space-y-8 pb-8">
      <AlbumHero
        data={data}
        totalDurationSec={total}
        artistSlug={artistSlug}
        songs={songs}
      />

      <section>
        <div className="grid gap-2.5">
          {songs.map((s, i) => (
            <div key={s.id} className="min-w-0 w-full">
              <SongCard song={s} index={i} list={songs} withinAlbum />
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

function AlbumHero({
  data,
  totalDurationSec,
  artistSlug,
  songs,
}: {
  data: AlbumProfile;
  totalDurationSec: number;
  artistSlug: string;
  songs: Song[];
}) {
  const playAllTracks = usePlayer((s) => s.playAll);
  const push = useToasts((s) => s.push);

  const playAll = () => {
    if (songs.length === 0) return;
    // Queues the whole album behind the first track — playTrack() alone left
    // the queue empty, so playback stopped after one song.
    playAllTracks(songs);
    push({ title: `Playing ${data.title}`, detail: data.artist, kind: "song" });
  };

  const shuffle = () => {
    if (songs.length === 0) return;
    playAllTracks(songs, { shuffle: true });
    push({ title: `Shuffling ${data.title}`, detail: data.artist, kind: "song" });
  };

  return (
    <header className="relative overflow-hidden rounded-3xl">
      {data.coverUrl && (
        <div className="absolute inset-0">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={data.coverUrl}
            alt=""
            aria-hidden
            className="h-full w-full object-cover scale-110 blur-2xl opacity-50"
            referrerPolicy="no-referrer"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-ink-950 via-ink-950/85 to-ink-950/40" />
        </div>
      )}
      {!data.coverUrl && <div className="absolute inset-0 mesh-glow" />}
      <div className="absolute inset-0 grain opacity-40 pointer-events-none" />

      <div className="relative flex flex-col sm:flex-row items-center sm:items-end gap-6 px-5 sm:px-8 py-8 sm:py-10">
        <div className="relative shrink-0">
          <div className="w-[160px] h-[160px] sm:w-[200px] sm:h-[200px] rounded-2xl overflow-hidden ring-1 ring-white/[0.08] shadow-accent bg-ink-800">
            {data.coverUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={data.coverUrl} alt={data.title} className="h-full w-full object-cover" referrerPolicy="no-referrer" />
            ) : (
              <CoverArt seed={data.title + data.artist} title={data.title} size={200} className="!w-full !h-full" />
            )}
          </div>
        </div>

        <div className="flex-1 min-w-0 text-center sm:text-left">
          <div className="text-[10.5px] uppercase tracking-[0.16em] text-iris-300">
            Album
          </div>
          <h1 className="mt-1 font-display font-semibold text-pearl-50 tracking-tight text-[28px] sm:text-[42px] leading-none break-words">
            {data.title}
          </h1>
          <div className="mt-3 text-[13.5px] text-pearl-300">
            by{" "}
            <Link
              href={`/artists/${encodeURIComponent(artistSlug)}`}
              className="text-pearl-50 hover:underline underline-offset-2"
            >
              {data.artist}
            </Link>
          </div>
          <div className="mt-1 flex flex-wrap items-center justify-center sm:justify-start gap-x-3 gap-y-1 text-[12px] text-pearl-400">
            {data.year && <span>{data.year}</span>}
            {data.year && <span className="text-pearl-500">·</span>}
            <span>
              <span className="text-pearl-100 font-medium">{data.trackCount}</span>{" "}
              {data.trackCount === 1 ? "song" : "songs"}
            </span>
            {totalDurationSec > 0 && (
              <>
                <span className="text-pearl-500">·</span>
                <span>{formatDuration(totalDurationSec)}</span>
              </>
            )}
            {data.genre && (
              <>
                <span className="text-pearl-500">·</span>
                <span className="chip">{data.genre}</span>
              </>
            )}
          </div>

          <div className="mt-5 flex flex-wrap items-center justify-center sm:justify-start gap-2">
            <button
              onClick={playAll}
              disabled={songs.length === 0}
              className="btn btn-primary text-[12.5px] disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Play size={13} fill="currentColor" />
              Play album
            </button>
            <button
              onClick={shuffle}
              disabled={songs.length === 0}
              className="btn btn-ghost text-[12.5px] disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Shuffle size={13} />
              Shuffle
            </button>
          </div>
        </div>
      </div>
    </header>
  );
}

function toSong(
  t: AlbumProfile["tracks"][number],
  a: Pick<AlbumProfile, "artist" | "title" | "genre">,
): Song {
  const artist = t.artist || a.artist;
  return {
    id: t.id,
    title: t.title,
    artist,
    album: t.album || a.title,
    artworkUrl: t.artworkUrl ?? undefined,
    previewUrl: t.previewUrl ?? undefined,
    // Same convention SongCard's Song uses — the audio engine hits
    // /api/tracks/stream first and falls back to previewUrl.
    streamUrl: buildStreamUrl({ id: t.id, title: t.title, artist, durationSec: t.durationSec }),
    durationSec: t.durationSec,
    genre: a.genre ?? "",
  };
}

function AlbumSkeleton() {
  return (
    <div className="space-y-8 pb-8">
      <div className="card rounded-3xl h-[260px] animate-pulse" />
      <div className="grid gap-2.5">
        {Array.from({ length: 8 }).map((_, i) => (
          <div key={i} className="card rounded-2xl h-[80px] animate-pulse" />
        ))}
      </div>
    </div>
  );
}
