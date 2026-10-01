"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ListMusic, Users, X } from "lucide-react";
import { usePlayer, useUI } from "@/lib/store";
import { CoverArt } from "@/components/cover-art";
import { cn, slugify, splitArtists } from "@/lib/utils";

/**
 * Desktop side panel for the track that's playing.
 *
 * The player bar can only ever show a name and a cover thumbnail. Everything
 * else the listener might want at that moment — who this artist is, what the
 * queue leads to next — lived a navigation away, which is why the mainstream
 * players all grew a panel like this one. It answers "what am I listening to?"
 * without leaving the page you're on.
 *
 * Desktop only, by design: on a phone the same content belongs in the
 * full-screen now-playing sheet, which already exists.
 *
 * Everything shown is real. The artist card reports Ravible's own follower
 * count rather than inventing the "monthly listeners" figure Spotify shows —
 * we have no such number, and a fabricated one would be worse than none.
 */

type ArtistInfo = {
  slug: string;
  name: string;
  image: string | null;
  bio: string | null;
  ravibleFans: number;
};

// One fetch per artist for the life of the tab. The artists endpoint is rate
// limited to 30 requests a minute per IP, and the panel would otherwise
// re-request on every track change within the same album.
const artistCache = new Map<string, ArtistInfo | null>();

function useArtistInfo(
  artistName: string | undefined,
  /**
   * Hooks run before the component's early return, so without this the panel
   * requested artist detail on every track change even while it was closed —
   * invisible work that ate the artist endpoint's per-IP budget and made
   * ordinary browsing fail with "couldn't load this artist".
   */
  enabled: boolean,
): {
  info: ArtistInfo | null;
  loading: boolean;
} {
  const [info, setInfo] = useState<ArtistInfo | null>(null);
  const [loading, setLoading] = useState(false);

  // Credits like "A & B feat. C" resolve to the primary artist — the one the
  // listener means when they ask whose song this is.
  const primary = artistName ? splitArtists(artistName)[0] : undefined;
  const slug = primary ? slugify(primary) : "";

  useEffect(() => {
    if (!enabled || !slug) {
      setInfo(null);
      return;
    }
    if (artistCache.has(slug)) {
      setInfo(artistCache.get(slug) ?? null);
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setInfo(null);
    fetch(`/api/artists/${encodeURIComponent(slug)}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((body: ArtistInfo | null) => {
        const value = body?.name ? body : null;
        artistCache.set(slug, value);
        if (!cancelled) {
          setInfo(value);
          setLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setInfo(null);
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, slug]);

  return { info, loading };
}

export function NowPlayingPanel() {
  const open = useUI((s) => s.panelOpen);
  const closePanel = useUI((s) => s.closePanel);
  const openNowPlaying = useUI((s) => s.openNowPlaying);
  const current = usePlayer((s) => s.current);
  const queueIds = usePlayer((s) => s.queueIds);
  const tracks = usePlayer((s) => s.tracks);
  const pathname = usePathname();

  const song = current();
  const hasAudio = !!(song?.streamUrl || song?.previewUrl);
  const isRadio = !!song?.id.startsWith("radio:");

  // Hooks must run unconditionally, so the early returns come after.
  const { info, loading } = useArtistInfo(isRadio ? undefined : song?.artist, open);

  const onRoomPage = !!pathname?.startsWith("/rooms/") && pathname !== "/rooms";
  // The panel is now always visible on xl+ except when a room takes over
  // the layout. `open` is still respected on smaller widths (there is no
  // room for it on lg), and users can still dismiss it — closePanel just
  // hides the aside until the next play. But when nothing is playing at
  // all, we show a poised "nothing playing" card instead of nothing.
  if (onRoomPage) return null;
  if (!open) return null;

  const upNext = hasAudio
    ? queueIds.map((id) => tracks[id]).filter(Boolean).slice(0, 1)[0]
    : undefined;
  const artists = !hasAudio || isRadio ? [] : splitArtists(song!.artist);

  return (
    <aside
      aria-label="Now playing details"
      className={cn(
        // 2xl (1536), not xl. At 1280 the sidebar (248) + this panel (392)
        // left ~640px of content — too cramped for the album grid on a 13"
        // laptop, and the panel auto-opens on play, so it crushed the main
        // column right when the user started listening. The rail is a luxury
        // of width; it waits until a genuinely wide display exists. Below
        // that, now-playing lives in the mini-player and the full-screen
        // sheet (both reachable at every size).
        "app-chrome hidden 2xl:flex flex-col fixed right-3 top-6 z-30",
        "w-[340px] xl:w-[368px] rounded-2xl card-elevated shadow-lg overflow-hidden",
        // Bottom edge lines up with the player bar's, not above it. The bar
        // yields its right end while this is open (see MiniPlayer), so the two
        // sit side by side — stopping short of the bar's baseline left a band
        // of empty page under the panel with nothing to explain it.
        "bottom-3",
      )}
    >
      <div className="flex items-center justify-between px-4 py-3 border-b border-white/[0.06] shrink-0">
        <span className="text-[10.5px] uppercase tracking-[0.16em] text-pearl-400">
          Now playing
        </span>
        <button
          onClick={closePanel}
          aria-label="Close panel"
          className="h-7 w-7 grid place-items-center rounded-full text-pearl-400 hover:text-pearl-50 hover:bg-surface-hover transition-colors duration-fast"
        >
          <X size={15} />
        </button>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto px-4 py-4 space-y-4">
        {!hasAudio ? (
          <div className="flex flex-col items-center text-center gap-3 py-8">
            <div
              className="h-32 w-32 rounded-xl grid place-items-center"
              style={{
                background:
                  "linear-gradient(135deg, #1E1B4B 0%, #4C1D95 50%, #7C2D12 100%)",
              }}
            >
              <ListMusic size={32} className="text-white/70" />
            </div>
            <div>
              <div className="text-[15px] text-pearl-100">Nothing playing</div>
              <div className="text-[12px] text-pearl-500 mt-1 max-w-[220px]">
                Pick a song, a station, or drop into a live room — this rail follows along.
              </div>
            </div>
          </div>
        ) : (
        <>
        {/* Cover — the reason the panel is worth its width. Clicking opens the
            full sheet, where the lyrics live. */}
        <button
          onClick={() => openNowPlaying()}
          className="block w-full rounded-xl overflow-hidden hover:opacity-95 transition-opacity"
          aria-label="Open the full now playing view"
        >
          <CoverArt
            fluid
            seed={song!.album + song!.artist}
            title={song!.title}
            size={336}
            rounded="rounded-xl"
            artworkUrl={song!.artworkUrl}
          />
        </button>

        <div>
          <div className="text-[19px] font-semibold text-pearl-50 leading-tight text-balance">
            {song!.title}
          </div>
          <div className="mt-1 text-[13px] text-pearl-400 leading-snug">
            {isRadio ? (
              song!.album
            ) : (
              artists.map((a, i) => (
                <span key={a}>
                  {i > 0 && <span className="text-pearl-600">, </span>}
                  <Link
                    href={`/artists/${slugify(a)}`}
                    className="hover:text-pearl-100 hover:underline underline-offset-2 transition-colors"
                  >
                    {a}
                  </Link>
                </span>
              ))
            )}
          </div>
        </div>

        {/* ── About the artist ─────────────────────────────────────────── */}
        {!isRadio && (loading || info) && (
          <section className="rounded-xl bg-white/[0.03] ring-1 ring-white/[0.05] overflow-hidden">
            <div className="px-3.5 pt-3 pb-2 text-[10.5px] uppercase tracking-[0.16em] text-pearl-500">
              About the artist
            </div>
            {loading ? (
              <div className="px-3.5 pb-4 space-y-2 animate-pulse">
                <div className="h-24 rounded-lg bg-white/[0.05]" />
                <div className="h-3 w-1/2 rounded bg-white/[0.05]" />
                <div className="h-3 w-3/4 rounded bg-white/[0.05]" />
              </div>
            ) : info ? (
              <>
                {info.image && (
                  <Link href={`/artists/${info.slug}`} className="block px-3.5">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={info.image}
                      alt=""
                      loading="lazy"
                      className="w-full h-28 object-cover rounded-lg"
                    />
                  </Link>
                )}
                <div className="px-3.5 pt-2.5 pb-3.5">
                  <Link
                    href={`/artists/${info.slug}`}
                    className="text-[14px] font-medium text-pearl-50 hover:underline underline-offset-2"
                  >
                    {info.name}
                  </Link>
                  <div className="mt-1 flex items-center gap-1.5 text-[11.5px] text-pearl-500">
                    <Users size={12} />
                    {info.ravibleFans === 1
                      ? "1 follower on Ravible"
                      : `${info.ravibleFans.toLocaleString()} followers on Ravible`}
                  </div>
                  {info.bio && (
                    <p className="mt-2 text-[12.5px] leading-relaxed text-pearl-400 line-clamp-4">
                      {info.bio}
                    </p>
                  )}
                </div>
              </>
            ) : null}
          </section>
        )}

        {/* ── Next in queue ────────────────────────────────────────────── */}
        {upNext && (
          <section className="rounded-xl bg-white/[0.03] ring-1 ring-white/[0.05] px-3.5 py-3">
            <div className="flex items-center justify-between mb-2">
              <span className="text-[10.5px] uppercase tracking-[0.16em] text-pearl-500">
                Next in queue
              </span>
              <span className="inline-flex items-center gap-1 text-[11px] text-pearl-500">
                <ListMusic size={12} />
                {queueIds.length}
              </span>
            </div>
            <div className="flex items-center gap-3 min-w-0">
              <CoverArt
                seed={upNext.album + upNext.artist}
                title={upNext.title}
                size={40}
                rounded="rounded-md"
                artworkUrl={upNext.artworkUrl}
              />
              <div className="min-w-0">
                <div className="text-[12.5px] text-pearl-100 truncate leading-tight">
                  {upNext.title}
                </div>
                <div className="text-[11px] text-pearl-500 truncate leading-tight mt-0.5">
                  {upNext.artist}
                </div>
              </div>
            </div>
          </section>
        )}
        </>
        )}
      </div>
    </aside>
  );
}
