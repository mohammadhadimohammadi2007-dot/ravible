"use client";

import { useEffect, useMemo, useState } from "react";
import { Heart, Play, Shuffle } from "lucide-react";
import { SongCard } from "@/components/song-card";
import { SuggestedSongs } from "@/components/suggested-songs";
import { CoverArt } from "@/components/cover-art";
import { usePlayer, useToasts } from "@/lib/store";
import { useSession } from "@/components/session-provider";
import type { Song } from "@/lib/mock-data";
import { SignInGate } from "@/components/sign-in-gate";

export default function LikedSongsPage() {
  const { user, loading: sessionLoading } = useSession();
  const liked = usePlayer((s) => s.liked);
  const tracks = usePlayer((s) => s.tracks);
  const playAll = usePlayer((s) => s.playAll);
  const loadTracks = usePlayer((s) => s.loadTracks);
  const push = useToasts((s) => s.push);

  // Cached copy of the server response — we use it to render on first paint
  // (before the store hydrates) and to keep insertion order stable.
  const [serverSongs, setServerSongs] = useState<Song[] | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (sessionLoading) return;
    if (!user) {
      setServerSongs(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const r = await fetch("/api/likes", { cache: "no-store" });
        if (!r.ok) throw new Error(String(r.status));
        const data = (await r.json()) as { songs: Song[] };
        if (cancelled) return;
        setServerSongs(data.songs);
        loadTracks(data.songs);
      } catch {
        if (!cancelled) setServerSongs([]);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user, sessionLoading, loadTracks]);

  // Merge server order with in-session likes: server-provided list is the
  // source of truth for order (newest first), but drop anything the user has
  // since unliked and append anything just liked in this session.
  const likedSongs: Song[] = useMemo(() => {
    const seen = new Set<string>();
    const out: Song[] = [];
    if (serverSongs) {
      for (const s of serverSongs) {
        if (liked[s.id]) {
          out.push(s);
          seen.add(s.id);
        }
      }
    }
    for (const id of Object.keys(liked)) {
      if (liked[id] && !seen.has(id) && tracks[id]) out.push(tracks[id]);
    }
    return out;
  }, [serverSongs, liked, tracks]);

  const total = likedSongs.length;

  return (
    <div className="space-y-8 pb-8">
      <header className="relative overflow-hidden rounded-3xl card p-4 sm:p-6 md:p-8">
        <div className="absolute inset-0 mesh-glow opacity-70 pointer-events-none" />
        <div className="relative flex flex-col sm:flex-row items-center sm:items-start gap-4 sm:gap-6">
          {/* Cover shrinks on mobile so header fits comfortably. */}
          <div className="relative shrink-0">
            <div className="w-[120px] h-[120px] sm:w-[160px] sm:h-[160px]">
              <CoverArt
                seed="liked-songs-shelf"
                title="Liked"
                size={160}
                rounded="rounded-2xl"
                className="shadow-accent !w-full !h-full"
              />
            </div>
            <div className="absolute inset-0 grid place-items-center pointer-events-none">
              <Heart size={32} className="text-blush-400 sm:hidden" fill="currentColor" />
              <Heart size={40} className="text-blush-400 hidden sm:block" fill="currentColor" />
            </div>
          </div>
          <div className="flex-1 min-w-0 w-full text-center sm:text-left">
            <div className="text-[10.5px] uppercase tracking-[0.16em] text-iris-300">
              Your library
            </div>
            <h1 className="mt-1.5 font-display font-semibold text-pearl-50 tracking-tight text-[28px] sm:text-[36px] md:text-[42px] leading-tight break-words">
              Liked Songs
            </h1>
            <p className="mt-2 text-[13.5px] text-pearl-400 max-w-md">
              {user
                ? "Synced to your account — the same list on every device you sign in from."
                : "Sign in to sync your liked songs across devices."}
            </p>
            {/* Counts and play buttons only once there is a library — a guest
                saw "0 songs · 0 min" and two dead buttons above the sign-in
                card. */}
            {user && total > 0 && (
            <>
            <div className="mt-4 flex flex-wrap items-center justify-center sm:justify-start gap-2 text-[12px] text-pearl-400">
              <span className="chip chip-iris">
                <Heart size={11} />
                {total} {total === 1 ? "song" : "songs"}
              </span>
              <span className="chip">
                {formatTotalDuration(likedSongs.reduce((n, s) => n + s.durationSec, 0))}
              </span>
            </div>
            <div className="mt-5 flex flex-wrap justify-center sm:justify-start gap-2">
              <button
                disabled={total === 0}
                onClick={() => {
                  // Queue the whole list, not just the first track — play(id)
                  // left queueIds empty and playback stopped after one song.
                  if (likedSongs.length) {
                    playAll(likedSongs);
                    push({ title: "Playing your liked songs", kind: "song" });
                  }
                }}
                className="btn btn-primary text-[12.5px] disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <Play size={13} fill="currentColor" />
                Play all
              </button>
              <button
                disabled={total === 0}
                onClick={() => {
                  if (likedSongs.length) {
                    playAll(likedSongs, { shuffle: true });
                    push({ title: "Shuffling your library", kind: "song" });
                  }
                }}
                className="btn btn-ghost text-[12.5px] disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <Shuffle size={13} />
                Shuffle
              </button>
            </div>
            </>
            )}
          </div>
        </div>
      </header>

      {loading ? (
        <div className="card rounded-2xl p-14 text-center text-pearl-400 text-sm">
          Loading your library…
        </div>
      ) : !user ? (
        <SignInGate
          icon={Heart}
          title="Sign in to see your liked songs"
          body="Liked songs live on your account, so they're here on every device."
        />
      ) : likedSongs.length === 0 ? (
        <div className="card rounded-2xl p-14 text-center">
          <div className="mx-auto h-14 w-14 rounded-2xl grid place-items-center bg-white/[0.04] border border-white/[0.06]">
            <Heart size={20} className="text-pearl-300" />
          </div>
          <div className="mt-4 text-[16px] text-pearl-50 font-medium">Nothing liked yet.</div>
          <div className="mt-1.5 text-[13px] text-pearl-400 max-w-sm mx-auto">
            Tap the heart on any song. It shows up here.
          </div>
        </div>
      ) : (
        <section>
          <div className="grid gap-2.5">
            {likedSongs.map((s, i) => (
              // `min-w-0 w-full` on the wrapper is load-bearing: it's a grid
              // item and inherits `min-width: auto`, which without this
              // override forces the whole track to the card's min-content
              // and pushes the row off-screen on mobile.
              // Unlike-to-remove is handled by the heart button already on
              // SongCard — a second dedicated "trash" affordance was just
              // redundant clutter.
              <div key={s.id} className="min-w-0 w-full">
                <SongCard song={s} index={i} list={likedSongs} />
              </div>
            ))}
          </div>

          {/* Suggestions below the list, seeded from the artists you like.
              No plus button here — the heart on each card is already the
              "keep this" action for the liked shelf. */}
          <div className="mt-8">
            <div className="mb-3">
              <div className="text-[10.5px] uppercase tracking-[0.16em] text-iris-300">
                Suggested
              </div>
              <h2 className="mt-1 font-display font-semibold text-[22px] text-pearl-50 tracking-tight">
                More you might like
              </h2>
              <p className="mt-1 text-[12.5px] text-pearl-400">
                Based on the artists in your library.
              </p>
            </div>
            <SuggestedSongs ctx={{ kind: "liked" }} limit={6} />
          </div>
        </section>
      )}
    </div>
  );
}

function formatTotalDuration(sec: number) {
  const totalMin = Math.round(sec / 60);
  if (totalMin < 60) return `${totalMin} min`;
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return `${h} hr ${m} min`;
}
