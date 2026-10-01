"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Play, Search as SearchIcon, X, Clock, ListMusic, User } from "lucide-react";
import { CoverArt } from "@/components/cover-art";
import { SongCard } from "@/components/song-card";
import { ArtistThumb } from "@/components/artist-thumb";
import { usePlayer, useToasts } from "@/lib/store";
import { useSession } from "@/components/session-provider";
import { useRouter, usePathname } from "next/navigation";
import { cn } from "@/lib/utils";
import type { Song } from "@/lib/mock-data";
import { SearchFilters } from "@/components/search/search-filters";
import { usePrewarm } from "@/lib/hooks/use-prewarm";
import {
  DEFAULT_FILTERS,
  activeFilterCount,
  COUNTRIES,
  DECADES,
  LANGUAGES,
  MOODS,
  type MusicFilters,
} from "@/lib/music-filters";

type Suggest =
  | { kind: "song"; id: string; title: string; subtitle: string; artworkUrl: string | null; streamUrl: string; previewUrl?: string }
  | { kind: "artist"; id: string; slug: string; title: string; subtitle: string; artworkUrl: string | null }
  | { kind: "playlist"; id: string; title: string; subtitle: string; artworkUrl: string | null };

const HISTORY_KEY = "ravible:search:history";
const HISTORY_MAX = 8;
function loadHistory(): string[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(HISTORY_KEY);
    if (!raw) return [];
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.filter((x): x is string => typeof x === "string").slice(0, HISTORY_MAX) : [];
  } catch {
    return [];
  }
}
function pushHistory(q: string) {
  if (typeof window === "undefined" || !q) return;
  try {
    const cur = loadHistory().filter((h) => h.toLowerCase() !== q.toLowerCase());
    cur.unshift(q);
    window.localStorage.setItem(HISTORY_KEY, JSON.stringify(cur.slice(0, HISTORY_MAX)));
  } catch {
    /* localStorage might be blocked; the feature just no-ops */
  }
}
function removeHistory(q: string) {
  if (typeof window === "undefined") return;
  try {
    const cur = loadHistory().filter((h) => h !== q);
    window.localStorage.setItem(HISTORY_KEY, JSON.stringify(cur));
  } catch { /* ignore */ }
}

/**
 * Spotify-shaped search page:
 *
 *   • one debounced input
 *   • tabs (All · Songs · Artists · Albums) that reshape the layout,
 *     with the network round-trip changing `type=` on the same endpoint
 *   • "All" view: Top Result tile on the left, songs list on the right
 *     of the same row (desktop) → then Artists rail → then Albums grid
 *   • "Browse" grid of genre tiles when the input is empty and no tab
 *     is filtering — the same trick Spotify uses to fill the void
 *
 * UI vocabulary (glass cards, iris highlight, display headings)
 * stays Ravible-native; only the information architecture is Spotify.
 */

type SearchArtist = {
  id: string;
  slug: string;
  name: string;
  genre: string | null;
  image: string | null;
};
type SearchAlbum = {
  id: string;
  title: string;
  artist: string;
  artistSlug: string;
  coverUrl: string | null;
  year: string | null;
};
type TopResult =
  | { kind: "artist"; artist: SearchArtist }
  | { kind: "album"; album: SearchAlbum }
  | { kind: "song"; song: Song }
  | null;
type LyricMatch = {
  song: Song;
  snippet: string;
};
type SearchPlaylist = {
  id: string;
  slug: string;
  title: string;
  ownerHandle: string | null;
  coverUrl: string | null;
  trackCount: number;
};
type SearchPodcast = {
  id: string;
  title: string;
  artist: string;
  artworkUrl: string | null;
  feedUrl: string | null;
  genre: string | null;
};
type SearchResponse = {
  query: string;
  topResult: TopResult;
  songs: Song[];
  artists: SearchArtist[];
  albums: SearchAlbum[];
  playlists?: SearchPlaylist[];
  lyricMatches?: LyricMatch[];
  podcasts?: SearchPodcast[];
  source: string;
};

const TABS = ["All", "Songs", "Artists", "Albums", "Playlists", "Podcasts"] as const;
type Tab = (typeof TABS)[number];

// Empty-state "browse" tiles. Each is a canned search — click one and
// the page runs it as if you'd typed it.
//
// The old palette was a random rainbow of Tailwind's brightest saturated
// gradients (fuchsia / indigo / amber / emerald / …) that fought the
// iris/blush/mint brand every direction. The replacement stays inside
// the app's own colour system: two anchor hues per tile drawn from the
// tokens (iris, blush, mint, tinted with a warm/cool second stop) so
// the grid still feels varied without breaking hierarchy elsewhere on
// the page. Each pair keeps ≥ 4.5:1 contrast against the white label.
const BROWSE = [
  { term: "indie chill", color: "from-[#4F32C7] to-[#7C5CFF]" },
  { term: "midnight electronic", color: "from-[#312E81] to-[#4F32C7]" },
  { term: "lofi study", color: "from-[#6544E8] to-[#EC4899]" },
  { term: "pop 2020s", color: "from-[#EC4899] to-[#7C5CFF]" },
  { term: "hip hop", color: "from-[#7C5CFF] to-[#0F172A]" },
  { term: "jazz classics", color: "from-[#0EA5E9] to-[#4F32C7]" },
  { term: "rock anthems", color: "from-[#EC4899] to-[#7F1D1D]" },
  { term: "acoustic covers", color: "from-[#4F32C7] to-[#0F766E]" },
] as const;

export default function SearchPage() {
  const [q, setQ] = useState("");
  const [debounced, setDebounced] = useState("");
  const [tab, setTab] = useState<Tab>("All");
  const [data, setData] = useState<SearchResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [suggestions, setSuggestions] = useState<Suggest[]>([]);
  const [suggestOpen, setSuggestOpen] = useState(false);
  const [suggestActive, setSuggestActive] = useState(-1);
  const [history, setHistory] = useState<string[]>([]);
  const abortRef = useRef<AbortController | null>(null);
  const suggestAbortRef = useRef<AbortController | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const loadTracks = usePlayer((s) => s.loadTracks);
  const playTrack = usePlayer((s) => s.playTrack);
  const router = useRouter();

  // Advanced filter (language / mood / year / country). When any dimension is
  // set, the page switches to a "filtered" mode that runs /api/search/filter
  // instead of the normal search / browse view.
  const [filters, setFilters] = useState<MusicFilters>(DEFAULT_FILTERS);
  const [filterData, setFilterData] = useState<Song[] | null>(null);
  const [filterLoading, setFilterLoading] = useState(false);

  // Pre-resolve the top few results the moment they render, so the first
  // click is a warm (search-skipped) resolve rather than a cold one.
  usePrewarm(data?.songs);
  const filterAbortRef = useRef<AbortController | null>(null);
  const filtersActive = activeFilterCount(filters) > 0;

  useEffect(() => {
    setHistory(loadHistory());
  }, []);

  useEffect(() => {
    if (!filtersActive) {
      setFilterData(null);
      setFilterLoading(false);
      return;
    }
    filterAbortRef.current?.abort();
    const ac = new AbortController();
    filterAbortRef.current = ac;
    setFilterLoading(true);
    const p = new URLSearchParams();
    if (debounced) p.set("q", debounced);
    p.set("lang", filters.lang);
    p.set("country", filters.country);
    p.set("mood", filters.mood);
    p.set("decade", filters.decade);
    fetch(`/api/search/filter?${p.toString()}`, { signal: ac.signal })
      .then((r) => r.json())
      .then((body: { songs: Song[] }) => {
        setFilterData(body.songs ?? []);
        loadTracks(body.songs ?? []);
      })
      .catch((e) => {
        if (e.name !== "AbortError") console.warn("filter failed", e);
      })
      .finally(() => setFilterLoading(false));
    return () => ac.abort();
  }, [filters, filtersActive, debounced, loadTracks]);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 240);
    return () => clearTimeout(t);
  }, [q]);

  // Autosuggest debounce is deliberately snappier (100 ms) than the full
  // search debounce (240 ms) — a dropdown that appears too slowly feels
  // like nothing is happening.
  useEffect(() => {
    const trimmed = q.trim();
    if (trimmed.length < 2) {
      setSuggestions([]);
      setSuggestActive(-1);
      return;
    }
    const timer = setTimeout(() => {
      suggestAbortRef.current?.abort();
      const ac = new AbortController();
      suggestAbortRef.current = ac;
      fetch(`/api/search/suggest?q=${encodeURIComponent(trimmed)}`, { signal: ac.signal })
        .then((r) => (r.ok ? r.json() : null))
        .then((body: { suggestions?: Suggest[] } | null) => {
          if (!body) return;
          setSuggestions(body.suggestions ?? []);
          setSuggestActive(-1);
        })
        .catch(() => {});
    }, 100);
    return () => clearTimeout(timer);
  }, [q]);

  useEffect(() => {
    // No query → show browse tiles, no network call.
    if (!debounced) {
      setData(null);
      setLoading(false);
      return;
    }
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    setLoading(true);
    const type = tab.toLowerCase();
    const url = `/api/search?q=${encodeURIComponent(debounced)}&type=${type}`;
    fetch(url, { signal: ac.signal })
      .then((r) => r.json())
      .then((body: SearchResponse) => {
        setData(body);
        loadTracks(body.songs);
        // Only persist to history when the query is meaningful — 2+ chars
        // and produced at least one result.
        if (debounced.length >= 2 && (body.songs?.length || body.artists?.length || body.albums?.length)) {
          pushHistory(debounced);
          setHistory(loadHistory());
        }
      })
      .catch((e) => {
        if (e.name !== "AbortError") console.warn("search failed", e);
      })
      .finally(() => setLoading(false));
    return () => ac.abort();
  }, [debounced, tab, loadTracks]);

  const pickSuggestion = (s: Suggest) => {
    setSuggestOpen(false);
    if (s.kind === "song") {
      playTrack({
        id: s.id,
        title: s.title,
        artist: s.subtitle,
        album: "",
        durationSec: 0,
        genre: "Music",
        artworkUrl: s.artworkUrl ?? undefined,
        previewUrl: s.previewUrl,
        streamUrl: s.streamUrl,
      });
    } else if (s.kind === "artist") {
      router.push(`/artists/${encodeURIComponent(s.slug)}`);
    } else if (s.kind === "playlist") {
      router.push(`/playlists/${encodeURIComponent(s.id)}`);
    }
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!suggestOpen || suggestions.length === 0) {
      if (e.key === "Escape") setQ("");
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setSuggestActive((i) => Math.min(suggestions.length - 1, i + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSuggestActive((i) => Math.max(-1, i - 1));
    } else if (e.key === "Enter") {
      if (suggestActive >= 0 && suggestActive < suggestions.length) {
        e.preventDefault();
        pickSuggestion(suggestions[suggestActive]);
      }
    } else if (e.key === "Escape") {
      setSuggestOpen(false);
    }
  };

  const showBrowse = !debounced && !loading;

  return (
    <div className="space-y-8 pb-8">
      <header className="space-y-4">
        <div>
          <div className="text-[10.5px] uppercase tracking-[0.16em] text-iris-300">Search</div>
          <h1 className="mt-1.5 font-display font-semibold text-pearl-50 tracking-tight text-[38px] leading-tight">
            Find the exact record.
          </h1>
          <p className="mt-1.5 text-[12.5px] text-pearl-400">
            Artists, albums and songs — or search by a line from the lyrics.
          </p>
        </div>

        <div className="flex items-start gap-2">
          <div className="relative flex-1">
          <div className="card-elevated rounded-2xl px-4 py-3 flex items-center gap-3 shadow-lg focus-within:ring-1 focus-within:ring-iris-500/40 transition">
            <SearchIcon size={17} className="text-pearl-400" />
            <input
              data-search-input
              ref={inputRef}
              autoFocus
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
                setSuggestOpen(true);
              }}
              // The dropdown (recent searches / suggestions) opens on a tap
              // or on typing — not on focus. The field is autofocused, so
              // opening on focus put the history list over the page the
              // moment it loaded, before the visitor had asked for anything.
              onPointerDown={() => setSuggestOpen(true)}
              onBlur={() => setTimeout(() => setSuggestOpen(false), 150)}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown") setSuggestOpen(true);
                onKeyDown(e);
              }}
              placeholder="Songs, artists, playlists, or a lyric line…"
              className="flex-1 bg-transparent outline-none text-[15.5px] text-pearl-50 placeholder:text-pearl-500"
            />
            {loading && (
              <span className="text-[11px] text-pearl-400 flex items-center gap-1.5">
                <span className="h-1.5 w-1.5 rounded-full bg-iris-500 animate-pulse" />
                searching
              </span>
            )}
            {q && !loading && (
              <button
                onClick={() => { setQ(""); inputRef.current?.focus(); setSuggestOpen(true); }}
                className="h-7 w-7 grid place-items-center rounded-full text-pearl-400 hover:text-pearl-100 hover:bg-white/[0.05]"
                aria-label="Clear"
              >
                <X size={14} />
              </button>
            )}
          </div>

          {/* Dropdown: suggestions when typing, history when empty+focused */}
          {suggestOpen && (
            (q.trim().length >= 2 && suggestions.length > 0) ||
            (q.trim().length < 2 && history.length > 0)
          ) && (
            <div className="absolute left-0 right-0 top-full mt-1.5 card-elevated rounded-2xl overflow-hidden shadow-xl z-50">
              {q.trim().length >= 2 && suggestions.length > 0 ? (
                <ul>
                  {suggestions.map((s, i) => (
                    <li key={`${s.kind}:${s.id}`}>
                      <button
                        onMouseDown={(e) => { e.preventDefault(); pickSuggestion(s); }}
                        onMouseEnter={() => setSuggestActive(i)}
                        className={cn(
                          "w-full flex items-center gap-3 px-3 py-2.5 text-left transition-colors",
                          i === suggestActive ? "bg-white/[0.06]" : "hover:bg-white/[0.04]",
                        )}
                      >
                        <div className="shrink-0 w-9 h-9 rounded-lg overflow-hidden bg-ink-800 grid place-items-center">
                          {s.artworkUrl ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={s.artworkUrl} alt="" className="h-full w-full object-cover" referrerPolicy="no-referrer" />
                          ) : s.kind === "artist" ? (
                            <User size={14} className="text-pearl-400" />
                          ) : s.kind === "playlist" ? (
                            <ListMusic size={14} className="text-pearl-400" />
                          ) : (
                            <SearchIcon size={14} className="text-pearl-400" />
                          )}
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="text-[13.5px] text-pearl-50 truncate">{s.title}</div>
                          <div className="text-[11.5px] text-pearl-400 truncate">{s.subtitle}</div>
                        </div>
                        <span className="chip text-[11px] uppercase tracking-wider">{s.kind}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <ul>
                  <li className="px-3 pt-2 pb-1 text-[10.5px] uppercase tracking-wider text-pearl-500 flex items-center gap-1.5">
                    <Clock size={11} /> Recent searches
                  </li>
                  {history.map((h) => (
                    <li key={h}>
                      <div
                        className={cn(
                          "w-full flex items-center gap-3 px-3 py-2 hover:bg-white/[0.04] transition-colors group",
                        )}
                      >
                        <button
                          onMouseDown={(e) => { e.preventDefault(); setQ(h); }}
                          className="flex-1 flex items-center gap-3 min-w-0 text-left"
                        >
                          <Clock size={13} className="text-pearl-400 shrink-0" />
                          <span className="text-[13.5px] text-pearl-100 truncate">{h}</span>
                        </button>
                        <button
                          onMouseDown={(e) => {
                            e.preventDefault();
                            removeHistory(h);
                            setHistory(loadHistory());
                          }}
                          className="h-6 w-6 grid place-items-center rounded-full text-pearl-500 hover:text-pearl-100 hover:bg-white/[0.06] opacity-0 group-hover:opacity-100 transition-opacity"
                          aria-label="Remove"
                        >
                          <X size={11} />
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          </div>
          <SearchFilters
            filters={filters}
            onChange={setFilters}
            onClear={() => setFilters(DEFAULT_FILTERS)}
          />
        </div>

        {debounced && !filtersActive && (
          <div className="flex flex-wrap gap-1.5">
            {TABS.map((t) => (
              <button
                key={t}
                onClick={() => setTab(t)}
                className={cn(
                  "chip transition",
                  tab === t ? "chip-iris" : "hover:bg-white/[0.06] hover:text-pearl-100",
                )}
              >
                {t}
              </button>
            ))}
          </div>
        )}
      </header>

      {filtersActive ? (
        <FilteredResults
          songs={filterData}
          loading={filterLoading}
          filters={filters}
          onClear={() => setFilters(DEFAULT_FILTERS)}
        />
      ) : showBrowse ? (
        <>
          <DiscoverRows />
          <VibesRow />
        </>
      ) : loading && !data ? (
        <SearchSkeleton />
      ) : data ? (
        <SearchResults data={data} tab={tab} />
      ) : null}
    </div>
  );
}

function SearchResults({ data, tab }: { data: SearchResponse; tab: Tab }) {
  const emptyEverywhere =
    data.songs.length === 0 && data.artists.length === 0 && data.albums.length === 0;
  if (emptyEverywhere) {
    return (
      <div className="card rounded-2xl p-14 text-center">
        <div className="text-[15px] text-pearl-100">Nothing matches yet.</div>
        <div className="mt-1.5 text-[13px] text-pearl-400">
          Try a shorter query or hop to another tab.
        </div>
      </div>
    );
  }

  if (tab === "Songs") {
    return (
      <div className="grid gap-2.5">
        {data.songs.map((s, i) => (
          <SongCard key={s.id} song={s} index={i} list={data.songs} />
        ))}
      </div>
    );
  }
  if (tab === "Artists") {
    return <ArtistGrid artists={data.artists} />;
  }
  if (tab === "Albums") {
    return <AlbumGrid albums={data.albums} />;
  }
  if (tab === "Playlists") {
    return <PlaylistGrid playlists={data.playlists ?? []} />;
  }
  if (tab === "Podcasts") {
    return <PodcastGrid podcasts={data.podcasts ?? []} />;
  }

  // "All" — Top Result + Songs row, then Artists, then Albums.
  return (
    <div className="space-y-10">
      <section className="grid lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-6">
        {data.topResult && <TopResultCard top={data.topResult} />}
        {data.songs.length > 0 && (
          <div>
            <SectionHeader title="Songs" />
            <div className="grid gap-2.5">
              {data.songs.slice(0, 4).map((s, i) => (
                <SongCard key={s.id} song={s} index={i} list={data.songs.slice(0, 4)} />
              ))}
            </div>
          </div>
        )}
      </section>

      {data.artists.length > 0 && (
        <section>
          <SectionHeader title="Artists" />
          <ArtistGrid artists={data.artists.slice(0, 6)} />
        </section>
      )}

      {data.albums.length > 0 && (
        <section>
          <SectionHeader title="Albums" />
          <AlbumGrid albums={data.albums.slice(0, 6)} />
        </section>
      )}

      {data.playlists && data.playlists.length > 0 && (
        <section>
          <SectionHeader title="Playlists" />
          <PlaylistGrid playlists={data.playlists.slice(0, 6)} />
        </section>
      )}

      {data.podcasts && data.podcasts.length > 0 && (
        <section>
          <SectionHeader title="Podcasts" />
          <PodcastGrid podcasts={data.podcasts.slice(0, 6)} />
        </section>
      )}

      {data.lyricMatches && data.lyricMatches.length > 0 && (
        <section>
          <SectionHeader title="From the lyrics" />
          <LyricMatchList matches={data.lyricMatches} />
        </section>
      )}
    </div>
  );
}

function TopResultCard({ top }: { top: NonNullable<TopResult> }) {
  const { user } = useSession();
  const router = useRouter();
  const pathname = usePathname();
  const push = useToasts((s) => s.push);
  const playTrack = usePlayer((s) => s.playTrack);

  const requireAuth = () => {
    if (user) return true;
    push({ title: "Sign in to keep listening", detail: "Free — takes 10 seconds." });
    router.push(`/sign-in?next=${encodeURIComponent(pathname || "/")}`);
    return false;
  };

  const href =
    top.kind === "artist"
      ? `/artists/${encodeURIComponent(top.artist.slug)}`
      : top.kind === "album"
        ? `/albums/${encodeURIComponent(top.album.id)}`
        : `/artists/${encodeURIComponent(top.kind === "song" ? "" : "")}`;

  const title =
    top.kind === "artist" ? top.artist.name : top.kind === "album" ? top.album.title : top.song.title;
  const subtitle =
    top.kind === "artist"
      ? "Artist"
      : top.kind === "album"
        ? `Album · ${top.album.artist}${top.album.year ? ` · ${top.album.year}` : ""}`
        : `Song · ${top.song.artist}`;
  const kindLabel =
    top.kind === "artist" ? "Artist" : top.kind === "album" ? "Album" : "Song";

  const onPlay = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (top.kind === "song") {
      if (!requireAuth()) return;
      playTrack(top.song);
      push({ title: `Playing "${top.song.title}"`, kind: "song" });
    } else if (top.kind === "album") {
      router.push(`/albums/${encodeURIComponent(top.album.id)}`);
    } else if (top.kind === "artist") {
      router.push(`/artists/${encodeURIComponent(top.artist.slug)}`);
    }
  };

  const cover =
    top.kind === "album"
      ? top.album.coverUrl
      : top.kind === "song"
        ? top.song.artworkUrl ?? null
        : top.artist.image;
  const seed =
    top.kind === "album"
      ? top.album.title + top.album.artist
      : top.kind === "song"
        ? top.song.album + top.song.artist
        : top.artist.name;

  return (
    <div>
      <SectionHeader title="Top result" />
      <Link
        href={href}
        className="group relative block card rounded-2xl p-5 sm:p-6 hover:bg-white/[0.03] transition-colors overflow-hidden"
      >
        <div
          className={cn(
            "w-[92px] h-[92px] sm:w-[112px] sm:h-[112px] overflow-hidden bg-ink-800 shrink-0",
            top.kind === "artist" ? "rounded-full" : "rounded-xl shadow-accent",
          )}
        >
          {cover ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={cover}
              alt={title}
              className="h-full w-full object-cover"
              referrerPolicy="no-referrer"
            />
          ) : (
            <CoverArt
              seed={seed}
              title={title}
              size={112}
              rounded={top.kind === "artist" ? "rounded-full" : "rounded-xl"}
              className="!w-full !h-full"
            />
          )}
        </div>
        <div className="mt-5">
          <div className="font-display font-semibold text-[28px] sm:text-[36px] leading-none tracking-tight text-pearl-50 break-words">
            {title}
          </div>
          <div className="mt-2 flex items-center gap-2 text-[12.5px] text-pearl-400">
            <span className="chip">{kindLabel}</span>
            <span className="truncate">{subtitle}</span>
          </div>
        </div>
        <button
          onClick={onPlay}
          aria-label={top.kind === "song" ? "Play" : "Open"}
          style={{ "--reveal-off": "translateY(0.5rem)" } as React.CSSProperties}
          className="reveal absolute bottom-5 right-5 h-12 w-12 rounded-full bg-pearl-50 text-ink-950 grid place-items-center shadow-accent"
        >
          <Play size={18} fill="currentColor" className="translate-x-[1px]" />
        </button>
      </Link>
    </div>
  );
}

function ArtistGrid({ artists }: { artists: SearchArtist[] }) {
  if (artists.length === 0) {
    return (
      <div className="card rounded-2xl p-10 text-center text-pearl-400 text-sm">
        No artists match.
      </div>
    );
  }
  // iTunes' artist entity returns no portrait, so `a.image` from
  // /api/search is always null for search results. ArtistThumb kicks off
  // a background /api/artists/[slug] fetch that fills the image from
  // Wikipedia / iTunes album art and caches it in the DB — so the second
  // time this artist appears anywhere, the photo is instant.
  return (
    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6 gap-4">
      {artists.map((a) => (
        <ArtistThumb
          key={a.id}
          slug={a.slug}
          name={a.name}
          initialImage={a.image}
          sizeClass="w-full"
        />
      ))}
    </div>
  );
}

function AlbumGrid({ albums }: { albums: SearchAlbum[] }) {
  if (albums.length === 0) {
    return (
      <div className="card rounded-2xl p-10 text-center text-pearl-400 text-sm">
        No albums match.
      </div>
    );
  }
  return (
    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6 gap-4">
      {albums.map((a) => (
        <Link key={a.id} href={`/albums/${encodeURIComponent(a.id)}`} className="group block">
          <div className="relative aspect-square rounded-xl overflow-hidden bg-ink-800">
            {a.coverUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={a.coverUrl}
                alt={a.title}
                className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.03]"
                referrerPolicy="no-referrer"
              />
            ) : (
              <CoverArt seed={a.title + a.artist} title={a.title} size={200} className="!w-full !h-full" />
            )}
            <div className="absolute inset-0 opacity-0 group-hover:opacity-100 bg-black/30 transition-opacity grid place-items-center">
              <span className="h-11 w-11 rounded-full bg-pearl-50 text-ink-950 grid place-items-center">
                <Play size={16} fill="currentColor" className="translate-x-[1px]" />
              </span>
            </div>
          </div>
          <div className="mt-2 text-[13px] text-pearl-50 truncate group-hover:text-iris-300 transition-colors">
            {a.title}
          </div>
          <div className="text-[11px] text-pearl-400 truncate">
            {a.year ? `${a.year} · ` : ""}
            {a.artist}
          </div>
        </Link>
      ))}
    </div>
  );
}

/**
 * List of lyric matches — each row shows the track cover, title/artist,
 * and the highlighted lyric snippet where the query was found. The
 * server marks the match span with «…» so we can style it in bold
 * without shipping raw HTML.
 */
function LyricMatchList({ matches }: { matches: LyricMatch[] }) {
  const playTrack = usePlayer((s) => s.playTrack);
  const renderSnippet = (s: string) => {
    // Server wrapped the match with « … » — split and bold the middle.
    const parts = s.split(/«|»/);
    return parts.map((p, i) =>
      i % 2 === 1 ? (
        <span key={i} className="text-iris-300 font-medium">{p}</span>
      ) : (
        <span key={i}>{p}</span>
      ),
    );
  };
  return (
    <div className="grid gap-2.5">
      {matches.map((m) => (
        <button
          key={m.song.id}
          onClick={() => playTrack(m.song)}
          className="w-full text-left card rounded-2xl p-3 flex items-center gap-3 hover:bg-white/[0.03] transition-colors"
        >
          <div className="shrink-0 w-14 h-14 rounded-xl overflow-hidden bg-ink-800">
            <CoverArt
              seed={m.song.album + m.song.artist}
              title={m.song.title}
              size={56}
              artworkUrl={m.song.artworkUrl}
              artist={m.song.artist}
              album={m.song.album}
              className="!w-full !h-full"
            />
          </div>
          <div className="flex-1 min-w-0">
            <div className="text-[13.5px] text-pearl-50 truncate">{m.song.title}</div>
            <div className="text-[11.5px] text-pearl-400 truncate">{m.song.artist}</div>
            <div className="mt-1 text-[12px] text-pearl-300 line-clamp-2 leading-snug">
              {renderSnippet(m.snippet)}
            </div>
          </div>
        </button>
      ))}
    </div>
  );
}

/**
 * Editorial vibe tiles — clicking one opens that vibe's track list.
 * Falls back to nothing if the endpoint is empty (fresh install with
 * no seeded rows).
 */
type Vibe = {
  slug: string;
  title: string;
  subtitle: string;
  icon: string;
  gradient: string;
  imageUrl?: string | null;
};

function VibesRow() {
  const [vibes, setVibes] = useState<Vibe[]>([]);
  const router = useRouter();
  useEffect(() => {
    let done = false;
    fetch("/api/vibes")
      .then((r) => (r.ok ? r.json() : null))
      .then((body: { vibes?: Vibe[] } | null) => {
        if (!body || done) return;
        setVibes(body.vibes ?? []);
      })
      .catch(() => {});
    return () => {
      done = true;
    };
  }, []);
  if (vibes.length === 0) return null;
  return (
    <section>
      <SectionHeader title="Moods & vibes" />
      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-3">
        {vibes.map((v) => (
          <button
            key={v.slug}
            onClick={() => router.push(`/vibes/${encodeURIComponent(v.slug)}`)}
            className={cn(
              "relative aspect-[7/4] rounded-2xl overflow-hidden text-left p-4 transition-transform hover:scale-[1.02]",
              "bg-gradient-to-br",
              v.gradient,
            )}
          >
            {v.imageUrl && (
              // Route through our own proxy — hotlinking Unsplash directly
              // from an Iranian ISP frequently times out; the proxy fetches
              // via xray, caches to disk, and serves at ~5 ms afterwards.
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={`/api/image-proxy?u=${encodeURIComponent(v.imageUrl)}`}
                alt=""
                className="absolute inset-0 h-full w-full object-cover"
                referrerPolicy="no-referrer"
                loading="lazy"
                onError={(e) => {
                  // Failed to load — hide the img so the gradient stays visible.
                  (e.currentTarget as HTMLImageElement).style.display = "none";
                }}
              />
            )}
            {/* Dark gradient so the label stays legible over any photo. */}
            <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-black/25 to-transparent pointer-events-none" />
            <div className="relative z-10 text-[15px] font-medium text-white drop-shadow-sm">
              {v.title}
            </div>
            {v.subtitle && (
              <div className="relative z-10 mt-0.5 text-[11px] text-white/85 line-clamp-2 drop-shadow-sm">
                {v.subtitle}
              </div>
            )}
            <div className="absolute inset-0 pointer-events-none grain opacity-20" />
          </button>
        ))}
      </div>
    </section>
  );
}

function DiscoverRows() {
  const [data, setData] = useState<{ recent: Song[]; trending: Song[] } | null>(null);
  const loadTracks = usePlayer((s) => s.loadTracks);
  useEffect(() => {
    let done = false;
    fetch("/api/search/discover", { credentials: "include" })
      .then((r) => (r.ok ? r.json() : null))
      .then((body: { recent: Song[]; trending: Song[] } | null) => {
        if (!body || done) return;
        setData(body);
        // Register both rows with the store so playTrack from the cards
        // has full metadata + the mini-player can resolve their artwork.
        loadTracks([...(body.recent ?? []), ...(body.trending ?? [])]);
      })
      .catch(() => {});
    return () => {
      done = true;
    };
  }, [loadTracks]);

  if (!data) return null;
  const hasRecent = data.recent.length > 0;
  const hasTrending = data.trending.length > 0;
  if (!hasRecent && !hasTrending) return null;

  return (
    <div className="space-y-8">
      {hasRecent && (
        <section>
          <SectionHeader title="Recently played" />
          <DiscoverGrid songs={data.recent} />
        </section>
      )}
      {hasTrending && (
        <section>
          <SectionHeader title="Trending now" />
          <DiscoverGrid songs={data.trending} />
        </section>
      )}
    </div>
  );
}

/**
 * Horizontal-scrolling row of song tiles — same layout language as the
 * home page's carousels. Snap points on each tile give a light "click"
 * as the user drags, and the whole rail lives inside a padded flex so
 * the first / last cards don't butt against the page edges.
 */
function DiscoverGrid({ songs }: { songs: Song[] }) {
  const playTrack = usePlayer((s) => s.playTrack);
  return (
    <div className="-mx-4 sm:-mx-6 px-4 sm:px-6 overflow-x-auto scrollbar-none">
      <div className="flex gap-4 snap-x snap-mandatory pb-1">
        {songs.map((s) => (
          <button
            key={s.id}
            onClick={() => playTrack(s)}
            className="group text-left snap-start shrink-0 w-[150px] sm:w-[168px] rounded-2xl p-2.5 hover:bg-white/[0.04] transition-colors"
          >
            <div className="relative aspect-square rounded-xl overflow-hidden bg-ink-800">
              <CoverArt
                seed={s.album + s.artist}
                title={s.title}
                size={168}
                artworkUrl={s.artworkUrl}
                artist={s.artist}
                album={s.album}
                className="!w-full !h-full"
              />
              <div className="absolute inset-0 opacity-0 group-hover:opacity-100 bg-black/25 transition-opacity grid place-items-center">
                <span className="h-11 w-11 rounded-full bg-pearl-50 text-ink-950 grid place-items-center shadow-accent">
                  <Play size={16} fill="currentColor" className="translate-x-[1px]" />
                </span>
              </div>
            </div>
            <div className="mt-2 text-[13px] text-pearl-50 truncate">{s.title}</div>
            <div className="text-[11px] text-pearl-400 truncate">{s.artist}</div>
          </button>
        ))}
      </div>
    </div>
  );
}

function PlaylistGrid({ playlists }: { playlists: SearchPlaylist[] }) {
  if (playlists.length === 0) {
    return (
      <div className="card rounded-2xl p-10 text-center text-pearl-400 text-sm">
        No playlists match.
      </div>
    );
  }
  return (
    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6 gap-4">
      {playlists.map((p) => (
        <Link key={p.id} href={`/playlists/${encodeURIComponent(p.id)}`} className="group block">
          <div className="relative aspect-square rounded-xl overflow-hidden bg-ink-800">
            {p.coverUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={p.coverUrl}
                alt={p.title}
                className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.03]"
                referrerPolicy="no-referrer"
              />
            ) : (
              <CoverArt seed={p.title + (p.ownerHandle ?? "")} title={p.title} size={200} className="!w-full !h-full" />
            )}
            <div className="absolute inset-0 opacity-0 group-hover:opacity-100 bg-black/30 transition-opacity grid place-items-center">
              <span className="h-11 w-11 rounded-full bg-pearl-50 text-ink-950 grid place-items-center">
                <Play size={16} fill="currentColor" className="translate-x-[1px]" />
              </span>
            </div>
          </div>
          <div className="mt-2 text-[13px] text-pearl-50 truncate group-hover:text-iris-300 transition-colors">
            {p.title}
          </div>
          <div className="text-[11px] text-pearl-400 truncate">
            {p.trackCount} track{p.trackCount === 1 ? "" : "s"}
            {p.ownerHandle ? ` · @${p.ownerHandle}` : ""}
          </div>
        </Link>
      ))}
    </div>
  );
}

function PodcastGrid({ podcasts }: { podcasts: SearchPodcast[] }) {
  if (podcasts.length === 0) {
    return (
      <div className="card rounded-2xl p-10 text-center text-pearl-400 text-sm">
        No podcasts match.
      </div>
    );
  }
  return (
    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6 gap-4">
      {podcasts.map((p) => (
        <Link
          key={p.id}
          href={`/podcasts/${encodeURIComponent(p.id)}`}
          className="group block"
        >
          <div className="relative aspect-square rounded-xl overflow-hidden bg-ink-800">
            {p.artworkUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={p.artworkUrl}
                alt={p.title}
                className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.03]"
                referrerPolicy="no-referrer"
              />
            ) : (
              <CoverArt seed={p.title + p.artist} title={p.title} size={200} className="!w-full !h-full" />
            )}
          </div>
          <div className="mt-2 text-[13px] text-pearl-50 truncate group-hover:text-iris-300 transition-colors">
            {p.title}
          </div>
          <div className="text-[11px] text-pearl-400 truncate">
            {p.artist}
            {p.genre ? ` · ${p.genre}` : ""}
          </div>
        </Link>
      ))}
    </div>
  );
}

function BrowseGrid({ onPick }: { onPick: (term: string) => void }) {
  return (
    <section>
      <SectionHeader title="Browse all" />
      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
        {BROWSE.map(({ term, color }) => (
          <button
            key={term}
            onClick={() => onPick(term)}
            className={cn(
              "relative aspect-[7/4] rounded-2xl overflow-hidden text-left p-4 transition-transform hover:scale-[1.02]",
              "bg-gradient-to-br",
              color,
            )}
          >
            <div className="relative z-10 text-[15px] font-medium text-white capitalize drop-shadow-sm">
              {term}
            </div>
            <div className="absolute inset-0 pointer-events-none grain opacity-30" />
          </button>
        ))}
      </div>
    </section>
  );
}

/**
 * Results grid for the advanced filter. Shows the active filter dimensions as
 * chips, a clear button, and the matching songs (or an empty / loading state).
 */
function FilteredResults({
  songs,
  loading,
  filters,
  onClear,
}: {
  songs: Song[] | null;
  loading: boolean;
  filters: MusicFilters;
  onClear: () => void;
}) {
  const chips = describeFilters(filters);
  return (
    <section className="space-y-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2.5 flex-wrap">
          <h2 className="font-display font-semibold tracking-tight text-pearl-50 text-[22px] leading-tight">
            Filtered songs
          </h2>
          {songs && !loading && (
            <span className="text-[12px] text-pearl-500">
              {songs.length} result{songs.length === 1 ? "" : "s"}
            </span>
          )}
          {loading && (
            <span className="text-[11px] text-pearl-400 flex items-center gap-1.5">
              <span className="h-1.5 w-1.5 rounded-full bg-iris-500 animate-pulse" />
              filtering
            </span>
          )}
        </div>
        <button
          onClick={onClear}
          className="chip hover:bg-white/[0.06] hover:text-pearl-100 inline-flex items-center gap-1"
        >
          <X size={12} /> Clear filters
        </button>
      </div>

      {chips.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {chips.map((c) => (
            <span key={c.dim} className="chip chip-iris">
              {c.label}
            </span>
          ))}
        </div>
      )}

      {loading && !songs ? (
        <div className="grid gap-2.5">
          {Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="card rounded-2xl h-[76px] animate-pulse" />
          ))}
        </div>
      ) : songs && songs.length > 0 ? (
        <div className="grid gap-2.5">
          {songs.map((s, i) => (
            <SongCard key={s.id} song={s} index={i} list={songs} />
          ))}
        </div>
      ) : (
        <div className="card rounded-2xl p-14 text-center">
          <div className="text-[15px] text-pearl-100">No songs match these filters.</div>
          <div className="mt-1.5 text-[13px] text-pearl-400">
            Try widening the year, mood, or country — or add a search term.
          </div>
        </div>
      )}
    </section>
  );
}

/** Human-readable labels for the active filter dimensions (for the chips). */
function describeFilters(f: MusicFilters): { dim: string; label: string }[] {
  const out: { dim: string; label: string }[] = [];
  if (f.lang !== "any")
    out.push({ dim: "lang", label: LANGUAGES.find((x) => x.key === f.lang)?.label ?? f.lang });
  if (f.mood !== "any") {
    const m = MOODS.find((x) => x.key === f.mood);
    out.push({ dim: "mood", label: m ? `${m.emoji} ${m.label}` : f.mood });
  }
  if (f.decade !== "any")
    out.push({ dim: "decade", label: DECADES.find((x) => x.key === f.decade)?.label ?? f.decade });
  if (f.country !== "any")
    out.push({ dim: "country", label: COUNTRIES.find((x) => x.key === f.country)?.label ?? f.country });
  return out;
}

function SectionHeader({ title }: { title: string }) {
  return (
    <div className="mb-3 flex items-baseline justify-between">
      <h2 className="font-display font-semibold tracking-tight text-pearl-50 text-[22px] leading-tight">
        {title}
      </h2>
    </div>
  );
}

function SearchSkeleton() {
  return (
    <div className="space-y-10">
      <section className="grid lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-6">
        <div className="card rounded-2xl h-[220px] animate-pulse" />
        <div className="grid gap-2.5">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="card rounded-2xl h-[80px] animate-pulse" />
          ))}
        </div>
      </section>
      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-4">
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} className="aspect-square rounded-full bg-white/[0.04] animate-pulse" />
        ))}
      </div>
    </div>
  );
}

