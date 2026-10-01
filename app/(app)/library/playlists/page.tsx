"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Download, ListMusic, Plus } from "lucide-react";
import { api, type ApiError } from "@/lib/api-client";
import { useSession } from "@/components/session-provider";
import { PlaylistCover } from "@/components/playlist-cover";
import { playlistTitle } from "@/lib/utils";
import { SignInGate } from "@/components/sign-in-gate";

type PlaylistSummary = {
  id: string;
  name: string;
  description: string;
  coverData: string | null;
  coverSeed: string;
  visibility: "public" | "unlisted" | "private";
  trackCount: number;
  durationMs: number;
  updatedAt: string;
  ownerHandle: string;
};

export default function PlaylistsLibraryPage() {
  const { user, loading: sessionLoading } = useSession();
  const [items, setItems] = useState<PlaylistSummary[] | null>(null);
  const [followed, setFollowed] = useState<PlaylistSummary[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!user) {
      setItems(null);
      setFollowed(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const res = await api<{
        playlists: PlaylistSummary[];
        owned: PlaylistSummary[];
        followed: PlaylistSummary[];
      }>("/api/playlists");
      setItems(res.owned ?? res.playlists);
      setFollowed(res.followed ?? []);
    } catch (err) {
      const e = err as ApiError;
      setError(e.detail ?? e.code);
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    if (sessionLoading) return;
    refresh();
  }, [sessionLoading, refresh]);

  if (!user && !sessionLoading) {
    return (
      <SignInGate
        icon={ListMusic}
        title="Sign in to see your playlists"
        body="Build your own sets or import one from Spotify — they live on your account."
      />
    );
  }

  return (
    <div className="space-y-6 pb-8">
      <header className="flex items-end justify-between gap-4 flex-wrap">
        <div>
          <div className="text-[10.5px] uppercase tracking-[0.16em] text-iris-300">Library</div>
          <h1 className="mt-1 font-display font-semibold text-pearl-50 text-[36px] leading-tight tracking-tight">
            Your playlists
          </h1>
          <p className="mt-1 text-[13px] text-pearl-400">
            Curate your own listening — build a set or import one from Spotify.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Link
            href="/library/playlists/import"
            className="btn btn-ghost text-[12.5px] inline-flex items-center gap-2"
          >
            <Download size={13} /> Import
          </Link>
          <Link
            href="/library/playlists/new"
            className="btn btn-primary text-[12.5px] inline-flex items-center gap-2"
          >
            <Plus size={13} /> New playlist
          </Link>
        </div>
      </header>

      {loading ? (
        <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5 gap-3 sm:gap-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="card rounded-2xl p-4 h-[210px] animate-pulse" />
          ))}
        </div>
      ) : error ? (
        <div className="card rounded-2xl p-8 text-center text-blush-400 text-sm">{error}</div>
      ) : !items || items.length === 0 ? (
        <div className="card rounded-2xl p-14 text-center">
          <ListMusic className="mx-auto mb-4 text-pearl-400" size={28} />
          <div className="text-[15px] text-pearl-50 font-medium">No playlists yet</div>
          <p className="text-[12.5px] text-pearl-400 mt-1 max-w-md mx-auto">
            Build one track by track, or import a Spotify playlist to get going.
          </p>
          <div className="mt-5 flex items-center justify-center gap-2">
            <Link
              href="/library/playlists/import"
              className="btn btn-ghost text-[12.5px] inline-flex items-center gap-2"
            >
              <Download size={13} /> Import
            </Link>
            <Link
              href="/library/playlists/new"
              className="btn btn-primary text-[12.5px] inline-flex items-center gap-2"
            >
              <Plus size={13} /> New playlist
            </Link>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5 gap-3 sm:gap-4">
          {items.map((p) => (
            <Link
              key={p.id}
              href={`/playlists/${p.id}`}
              className="group card rounded-2xl p-2.5 sm:p-3 flex flex-col gap-2.5 hover:bg-white/[0.04] transition-colors min-w-0"
            >
              <PlaylistCover
                seed={p.coverSeed}
                dataUrl={p.coverData}
                name={p.name}
                size={200}
                rounded="rounded-xl"
                className="!w-full !h-auto aspect-square"
              />
              <div className="min-w-0">
                <div className="text-[13.5px] sm:text-[14px] text-pearl-50 font-medium truncate">{playlistTitle(p.name)}</div>
                <div className="text-[11.5px] text-pearl-400 mt-0.5">
                  {p.trackCount} {p.trackCount === 1 ? "song" : "songs"}
                  <span className="mx-1.5 text-pearl-500">·</span>
                  <span className="capitalize">{p.visibility}</span>
                </div>
              </div>
            </Link>
          ))}
        </div>
      )}

      {followed && followed.length > 0 && (
        <section className="pt-6 border-t border-white/[0.06]">
          <div className="mb-4">
            <div className="text-[10.5px] uppercase tracking-[0.16em] text-iris-300">
              Following
            </div>
            <h2 className="mt-1 font-display font-semibold text-[22px] text-pearl-50 tracking-tight">
              Followed playlists
            </h2>
            <p className="mt-1 text-[12.5px] text-pearl-400">
              Public playlists curated by other listeners.
            </p>
          </div>
          <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5 gap-3 sm:gap-4">
            {followed.map((p) => (
              <Link
                key={p.id}
                href={`/playlists/${p.id}`}
                className="group card rounded-2xl p-2.5 sm:p-3 flex flex-col gap-2.5 hover:bg-white/[0.04] transition-colors min-w-0"
              >
                <PlaylistCover
                  seed={p.coverSeed}
                  dataUrl={p.coverData}
                  name={p.name}
                  size={200}
                  rounded="rounded-xl"
                  className="!w-full !h-auto aspect-square"
                />
                <div className="min-w-0">
                  <div className="text-[13.5px] sm:text-[14px] text-pearl-50 font-medium truncate">{playlistTitle(p.name)}</div>
                  <div className="text-[11.5px] text-pearl-400 mt-0.5">
                    {p.trackCount} {p.trackCount === 1 ? "song" : "songs"}
                    <span className="mx-1.5 text-pearl-500">·</span>
                    <span>by @{p.ownerHandle}</span>
                  </div>
                </div>
              </Link>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
