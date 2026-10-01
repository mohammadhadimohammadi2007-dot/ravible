"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ChevronRight, Heart, Library as LibraryIcon, ListMusic, Play, Plus, User } from "lucide-react";
import { api } from "@/lib/api-client";
import { usePlayer, useToasts } from "@/lib/store";
import { useSession } from "@/components/session-provider";
import { SignInGate } from "@/components/sign-in-gate";
import { SongCard } from "@/components/song-card";
import { ArtistThumb } from "@/components/artist-thumb";
import { PlaylistCover } from "@/components/playlist-cover";
import { Rail } from "@/components/home/rail";
import { playlistTitle } from "@/lib/utils";
import type { Song } from "@/lib/mock-data";

type PlaylistSummary = {
  id: string;
  name: string;
  coverData: string | null;
  coverSeed: string;
  trackCount: number;
  ownerHandle: string;
};

type FollowedArtist = { slug: string; name: string };

/** How many liked songs the overview lists before "See all". */
const LIKED_PREVIEW = 5;

/**
 * Library overview — one page with everything the listener has saved:
 * liked songs, their playlists (own and followed) and the artists they
 * follow. Each section previews a few items and links to its full page.
 * The bottom tab bar's "Library" lands here; before this page existed it
 * dropped people straight into Liked Songs with no way to see the rest.
 */
export default function LibraryPage() {
  const { user, loading: sessionLoading } = useSession();
  const loadTracks = usePlayer((s) => s.loadTracks);
  const playAll = usePlayer((s) => s.playAll);
  const push = useToasts((s) => s.push);

  const [liked, setLiked] = useState<Song[] | null>(null);
  const [owned, setOwned] = useState<PlaylistSummary[] | null>(null);
  const [followedLists, setFollowedLists] = useState<PlaylistSummary[]>([]);
  const [artists, setArtists] = useState<FollowedArtist[] | null>(null);

  useEffect(() => {
    if (sessionLoading || !user) return;
    let cancelled = false;
    // Three independent reads; each section renders as soon as its own
    // answer lands, and one failing leaves the others standing.
    fetch("/api/likes", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : { songs: [] }))
      .then((d: { songs: Song[] }) => {
        if (cancelled) return;
        setLiked(d.songs ?? []);
        loadTracks(d.songs ?? []);
      })
      .catch(() => !cancelled && setLiked([]));
    api<{ playlists: PlaylistSummary[]; owned?: PlaylistSummary[]; followed?: PlaylistSummary[] }>(
      "/api/playlists",
    )
      .then((d) => {
        if (cancelled) return;
        setOwned(d.owned ?? d.playlists ?? []);
        setFollowedLists(d.followed ?? []);
      })
      .catch(() => !cancelled && setOwned([]));
    api<{ artists: FollowedArtist[] }>("/api/artists/followed")
      .then((d) => !cancelled && setArtists(d.artists ?? []))
      .catch(() => !cancelled && setArtists([]));
    return () => {
      cancelled = true;
    };
  }, [user, sessionLoading, loadTracks]);

  if (!sessionLoading && !user) {
    return (
      <SignInGate
        icon={LibraryIcon}
        title="Sign in to see your library"
        body="Liked songs, playlists and the artists you follow live on your account."
      />
    );
  }

  const playlists = [...(owned ?? []), ...followedLists];

  return (
    <div className="space-y-9 pb-8">
      <header>
        <div className="text-[10.5px] uppercase tracking-[0.16em] text-iris-300">Library</div>
        <h1 className="mt-1 font-display font-semibold text-pearl-50 text-[32px] sm:text-[38px] leading-tight tracking-tight">
          Your music
        </h1>
      </header>

      {/* ── Liked songs ─────────────────────────────────────────────── */}
      <section>
        <SectionHead
          icon={<Heart size={17} />}
          title="Liked Songs"
          count={liked?.length}
          href="/library/liked"
          action={
            liked && liked.length > 0 ? (
              <button
                type="button"
                onClick={() => {
                  playAll(liked);
                  push({ title: "Playing your liked songs", kind: "song" });
                }}
                className="btn btn-primary text-[12px] h-8 px-3"
              >
                <Play size={12} fill="currentColor" />
                Play
              </button>
            ) : null
          }
        />
        {liked === null ? (
          <RowsSkeleton />
        ) : liked.length === 0 ? (
          <Empty text="Tap the heart on any song and it shows up here." href="/search" cta="Find songs" />
        ) : (
          <div className="card rounded-2xl p-1.5 sm:p-2 grid gap-0.5">
            {liked.slice(0, LIKED_PREVIEW).map((song, i) => (
              <SongCard key={song.id} song={song} index={i} list={liked} compact />
            ))}
            {liked.length > LIKED_PREVIEW && (
              <Link
                href="/library/liked"
                className="px-3 py-2.5 text-[12.5px] text-iris-300 hover:text-iris-200"
              >
                See all {liked.length} liked songs
              </Link>
            )}
          </div>
        )}
      </section>

      {/* ── Playlists ───────────────────────────────────────────────── */}
      <section>
        <SectionHead
          icon={<ListMusic size={17} />}
          title="Playlists"
          count={owned ? playlists.length : undefined}
          href="/library/playlists"
        />
        {owned === null ? (
          <TilesSkeleton />
        ) : (
          <Rail>
            <Link
              href="/library/playlists/new"
              className="w-[140px] sm:w-[160px] shrink-0 snap-start group"
            >
              <div className="aspect-square rounded-xl border border-dashed border-white/[0.12] bg-white/[0.02] grid place-items-center text-pearl-400 group-hover:border-iris-400/40 group-hover:text-iris-300 transition-colors">
                <div className="flex flex-col items-center gap-1.5">
                  <Plus size={20} />
                  <span className="text-[11px]">New playlist</span>
                </div>
              </div>
            </Link>
            {playlists.map((p) => (
              <Link
                key={p.id}
                href={`/playlists/${p.id}`}
                className="w-[140px] sm:w-[160px] shrink-0 snap-start group"
              >
                <PlaylistCover
                  name={p.name}
                  seed={p.coverSeed}
                  dataUrl={p.coverData}
                  size={160}
                  rounded="rounded-xl"
                  className="!w-full !h-auto aspect-square"
                />
                <div className="mt-2 text-[13px] text-pearl-50 truncate leading-tight">
                  {playlistTitle(p.name)}
                </div>
                <div className="text-[11.5px] text-pearl-500 truncate">
                  {p.trackCount} {p.trackCount === 1 ? "song" : "songs"}
                  {user && p.ownerHandle && p.ownerHandle !== user.handle ? ` · @${p.ownerHandle}` : ""}
                </div>
              </Link>
            ))}
          </Rail>
        )}
      </section>

      {/* ── Artists ─────────────────────────────────────────────────── */}
      <section>
        <SectionHead
          icon={<User size={17} />}
          title="Artists you follow"
          count={artists?.length}
          href="/library/artists"
        />
        {artists === null ? (
          <TilesSkeleton round />
        ) : artists.length === 0 ? (
          <Empty text="Follow an artist to see their new releases here." href="/search" cta="Find artists" />
        ) : (
          <Rail>
            {artists.map((a) => (
              <ArtistThumb key={a.slug} slug={a.slug} name={a.name} initialImage={null} />
            ))}
          </Rail>
        )}
      </section>
    </div>
  );
}

function SectionHead({
  icon,
  title,
  count,
  href,
  action,
}: {
  icon: React.ReactNode;
  title: string;
  count?: number;
  href: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="mb-3 flex items-center justify-between gap-3">
      <h2 className="flex items-center gap-2 font-display font-semibold tracking-tight text-pearl-50 text-[19px] sm:text-[21px]">
        <span className="text-iris-300">{icon}</span>
        {title}
        {typeof count === "number" && count > 0 && (
          <span className="text-[13px] font-normal text-pearl-500 tabular-nums">{count}</span>
        )}
      </h2>
      <div className="flex items-center gap-3 shrink-0">
        {action}
        <Link
          href={href}
          className="inline-flex items-center gap-1 text-[12px] text-pearl-400 hover:text-pearl-100 transition-colors"
        >
          See all <ChevronRight size={13} />
        </Link>
      </div>
    </div>
  );
}

function Empty({ text, href, cta }: { text: string; href: string; cta: string }) {
  return (
    <div className="card rounded-2xl px-5 py-6 flex flex-wrap items-center justify-between gap-3">
      <p className="text-[13px] text-pearl-400">{text}</p>
      <Link href={href} className="btn text-[12px]">
        {cta}
      </Link>
    </div>
  );
}

function RowsSkeleton() {
  return (
    <div className="card rounded-2xl p-2 grid gap-1.5" aria-hidden>
      {Array.from({ length: 4 }).map((_, i) => (
        <div key={i} className="flex items-center gap-3 px-2 py-1.5">
          <div className="h-11 w-11 rounded-xl bg-white/[0.05]" />
          <div className="flex-1 space-y-1.5">
            <div className="h-3 w-1/3 rounded bg-white/[0.05]" />
            <div className="h-2.5 w-1/4 rounded bg-white/[0.04]" />
          </div>
        </div>
      ))}
    </div>
  );
}

function TilesSkeleton({ round = false }: { round?: boolean }) {
  return (
    <div className="flex gap-3 sm:gap-4 overflow-hidden" aria-hidden>
      {Array.from({ length: 6 }).map((_, i) => (
        <div key={i} className="w-[140px] sm:w-[160px] shrink-0 space-y-2">
          <div className={(round ? "rounded-full" : "rounded-xl") + " aspect-square bg-white/[0.05]"} />
          <div className="h-3 w-3/4 rounded bg-white/[0.05]" />
        </div>
      ))}
    </div>
  );
}
