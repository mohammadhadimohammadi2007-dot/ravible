"use client";

import { use, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, usePathname } from "next/navigation";
import { Heart, Play, Radio, ShieldCheck, Users } from "lucide-react";
import { CoverArt } from "@/components/cover-art";
import { SongCard } from "@/components/song-card";
import { usePlayer, useToasts } from "@/lib/store";
import { useSession } from "@/components/session-provider";
import { api, type ApiError } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { useDocumentTitle } from "@/lib/hooks/use-document-title";
import type { Song } from "@/lib/mock-data";
import { buildStreamUrl } from "@/lib/stream-url";

type ArtistProfile = {
  slug: string;
  name: string;
  image: string | null;
  bio: string | null;
  bioUrl: string | null;
  fans: number;
  ravibleFans: number;
  albumCount: number;
  topTracks: {
    id: string;
    title: string;
    album: string;
    artworkUrl: string | null;
    previewUrl: string | null;
    durationSec: number;
    genre: string | null;
  }[];
  albums: {
    id: string;
    title: string;
    coverUrl: string | null;
    year: string | null;
  }[];
  similar: { slug: string; name: string; image: string | null }[];
  source: "itunes" | "wikipedia" | "mixed" | "fallback";
};

export default function ArtistProfilePage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = use(params);
  const { user } = useSession();
  const [data, setData] = useState<ArtistProfile | null>(null);
  const [loading, setLoading] = useState(true);
  // Why the load failed, so the empty state can say something true. A 429 is
  // our own limiter, not the catalogue being down, and telling the visitor to
  // blame iTunes for it sent them retrying against a budget that needed time.
  const [failure, setFailure] = useState<"upstream" | "rate">("upstream");
  const [followed, setFollowed] = useState(false);
  const [followBusy, setFollowBusy] = useState(false);
  const loadTracks = usePlayer((s) => s.loadTracks);
  const push = useToasts((s) => s.push);
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    // Explicit r.ok check + shape guard on the response — the API also
    // hands back JSON on error paths (rate-limited, upstream down), and
    // the old code trusted the body as an ArtistProfile which crashed
    // topTracksToSongs on `.topTracks` being undefined.
    fetch(`/api/artists/${encodeURIComponent(slug)}`, { cache: "no-store" })
      .then(async (r) => {
        if (!r.ok) {
          if (!cancelled) setFailure(r.status === 429 ? "rate" : "upstream");
          return null;
        }
        const body = (await r.json()) as ArtistProfile | { error?: string };
        if (!body || !("name" in body) || !Array.isArray((body as ArtistProfile).topTracks)) {
          return null;
        }
        return body as ArtistProfile;
      })
      .then((profile) => {
        if (cancelled) return;
        setData(profile);
        // Prime the player cache so any "Play" click on a top-track row
        // works even before the SongCard hydrates its own copy.
        if (profile) loadTracks(topTracksToSongs(profile));
      })
      .catch(() => {
        if (!cancelled) setData(null);
      })
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [slug, loadTracks]);

  // Load initial follow state from the server (signed-in users only).
  useEffect(() => {
    if (!user) {
      setFollowed(false);
      return;
    }
    let cancelled = false;
    api<{ artists: { slug: string }[] }>("/api/artists/followed")
      .then((body) => {
        if (cancelled) return;
        setFollowed(body.artists.some((a) => a.slug === slug));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [slug, user]);

  const toggleFollow = useCallback(async () => {
    if (!user) {
      push({ title: "Sign in to follow artists", detail: "Free — takes 10 seconds." });
      router.push(`/sign-in?next=${encodeURIComponent(pathname || "/")}`);
      return;
    }
    if (followBusy) return;
    setFollowBusy(true);
    const wasFollowed = followed;
    // Optimistic flip; roll back on failure.
    setFollowed(!wasFollowed);
    try {
      if (wasFollowed) {
        await api(`/api/artists/${encodeURIComponent(slug)}/follow`, {
          method: "DELETE",
        });
      } else {
        await api(`/api/artists/${encodeURIComponent(slug)}/follow`, {
          method: "POST",
          body: JSON.stringify({ name: data?.name ?? slug }),
        });
        push({ title: `Following ${data?.name ?? slug}`, kind: "song" });
      }
    } catch (e) {
      setFollowed(wasFollowed);
      const err = e as ApiError;
      push({
        title: "Couldn't update follow",
        detail: err.detail ?? err.code,
      });
    } finally {
      setFollowBusy(false);
    }
  }, [user, followed, followBusy, slug, data?.name, router, pathname, push]);

  useDocumentTitle(data?.name ?? null);

  if (loading && !data) return <ArtistSkeleton />;
  if (!data) {
    return (
      <div className="card rounded-2xl p-14 text-center space-y-4">
        <div className="mx-auto h-14 w-14 rounded-2xl grid place-items-center bg-surface-hover border border-line-subtle">
          <Radio size={20} className="text-fg-muted" />
        </div>
        <div>
          <div className="text-body-lg text-fg-strong">
            {failure === "rate" ? "Slow down a moment." : "Couldn't load this artist."}
          </div>
          <div className="mt-1 text-micro text-fg-muted">
            {failure === "rate"
              ? "You have opened a lot of artist pages in the last minute. Give it about a minute and this will load normally."
              : "The upstream catalogue (iTunes / Wikipedia / Deezer) may be temporarily unreachable — try again in a moment, or head back to search."}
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

  return (
    <div className="space-y-10 pb-8">
      <ArtistHero
        data={data}
        followed={followed}
        followBusy={followBusy}
        onToggleFollow={toggleFollow}
      />

      {data.bio && <ArtistBio bio={data.bio} bioUrl={data.bioUrl} />}

      {data.topTracks.length > 0 && (
        <TopTracks songs={topTracksToSongs(data).slice(0, 6)} />
      )}

      {data.albums.length > 0 && (
        <section>
          <SectionHeader eyebrow="Discography" title="Albums" />
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6 gap-4">
            {data.albums.slice(0, 12).map((a) => (
              <Link
                key={a.id}
                href={`/albums/${encodeURIComponent(a.id)}`}
                // Title and year sit in separate elements, so the accessible
                // name ran them together — "Delpoosh - Single2016". Naming the
                // link explicitly puts the pause back in.
                aria-label={a.year ? `${a.title}, ${a.year}` : a.title}
                className="group block"
              >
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
                    <CoverArt seed={a.title} title={a.title} size={200} className="!w-full !h-full" />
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
                {a.year && (
                  <div className="text-[11px] text-pearl-400">{a.year}</div>
                )}
              </Link>
            ))}
          </div>
        </section>
      )}

      {data.similar.length > 0 && (
        <section>
          <SectionHeader eyebrow="Discovery" title="Fans also like" />
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-4">
            {data.similar.slice(0, 6).map((s) => (
              <Link
                key={s.slug}
                href={`/artists/${encodeURIComponent(s.slug)}`}
                className="group text-center"
              >
                <div className="relative mx-auto aspect-square w-full max-w-[160px] rounded-full overflow-hidden bg-ink-800 ring-1 ring-white/[0.06] group-hover:ring-iris-500/40 transition">
                  {s.image ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={s.image}
                      alt={s.name}
                      className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.05]"
                      referrerPolicy="no-referrer"
                    />
                  ) : (
                    <CoverArt seed={s.name} title={s.name} size={160} rounded="rounded-full" className="!w-full !h-full" />
                  )}
                </div>
                <div className="mt-2 text-[13px] text-pearl-50 truncate">{s.name}</div>
                <div className="text-[11px] text-pearl-500">Artist</div>
              </Link>
            ))}
          </div>
        </section>
      )}

      {/* Keyed off whether there is anything to show, not off `source`.
          Gating on source alone printed "no profile" over a page that was
          already listing the artist's tracks, whenever those tracks came
          from our own library rather than from iTunes. */}
      {data.topTracks.length === 0 && data.albums.length === 0 && !data.bio && (
        <div className="card rounded-2xl p-6 text-center text-[13px] text-pearl-400">
          We couldn&apos;t find a rich profile for this artist yet.
        </div>
      )}
    </div>
  );
}

/**
 * Extracted so the rendered list can be handed to each SongCard as `list` —
 * clicking any top track then queues the rest instead of stopping after one.
 */
function TopTracks({ songs }: { songs: Song[] }) {
  return (
    <section>
      <SectionHeader eyebrow="Popular" title="Top songs" />
      {/* One card holding compact rows — the per-row cards made eight
          songs fill two screens on a phone. */}
      <div className="card rounded-2xl p-1.5 sm:p-2 grid gap-0.5">
        {songs.map((song, i) => (
          <div key={song.id} className="min-w-0 w-full">
            <SongCard song={song} index={i} list={songs} compact />
          </div>
        ))}
      </div>
    </section>
  );
}

function topTracksToSongs(data: ArtistProfile): Song[] {
  return data.topTracks.map((t) => {
    return {
      id: t.id,
      title: t.title,
      artist: data.name,
      album: t.album,
      artworkUrl: t.artworkUrl ?? undefined,
      previewUrl: t.previewUrl ?? undefined,
      // Mirror SongCard's `Song`: stream endpoint first, preview as
      // fallback. This is what makes the sign-in gate & like/queue/playlist
      // buttons "just work" — SongCard reads these fields directly.
      streamUrl: buildStreamUrl({ id: t.id, title: t.title, artist: data.name, durationSec: t.durationSec }),
      durationSec: t.durationSec,
      genre: t.genre ?? "",
    };
  });
}

function ArtistBio({ bio, bioUrl }: { bio: string; bioUrl: string | null }) {
  const [expanded, setExpanded] = useState(false);
  const short = bio.length > 320 && !expanded;
  const text = short ? bio.slice(0, 320).trimEnd() + "…" : bio;
  return (
    <section className="card rounded-2xl p-5 sm:p-6">
      <div className="text-[10.5px] uppercase tracking-[0.16em] text-iris-300 mb-2">
        About
      </div>
      <p className="text-[13.5px] text-pearl-200 leading-relaxed whitespace-pre-line">
        {text}
      </p>
      <div className="mt-3 flex items-center gap-4 text-[12px]">
        {bio.length > 320 && (
          <button
            onClick={() => setExpanded((v) => !v)}
            className="text-iris-300 hover:text-iris-200 transition-colors"
          >
            {expanded ? "Show less" : "Read more"}
          </button>
        )}
        {bioUrl && (
          <a
            href={bioUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-pearl-400 hover:text-pearl-100 transition-colors"
          >
            Source · Wikipedia →
          </a>
        )}
      </div>
    </section>
  );
}

function ArtistHero({
  data,
  followed,
  followBusy,
  onToggleFollow,
}: {
  data: ArtistProfile;
  followed: boolean;
  followBusy: boolean;
  onToggleFollow: () => void;
}) {
  const playAll = usePlayer((s) => s.playAll);
  const push = useToasts((s) => s.push);
  const router = useRouter();
  const pathname = usePathname();
  const { user, waitForSession } = useSession();

  const playTop = async () => {
    if (data.topTracks.length === 0) return;
    // Playback also requires sign-in — this mirrors the SongCard gate so
    // guest visitors land on /sign-in instead of hitting the stream with
    // no session, which the tracks/stream endpoint would 401 on anyway.
    if (!user && !(await waitForSession())) {
      push({ title: "Sign in to keep listening", detail: "Free — takes 10 seconds." });
      router.push(`/sign-in?next=${encodeURIComponent(pathname || "/")}`);
      return;
    }
    // playAll, not playTrack(songs[0]): a lone playTrack left the previous
    // queue in place, so "top tracks" carried on into whatever had been
    // queued before instead of this artist's list.
    playAll(topTracksToSongs(data));
    push({ title: `Playing top songs — ${data.name}`, kind: "song" });
  };

  return (
    <header className="relative overflow-hidden rounded-3xl">
      {data.image && (
        <div className="absolute inset-0">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={data.image}
            alt=""
            aria-hidden
            className="h-full w-full object-cover scale-110 blur-2xl opacity-60"
            referrerPolicy="no-referrer"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-ink-950 via-ink-950/85 to-ink-950/50" />
        </div>
      )}
      {!data.image && <div className="absolute inset-0 mesh-glow" />}
      <div className="absolute inset-0 grain opacity-40 pointer-events-none" />

      <div className="relative flex flex-col sm:flex-row items-center sm:items-end gap-6 px-5 sm:px-8 py-8 sm:py-10">
        <div className="relative shrink-0">
          <div className="w-[160px] h-[160px] sm:w-[200px] sm:h-[200px] rounded-2xl overflow-hidden ring-1 ring-white/[0.08] shadow-accent bg-ink-800">
            {data.image ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={data.image} alt={data.name} className="h-full w-full object-cover" referrerPolicy="no-referrer" />
            ) : (
              <CoverArt seed={data.name} title={data.name} size={200} className="!w-full !h-full" />
            )}
          </div>
        </div>

        <div className="flex-1 min-w-0 text-center sm:text-left">
          <div className="text-[10.5px] uppercase tracking-[0.16em] text-iris-300 inline-flex items-center gap-1.5">
            <ShieldCheck size={11} /> Artist
          </div>
          <h1 className="mt-1 font-display font-semibold text-pearl-50 tracking-tight text-[32px] sm:text-[46px] leading-none break-words">
            {data.name}
          </h1>
          <div className="mt-3 flex flex-wrap items-center justify-center sm:justify-start gap-x-4 gap-y-1 text-[12.5px] text-pearl-400">
            {/* "Ravible followers" is the number of *this site's* users
                that follow the artist — read live from artist_follows.
                Hidden at 0: "0 followers" read as "nobody here". It appears
                the moment someone follows. */}
            {data.ravibleFans > 0 && (
              <span className="inline-flex items-center gap-1.5">
                <Users size={12} />
                <span className="text-pearl-100 font-medium">
                  {data.ravibleFans.toLocaleString()}
                </span>
                {data.ravibleFans === 1 ? "follower on Ravible" : "followers on Ravible"}
              </span>
            )}
            {data.fans > 0 && (
              <span>
                <span className="text-pearl-100 font-medium">{data.fans.toLocaleString()}</span>{" "}
                fans on Deezer
              </span>
            )}
            {data.albumCount > 0 && (
              <span>
                {/* 200 is what iTunes will return at most, so a catalogue that
                    large is a floor, not a count — say so rather than state a
                    number we know is short. */}
                <span className="text-pearl-100 font-medium">
                  {data.albumCount >= 200 ? "200+" : data.albumCount}
                </span>{" "}
                {data.albumCount === 1 ? "release" : "releases"}
              </span>
            )}
          </div>

          <div className="mt-5 flex flex-wrap items-center justify-center sm:justify-start gap-2">
            <button
              onClick={playTop}
              disabled={data.topTracks.length === 0}
              className="btn btn-primary text-[12.5px] disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Play size={13} fill="currentColor" />
              Play top songs
            </button>
            <button
              onClick={onToggleFollow}
              disabled={followBusy}
              className={cn(
                "btn text-[12.5px] inline-flex items-center gap-1.5 transition-colors disabled:opacity-60",
                followed
                  ? "bg-blush-500/15 text-blush-300 border border-blush-500/30 hover:bg-blush-500/25"
                  : "btn-ghost",
              )}
            >
              <Heart size={13} fill={followed ? "currentColor" : "none"} />
              {followed ? "Following" : "Follow"}
            </button>
            {/* "Artist radio" lived here as a permanently disabled button.
                Removed until the feature exists — a dead control only
                advertises what the site can't do yet. */}
          </div>
        </div>
      </div>
    </header>
  );
}

function SectionHeader({ eyebrow, title }: { eyebrow: string; title: string }) {
  return (
    <div className="mb-4">
      <div className="text-[10.5px] uppercase tracking-[0.16em] text-iris-300">
        {eyebrow}
      </div>
      <h2 className="mt-1 font-display font-semibold tracking-tight text-pearl-50 text-[24px] leading-tight">
        {title}
      </h2>
    </div>
  );
}

function ArtistSkeleton() {
  return (
    <div className="space-y-10 pb-8">
      <div className="card rounded-3xl h-[280px] animate-pulse" />
      <div>
        <div className="h-6 w-40 rounded bg-white/[0.06] animate-pulse mb-4" />
        <div className="grid gap-2.5">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="card rounded-2xl h-[80px] animate-pulse" />
          ))}
        </div>
      </div>
      <div>
        <div className="h-6 w-32 rounded bg-white/[0.06] animate-pulse mb-4" />
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6 gap-4">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="aspect-square rounded-xl bg-white/[0.04] animate-pulse" />
          ))}
        </div>
      </div>
    </div>
  );
}
