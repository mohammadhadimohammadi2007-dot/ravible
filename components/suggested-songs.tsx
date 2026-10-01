"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Plus, RefreshCw } from "lucide-react";
import type { Song } from "@/lib/mock-data";
import { usePlayer, useToasts } from "@/lib/store";
import { SongCard } from "@/components/song-card";
import { Skeleton } from "@/components/skeleton";
import { api } from "@/lib/api-client";

type Ctx =
  /** Home shelf — seeded from everything the listener engages with. */
  | { kind: "home" }
  /** Bottom of a playlist — seeded from that playlist's own artists. */
  | { kind: "playlist"; playlistId: string }
  /** Bottom of Liked Songs. */
  | { kind: "liked" };

function keyOf(s: Song) {
  return `${s.title}|${s.artist}`.toLowerCase();
}

/**
 * Suggestion shelf.
 *
 * Beyond listing tracks it maintains the shelf as the listener works through
 * it: adding one to the playlist removes that card and pulls a fresh
 * suggestion into the gap, so the shelf never shows something you have
 * already taken and never shrinks to nothing while you use it.
 *
 * `rotate` starts at a random offset, which is what makes a page refresh
 * produce a genuinely different set instead of the same shelf reordered.
 */
export function SuggestedSongs({
  ctx = { kind: "home" },
  limit = 8,
  onAdded,
}: {
  ctx?: Ctx;
  limit?: number;
  /** Fired after a track is added, so the page can refresh its own list. */
  onAdded?: (song: Song) => void;
}) {
  const [songs, setSongs] = useState<Song[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const loadTracks = usePlayer((s) => s.loadTracks);
  const push = useToasts((s) => s.push);
  const toggleLike = usePlayer((s) => s.toggleLike);

  // Everything this shelf has already handed over, so replacements never
  // repeat what the listener just took.
  const taken = useRef<Set<string>>(new Set());
  const rotate = useRef<number>(Math.floor(Math.random() * 12));

  // Depend on primitives, never on `ctx` itself. Callers pass an object
  // literal (`ctx={{ kind: "liked" }}`), which is a new identity every
  // render — depending on it made buildUrl → load → the effect all change
  // each time, so the effect refetched on its own result. That loop ran
  // until the endpoint's rate limit answered 429, and the failure handler
  // blanked the shelf: suggestions appeared, then vanished a moment later.
  const ctxKind = ctx.kind;
  const ctxPlaylistId = ctx.kind === "playlist" ? ctx.playlistId : null;

  const buildUrl = useCallback(
    (count: number, extraExclude: string[]) => {
      const p = new URLSearchParams({
        rotate: String(rotate.current),
        limit: String(count),
      });
      if (ctxPlaylistId) p.set("playlist", ctxPlaylistId);
      if (ctxKind === "liked") p.set("source", "liked");
      const ex = [...taken.current, ...extraExclude];
      if (ex.length) p.set("exclude", ex.join("\n"));
      return `/api/recommendations?${p}`;
    },
    [ctxKind, ctxPlaylistId],
  );

  const load = useCallback(
    async (opts: { rotateFirst?: boolean } = {}) => {
      if (opts.rotateFirst) rotate.current += 3;
      try {
        const r = await fetch(buildUrl(limit, []), { cache: "no-store" });
        if (!r.ok) throw new Error(String(r.status));
        const body = (await r.json()) as { songs: Song[] };
        const list = body.songs ?? [];
        setSongs(list);
        setFailed(false);
        loadTracks(list);
      } catch {
        // A failed request is not the same as "you have no taste yet".
        // Collapsing the two put "like a few songs" in front of listeners
        // with a full library whenever a call happened to fail.
        setSongs([]);
        setFailed(true);
      }
    },
    [buildUrl, limit, loadTracks],
  );

  useEffect(() => {
    load();
  }, [load]);

  /**
   * Keep a suggestion: add it where the shelf lives, drop the card, and pull
   * a replacement into the gap so the shelf stays full while you work
   * through it.
   */
  async function takeSong(song: Song) {
    if (busyId) return;
    setBusyId(song.id);
    try {
      if (ctxPlaylistId) {
        await api(`/api/playlists/${encodeURIComponent(ctxPlaylistId)}/tracks`, {
          method: "POST",
          body: JSON.stringify({ track: song }),
        });
        push({ title: "Added to playlist", detail: song.title, kind: "queue" });
      } else {
        // Liked shelf. toggleLike already handles the optimistic flip and the
        // server round trip, so there is no second code path to keep in sync.
        toggleLike(song);
        push({ title: "Added to liked songs", detail: song.title, kind: "queue" });
      }
      taken.current.add(keyOf(song));
      onAdded?.(song);

      // Ask for one more, excluding everything currently on the shelf so the
      // replacement is not a card the listener can already see.
      const onShelf = (songs ?? []).map(keyOf);
      let replacement: Song | null = null;
      try {
        const r = await fetch(buildUrl(1, onShelf), { cache: "no-store" });
        if (r.ok) {
          const body = (await r.json()) as { songs: Song[] };
          replacement = body.songs?.[0] ?? null;
        }
      } catch {
        /* the slot just closes up if no replacement arrives */
      }

      setSongs((cur) => {
        const without = (cur ?? []).filter((s) => s.id !== song.id);
        if (!replacement) return without;
        if (without.some((s) => s.id === replacement!.id)) return without;
        loadTracks([replacement]);
        return [...without, replacement];
      });
    } catch {
      push({ title: "Couldn't add that one", kind: "error" });
    } finally {
      setBusyId(null);
    }
  }

  async function refresh() {
    setRefreshing(true);
    setSongs(null);
    await load({ rotateFirst: true });
    setRefreshing(false);
  }

  if (!songs) {
    return (
      <div className="grid gap-2.5">
        {Array.from({ length: Math.min(limit, 4) }).map((_, i) => (
          <Skeleton key={i} className="h-[92px] rounded-2xl" />
        ))}
      </div>
    );
  }

  if (songs.length === 0) {
    return (
      <div className="card rounded-2xl p-6 flex items-center justify-between gap-4 text-[13px] text-pearl-400">
        <span>
          {failed
            ? "Couldn't load suggestions just now."
            : ctxKind === "playlist"
              ? "Add a few songs and suggestions will appear here."
              : "Like a few songs and suggestions will show up here."}
        </span>
        {failed && (
          <button
            onClick={() => void load()}
            className="shrink-0 inline-flex items-center gap-1.5 rounded-full px-3 h-8 text-[12px] text-pearl-200 hover:text-pearl-50 hover:bg-white/[0.06] transition-colors"
          >
            <RefreshCw size={12} />
            Retry
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="grid gap-2.5">
      {songs.map((s, i) => (
        <div key={s.id} className="min-w-0 w-full">
          {/* The plus goes through SongCard's own action slot rather than
              floating over the card. Absolutely positioning it landed it on
              top of the card's existing like / add / queue buttons. */}
          <SongCard
            song={s}
            index={i}
            list={songs}
            action={
              <button
                onClick={() => takeSong(s)}
                disabled={busyId === s.id}
                title={ctxPlaylistId ? "Add to this playlist" : "Add to liked songs"}
                aria-label={
                  ctxPlaylistId
                    ? `Add ${s.title} to this playlist`
                    : `Add ${s.title} to liked songs`
                }
                className="h-9 w-9 grid place-items-center rounded-full text-pearl-300 hover:text-pearl-50 hover:bg-white/[0.06] disabled:opacity-40 transition-colors"
              >
                <Plus size={16} />
              </button>
            }
          />
        </div>
      ))}
      <button
        onClick={refresh}
        disabled={refreshing}
        className="mt-1 inline-flex items-center justify-center gap-2 self-start rounded-full px-3 h-9 text-[12px] text-pearl-300 hover:text-pearl-50 hover:bg-white/[0.05] disabled:opacity-50 transition-colors"
      >
        <RefreshCw size={13} className={refreshing ? "animate-spin" : ""} />
        Show different suggestions
      </button>
    </div>
  );
}
