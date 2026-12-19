"use client";

import { useCallback, useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import {
  Check,
  ListMusic,
  Loader2,
  Music2,
  Pencil,
  Play,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import { api, type ApiError } from "@/lib/api-client";
import { useSession } from "@/components/session-provider";
import { usePlayer, useToasts } from "@/lib/store";
import type { Song } from "@/lib/mock-data";
import { PlaylistCover } from "@/components/playlist-cover";
import { EditPlaylistDialog } from "@/components/edit-playlist-dialog";
import { SuggestedSongs } from "@/components/suggested-songs";
import { SongCard } from "@/components/song-card";
import { playlistTitle } from "@/lib/utils";
import { usePrewarm } from "@/lib/hooks/use-prewarm";

type PlaylistDetail = {
  id: string;
  name: string;
  description: string;
  coverData: string | null;
  coverSeed: string;
  visibility: "public" | "unlisted" | "private";
  trackCount: number;
  durationMs: number;
  createdAt: string;
  updatedAt: string;
  importSource: string | null;
  ownerHandle: string;
  tracks: Array<Song & { position: number; addedAt: string }>;
  followerCount: number;
  followed: boolean;
};

export default function PlaylistDetailPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const { user } = useSession();
  const [pl, setPl] = useState<PlaylistDetail | null>(null);
  usePrewarm(pl?.tracks);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyDelete, setBusyDelete] = useState(false);
  const [busyFollow, setBusyFollow] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const push = useToasts((s) => s.push);
  const playQueue = usePlayer((s) => s.playAll);
  const loadTracks = usePlayer((s) => s.loadTracks);

  const refresh = useCallback(async () => {
    try {
      const res = await api<{ playlist: PlaylistDetail }>(`/api/playlists/${params.id}`);
      setPl(res.playlist);
      // Feed the tracks into the player store so SongCard can find their
      // metadata by id. Without this, clicking a card would fall back to
      // a seed placeholder — the store's `tracks` cache is what SongCard
      // reads its cover art and stream URL from.
      loadTracks(res.playlist.tracks);
    } catch (err) {
      const e = err as ApiError;
      setError(e.status === 404 ? "not_found" : (e.detail ?? e.code));
    } finally {
      setLoading(false);
    }
  }, [params.id, loadTracks]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const isOwner = !!pl && !!user && pl.ownerHandle === user.handle;
  const canFollow = !!pl && !!user && !isOwner && pl.visibility === "public";

  async function toggleFollow() {
    if (!pl || !user) return;
    const nowFollowed = !pl.followed;
    setBusyFollow(true);
    // Optimistic update — snap the state back on failure.
    setPl({ ...pl, followed: nowFollowed, followerCount: pl.followerCount + (nowFollowed ? 1 : -1) });
    try {
      await api(`/api/playlists/${pl.id}/follow`, { method: nowFollowed ? "POST" : "DELETE" });
    } catch (err) {
      const e = err as ApiError;
      setPl((prev) => prev && ({ ...prev, followed: !nowFollowed, followerCount: prev.followerCount + (nowFollowed ? -1 : 1) }));
      push({ title: nowFollowed ? "Couldn't follow" : "Couldn't unfollow", detail: e.detail ?? e.code, kind: "error" });
    } finally {
      setBusyFollow(false);
    }
  }

  async function removeTrack(trackId: string) {
    if (!pl) return;
    try {
      await api(`/api/playlists/${pl.id}/tracks?trackId=${encodeURIComponent(trackId)}`, { method: "DELETE" });
      setPl({
        ...pl,
        tracks: pl.tracks.filter((t) => t.id !== trackId),
        trackCount: pl.trackCount - 1,
      });
    } catch (err) {
      const e = err as ApiError;
      push({ title: "Couldn't remove", detail: e.detail ?? e.code, kind: "error" });
    }
  }

  async function deletePlaylist() {
    if (!pl || !confirm("Delete this playlist? This can't be undone.")) return;
    setBusyDelete(true);
    try {
      await api(`/api/playlists/${pl.id}`, { method: "DELETE" });
      router.push("/library/playlists");
      router.refresh();
    } catch (err) {
      const e = err as ApiError;
      push({ title: "Couldn't delete the playlist", detail: e.detail ?? e.code, kind: "error" });
      setBusyDelete(false);
    }
  }

  function playAll() {
    if (!pl || pl.tracks.length === 0) return;
    // Queue the whole playlist. playTrack() alone left queueIds empty and
    // next() stops on an empty queue, so playback died after one track.
    playQueue(pl.tracks);
  }

  if (loading) {
    return (
      <div className="card rounded-2xl p-14 text-center text-pearl-400 text-sm inline-flex items-center gap-2">
        <Loader2 size={14} className="animate-spin" /> Loading playlist…
      </div>
    );
  }
  if (error === "not_found" || !pl) {
    return (
      <div className="card rounded-2xl p-14 text-center">
        <ListMusic className="mx-auto mb-4 text-pearl-400" size={28} />
        <div className="text-[15px] text-pearl-50 font-medium">Playlist not found</div>
        <p className="text-[12.5px] text-pearl-400 mt-1">
          It may have been deleted, or it's private.
        </p>
        <Link href="/library/playlists" className="btn btn-primary text-[12.5px] mt-5 inline-flex">
          Back to playlists
        </Link>
      </div>
    );
  }

  const totalMinutes = Math.round(pl.durationMs / 60000);

  return (
    <div className="space-y-6 pb-8">
      {/* HEADER — Spotify-style: cover left, meta right, action row below */}
      <section className="card rounded-3xl p-6 sm:p-8">
        <div className="flex flex-col sm:flex-row gap-6 items-start sm:items-end">
          <PlaylistCover
            seed={pl.coverSeed}
            dataUrl={pl.coverData}
            name={pl.name}
            size={200}
            rounded="rounded-2xl"
            className="!w-[180px] !h-[180px] sm:!w-[220px] sm:!h-[220px] shadow-lg"
          />
          <div className="min-w-0 flex-1">
            <div className="text-[10.5px] uppercase tracking-[0.16em] text-iris-300 flex items-center gap-2">
              <span>Playlist</span>
              <span className="text-pearl-500">·</span>
              <span className="text-pearl-400 capitalize">{pl.visibility}</span>
              {pl.importSource && (
                <>
                  <span className="text-pearl-500">·</span>
                  <span className="text-pearl-400">from {pl.importSource}</span>
                </>
              )}
            </div>
            <h1 className="mt-2 font-display font-semibold text-pearl-50 tracking-tight leading-none"
                style={{ fontSize: "clamp(34px, 5vw, 60px)" }}>
              {playlistTitle(pl.name)}
            </h1>
            {pl.description && (
              <p className="mt-3 text-[13.5px] text-pearl-300 max-w-2xl">{pl.description}</p>
            )}
            <div className="mt-4 text-[12.5px] text-pearl-400">
              <span className="text-pearl-100">@{pl.ownerHandle}</span>
              <span className="mx-2 text-pearl-500">·</span>
              <span>{pl.trackCount} {pl.trackCount === 1 ? "song" : "songs"}</span>
              {pl.durationMs > 0 && (
                <>
                  <span className="mx-2 text-pearl-500">·</span>
                  <span>{totalMinutes} min</span>
                </>
              )}
              {pl.followerCount > 0 && (
                <>
                  <span className="mx-2 text-pearl-500">·</span>
                  <span>
                    {pl.followerCount} {pl.followerCount === 1 ? "follower" : "followers"}
                  </span>
                </>
              )}
            </div>
          </div>
        </div>

        <div className="mt-6 flex flex-wrap items-center gap-2">
          <button
            onClick={playAll}
            disabled={pl.tracks.length === 0}
            className="btn btn-primary text-[13px] inline-flex items-center gap-2 disabled:opacity-50"
          >
            <Play size={14} /> Play
          </button>
          {canFollow && (
            <button
              onClick={toggleFollow}
              disabled={busyFollow}
              className={
                pl.followed
                  ? "btn btn-ghost text-[12.5px] inline-flex items-center gap-2"
                  : "btn btn-primary text-[12.5px] inline-flex items-center gap-2"
              }
              aria-pressed={pl.followed}
            >
              {pl.followed ? (
                <>
                  <Check size={13} /> Following
                </>
              ) : (
                <>
                  <Plus size={13} /> Follow
                </>
              )}
            </button>
          )}
          {isOwner && (
            <>
              <button
                onClick={() => setEditOpen(true)}
                className="btn btn-ghost text-[12.5px] inline-flex items-center gap-2"
              >
                <Pencil size={13} /> Edit
              </button>
              <button
                onClick={deletePlaylist}
                disabled={busyDelete}
                className="btn btn-ghost text-[12.5px] text-blush-300 hover:text-blush-200 inline-flex items-center gap-2"
              >
                <Trash2 size={13} /> {busyDelete ? "Deleting…" : "Delete"}
              </button>
            </>
          )}
        </div>
      </section>

      {/* TRACK LIST — matches the Liked Songs layout so tracks read the
          same way everywhere: cover art on every row, artist links, the
          player controls SongCard already provides. The old table-shaped
          rows had no artwork and buried the play button in a small "#" /
          hover column, which read as an admin table rather than a shelf
          of music. */}
      {pl.tracks.length === 0 ? (
        <div className="card rounded-2xl p-12 text-center">
          <Music2 className="mx-auto mb-3 text-pearl-400" size={22} />
          <div className="text-[14px] text-pearl-50 font-medium">No songs yet</div>
          <p className="text-[12px] text-pearl-400 mt-1">
            Search for songs and use “Add to playlist”.
          </p>
          <Link href="/search" className="btn btn-primary text-[12.5px] mt-4 inline-flex">
            Search music
          </Link>
        </div>
      ) : (
        <section>
          <div className="grid gap-2.5">
            {pl.tracks.map((t, i) => (
              // `min-w-0 w-full` is load-bearing — SongCard is a grid item
              // and inherits `min-width: auto`, which without this override
              // would push a long title off-screen on narrow viewports.
              //
              // Owner-only remove button is absolutely positioned so it
              // does NOT reserve layout width. The previous inline slot
              // held a 40 px column for the button even while it was
              // opacity-0, so on mobile every row was 40 px narrower than
              // the header above — the "cards don't reach the right edge"
              // complaint. Overlaying leaves the card at full width and
              // still lets an owner reveal / press the button.
              <div key={t.id} className="min-w-0 w-full relative group">
                <SongCard song={t} index={i} list={pl.tracks} />
                {isOwner && (
                  <button
                    onClick={() => removeTrack(t.id)}
                    className="absolute right-1.5 top-1.5 h-7 w-7 grid place-items-center rounded-full text-pearl-500 bg-ink-950/60 backdrop-blur hover:text-blush-300 hover:bg-ink-950/80 opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity"
                    aria-label={`Remove ${t.title} from this playlist`}
                    title="Remove from playlist"
                  >
                    <X size={13} />
                  </button>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Suggestions, seeded by this playlist's own artists. Owner-only:
          the plus button writes to the playlist, so there is nothing here
          for a visitor to act on. `refresh` re-reads the playlist after an
          add so the list above gains the track the shelf just gave up. */}
      {isOwner && pl.tracks.length > 0 && (
        <section className="mt-8">
          <div className="mb-3">
            <div className="text-[10.5px] uppercase tracking-[0.16em] text-iris-300">
              Suggested
            </div>
            <h2 className="mt-1 font-display font-semibold text-[22px] text-pearl-50 tracking-tight">
              More like this
            </h2>
            <p className="mt-1 text-[12.5px] text-pearl-400">
              Based on the artists already in this playlist.
            </p>
          </div>
          <SuggestedSongs
            ctx={{ kind: "playlist", playlistId: pl.id }}
            limit={6}
            onAdded={() => refresh()}
          />
        </section>
      )}

      {isOwner && (
        <EditPlaylistDialog
          open={editOpen}
          onClose={() => setEditOpen(false)}
          playlist={{
            id: pl.id,
            name: pl.name,
            description: pl.description,
            coverData: pl.coverData,
            coverSeed: pl.coverSeed,
            visibility: pl.visibility,
          }}
          onSaved={(patch) => setPl({ ...pl, ...patch })}
        />
      )}
    </div>
  );
}
