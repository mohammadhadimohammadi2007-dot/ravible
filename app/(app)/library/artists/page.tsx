"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Heart, Users } from "lucide-react";
import { CoverArt } from "@/components/cover-art";
import { ArtistThumb } from "@/components/artist-thumb";
import { useSession } from "@/components/session-provider";
import { api, type ApiError } from "@/lib/api-client";
import { SignInGate } from "@/components/sign-in-gate";

type FollowedArtist = {
  slug: string;
  name: string;
  followedAt: string;
};

/**
 * The user's followed-artists shelf. Reads from `/api/artists/followed`
 * (which returns whatever slugs live in the `artist_follows` table for
 * the current user, newest first). Each card links to the artist profile
 * where the full image + bio + top tracks are hydrated on demand.
 *
 * For guests we render a sign-in prompt — same pattern as the liked
 * songs page. For empty libraries we point them at search.
 */
export default function FollowedArtistsPage() {
  const { user, loading: sessionLoading } = useSession();
  const [items, setItems] = useState<FollowedArtist[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (sessionLoading) return;
    if (!user) {
      setItems(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    api<{ artists: FollowedArtist[] }>("/api/artists/followed")
      .then((body) => {
        if (!cancelled) setItems(body.artists);
      })
      .catch((e) => {
        const err = e as ApiError;
        if (!cancelled) setError(err.detail ?? err.code);
      })
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [user, sessionLoading]);

  return (
    <div className="space-y-8 pb-8">
      <header className="relative overflow-hidden rounded-3xl card p-4 sm:p-6 md:p-8">
        <div className="absolute inset-0 mesh-glow opacity-70 pointer-events-none" />
        <div className="relative flex flex-col sm:flex-row items-center sm:items-start gap-4 sm:gap-6">
          <div className="relative shrink-0">
            <div className="w-[120px] h-[120px] sm:w-[160px] sm:h-[160px]">
              <CoverArt
                seed="followed-artists-shelf"
                title="Following"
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
              Followed artists
            </h1>
            <p className="mt-2 text-[13.5px] text-pearl-400 max-w-md">
              {user
                ? "Everyone you follow — new songs and releases surface first."
                : "Sign in to see the artists you follow across devices."}
            </p>
            {items && items.length > 0 && (
              <div className="mt-4 flex flex-wrap items-center justify-center sm:justify-start gap-2 text-[12px] text-pearl-400">
                <span className="chip chip-iris">
                  <Users size={11} />
                  {items.length} {items.length === 1 ? "artist" : "artists"}
                </span>
              </div>
            )}
          </div>
        </div>
      </header>

      {loading ? (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6 gap-4">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="aspect-square rounded-full bg-white/[0.04] animate-pulse" />
          ))}
        </div>
      ) : !user ? (
        <SignInGate
          icon={Heart}
          title="Sign in to see who you follow"
          body="Follows sync to your account, so they show up on every device."
        />
      ) : error ? (
        <div className="card rounded-2xl p-8 text-center text-blush-400 text-sm">
          {error}
        </div>
      ) : !items || items.length === 0 ? (
        <div className="card rounded-2xl p-14 text-center">
          <div className="mx-auto h-14 w-14 rounded-2xl grid place-items-center bg-white/[0.04] border border-white/[0.06]">
            <Heart size={20} className="text-pearl-300" />
          </div>
          <div className="mt-4 text-[16px] text-pearl-50 font-medium">
            No follows yet.
          </div>
          <div className="mt-1.5 text-[13px] text-pearl-400 max-w-sm mx-auto">
            Tap an artist name on any song, then hit Follow — they show up here.
          </div>
          <Link href="/search" className="btn btn-primary mt-5 inline-flex text-[12.5px]">
            Find an artist
          </Link>
        </div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6 gap-4">
          {items.map((a) => (
            <ArtistThumb
              key={a.slug}
              slug={a.slug}
              name={a.name}
              initialImage={null}
              sizeClass="w-full"
            />
          ))}
        </div>
      )}
    </div>
  );
}
