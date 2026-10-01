"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { BookmarkPlus, Check, Loader2, Plus } from "lucide-react";
import { api, type ApiError } from "@/lib/api-client";
import { useToasts } from "@/lib/store";
import { useSession } from "@/components/session-provider";
import type { Song } from "@/lib/mock-data";
import { cn, playlistTitle } from "@/lib/utils";
import { CreatePlaylistDialog } from "@/components/playlist-dialogs";

type PlaylistSummary = { id: string; name: string; trackCount: number };

/**
 * useLayoutEffect warns when React renders on the server, and Next renders
 * client components there too. The measurement it guards only matters in a
 * browser, so fall back to useEffect where there is no layout to read.
 */
const useIsomorphicLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

/**
 * Icon button on song cards that opens a popover with the user's playlists.
 *
 * The popover renders through a React portal into `document.body` with fixed
 * positioning computed from the button's bounding rect. That's what keeps it
 * out of every ancestor's stacking context — a SongCard inside a grid inside
 * a `glass` container was previously clipping / z-index-losing to the next
 * row. A portal side-steps that entirely.
 */

let cache: PlaylistSummary[] | null = null;
let cachePromise: Promise<PlaylistSummary[]> | null = null;

async function fetchPlaylists(): Promise<PlaylistSummary[]> {
  if (cache) return cache;
  if (cachePromise) return cachePromise;
  cachePromise = api<{ playlists: PlaylistSummary[] }>("/api/playlists")
    .then((res) => {
      cache = res.playlists;
      return cache;
    })
    .finally(() => {
      cachePromise = null;
    });
  return cachePromise;
}

export function invalidatePlaylistCache() {
  cache = null;
}

export function AddToPlaylistButton({
  song,
  triggerClassName,
  triggerIcon,
  triggerLabel = "Add to playlist",
}: {
  song: Song;
  /** Override the trigger's styling (defaults to the small bookmark chip). */
  triggerClassName?: string;
  /** Override the trigger's icon. */
  triggerIcon?: React.ReactNode;
  triggerLabel?: string;
}) {
  const { user } = useSession();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<PlaylistSummary[] | null>(null);
  const [adding, setAdding] = useState<string | null>(null);
  const [added, setAdded] = useState<Set<string>>(new Set());
  const [createOpen, setCreateOpen] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  // Mount signal for the positioning pass — a plain ref does not re-render.
  const [menuEl, setMenuEl] = useState<HTMLDivElement | null>(null);
  const push = useToasts((s) => s.push);

  const load = useCallback(async () => {
    try {
      const rows = await fetchPlaylists();
      setItems(rows);
    } catch (err) {
      const e = err as ApiError;
      if (e.status !== 401) console.warn("[add-to-playlist] fetch failed", e);
      setItems([]);
    }
  }, []);

  useEffect(() => {
    if (open && !items) load();
  }, [open, items, load]);

  const positionMenu = useCallback(() => {
    if (!btnRef.current) return;
    const r = btnRef.current.getBoundingClientRect();
    const MENU_W = 256;
    const gap = 6;
    // Anchor right edge of menu to right edge of button.
    let left = r.right - MENU_W;
    if (left < 8) left = 8;
    if (left + MENU_W > window.innerWidth - 8) left = window.innerWidth - MENU_W - 8;

    // Drop below when there is room, flip above when there isn't. The menu
    // always dropped, which is right in a track list and wrong in the player
    // bar — that button sits a few pixels off the bottom of the viewport, so
    // the list opened off-screen.
    //
    // Height comes from the rendered menu. On the very first pass it is not
    // in the DOM yet, so an estimate places it and the layout effect below
    // corrects the placement before paint.
    const height = menuRef.current?.offsetHeight || 280;
    const roomBelow = window.innerHeight - r.bottom - gap;
    const flipUp = roomBelow < height && r.top - gap > roomBelow;
    setCoords({
      top: flipUp ? Math.max(8, r.top - gap - height) : r.bottom + gap,
      left,
    });
  }, []);

  // Re-place once the menu is actually in the DOM. Its height is only
  // knowable then, and that height decides which way it opens — the first
  // pass has to guess. Keyed on the element itself rather than on `items`,
  // because a cached playlist list renders with no state change to observe.
  useIsomorphicLayoutEffect(() => {
    if (open && menuEl) positionMenu();
  }, [open, menuEl, items, positionMenu]);

  useEffect(() => {
    if (!open) return;
    positionMenu();
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (btnRef.current?.contains(t) || menuRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    const onScroll = () => setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", positionMenu);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", positionMenu);
    };
  }, [open, positionMenu]);

  async function add(id: string) {
    if (adding) return;
    setAdding(id);
    try {
      await api(`/api/playlists/${id}/tracks`, {
        method: "POST",
        body: JSON.stringify({ track: song }),
      });
      setAdded((prev) => new Set(prev).add(id));
      invalidatePlaylistCache();
      push({ title: "Added to playlist", detail: song.title, kind: "queue" });
    } catch (err) {
      const e = err as ApiError;
      const detail = e.code === "already_in_playlist" ? "Already in this playlist." : (e.detail ?? e.code);
      push({ title: "Couldn't add", detail, kind: "error" });
    } finally {
      setAdding(null);
    }
  }

  if (!user) return null;

  return (
    <>
      <button
        ref={btnRef}
        aria-label={triggerLabel}
        title={triggerLabel}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        className={
          triggerClassName ??
          "h-8 w-8 grid place-items-center rounded-lg text-pearl-300 hover:text-pearl-50 hover:bg-white/[0.05] transition-colors"
        }
      >
        {triggerIcon ?? <BookmarkPlus size={14} />}
      </button>

      {open && coords && typeof window !== "undefined" &&
        createPortal(
          <div
            ref={(el) => {
              menuRef.current = el;
              setMenuEl(el);
            }}
            role="menu"
            style={{
              position: "fixed",
              top: coords.top,
              left: coords.left,
              width: 256,
              zIndex: 100,
            }}
            className="card-elevated rounded-xl shadow-lg overflow-hidden ring-1 ring-white/[0.06]"
          >
            <div className="px-3 py-2 border-b border-white/[0.05]">
              <div className="text-[10.5px] uppercase tracking-[0.14em] text-pearl-500">
                Add to playlist
              </div>
            </div>
            <div className="max-h-64 overflow-y-auto py-1">
              {items === null ? (
                <div className="px-3 py-3 text-[12px] text-pearl-400 inline-flex items-center gap-2">
                  <Loader2 size={12} className="animate-spin" /> Loading…
                </div>
              ) : items.length === 0 ? (
                <div className="px-3 py-2 text-[12px] text-pearl-400">
                  No playlists yet.
                </div>
              ) : (
                items.map((p) => {
                  const wasAdded = added.has(p.id);
                  const isAdding = adding === p.id;
                  return (
                    <button
                      key={p.id}
                      onClick={() => add(p.id)}
                      disabled={isAdding || wasAdded}
                      className={cn(
                        "w-full text-left flex items-center gap-2 px-3 py-2 text-[13px] transition-colors",
                        wasAdded
                          ? "text-mint-400"
                          : "text-pearl-100 hover:bg-white/[0.05]",
                      )}
                    >
                      <span className="min-w-0 flex-1 truncate">{playlistTitle(p.name)}</span>
                      <span className="text-[10.5px] text-pearl-500 shrink-0">
                        {p.trackCount}
                      </span>
                      {isAdding ? (
                        <Loader2 size={12} className="animate-spin shrink-0" />
                      ) : wasAdded ? (
                        <Check size={12} className="shrink-0" />
                      ) : null}
                    </button>
                  );
                })
              )}
            </div>
            <button
              onClick={() => {
                setOpen(false);
                setCreateOpen(true);
              }}
              className="w-full flex items-center gap-2 px-3 py-2 text-[12.5px] text-iris-300 hover:bg-white/[0.05] border-t border-white/[0.05]"
            >
              <Plus size={13} /> New playlist
            </button>
          </div>,
          document.body,
        )}

      <CreatePlaylistDialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        onCreated={(id) => {
          invalidatePlaylistCache();
          add(id);
        }}
      />
    </>
  );
}
