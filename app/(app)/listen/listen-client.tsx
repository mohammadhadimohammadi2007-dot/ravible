"use client";

import { useState } from "react";
import Link from "next/link";
import { Play, Loader2 } from "lucide-react";
import { usePlayer, useUI } from "@/lib/store";
import { CoverArt } from "@/components/cover-art";
import { slugify, splitArtists } from "@/lib/utils";
import type { Song } from "@/lib/mock-data";
import { buildStreamUrl } from "@/lib/stream-url";

/**
 * Landing for a shared song link (`/listen?t=…&a=…`).
 *
 * The share button in the now-playing sheet builds one of these URLs. A friend
 * who opens it lands here on a single, focused "press play" card: cover, title,
 * artist, and one button. Everything needed to play is in the query string, so
 * the link is self-contained — the visitor's app doesn't need the song in its
 * library first.
 *
 * Playback starts on the tap, never on load: browsers block autoplay without a
 * gesture, and a shared link that silently did nothing would read as broken.
 * The tap builds the same Song shape the rest of the app uses (streamUrl points
 * at the resolver keyed on "title artist") and hands it to the player.
 */
export function ListenClient({
  title,
  artist,
  album,
  durationSec,
  artworkUrl,
  previewUrl,
}: {
  title: string;
  artist: string;
  album: string;
  durationSec: number;
  artworkUrl: string;
  previewUrl: string;
}) {
  const playTrack = usePlayer((s) => s.playTrack);
  const openNowPlaying = useUI((s) => s.openNowPlaying);
  const isLoading = usePlayer((s) => s.isLoading);
  const currentId = usePlayer((s) => s.currentId);
  const [started, setStarted] = useState(false);

  if (!title || !artist) {
    return (
      <div className="mx-auto max-w-md py-20 text-center space-y-4">
        <div className="text-body-lg text-fg-strong">This link is incomplete.</div>
        <div className="text-micro text-fg-muted">
          The song details are missing from the link. Try asking for it again.
        </div>
        <Link href="/search" className="btn btn-primary text-micro inline-flex">
          Browse Ravible
        </Link>
      </div>
    );
  }

  const id = `shared:${slugify(title)}-${slugify(artist)}`;
  const song: Song = {
    id,
    title,
    artist,
    album: album || "Single",
    durationSec: durationSec || 0,
    genre: "",
    artworkUrl: artworkUrl || undefined,
    // Full track for signed-in / cached playback; the 30s preview is the
    // engine's fallback so a logged-out friend still hears something.
    previewUrl: previewUrl || undefined,
    streamUrl: buildStreamUrl({ title, artist, durationSec }),
  };

  const isThisPlaying = currentId === id;
  const busy = isThisPlaying && isLoading;

  function play() {
    playTrack(song);
    setStarted(true);
    openNowPlaying();
  }

  return (
    <div className="mx-auto max-w-md pt-6 pb-16">
      <div className="text-[10.5px] uppercase tracking-[0.16em] text-iris-300 text-center">
        Shared with you
      </div>

      <div className="mt-6 mx-auto w-full max-w-[320px]">
        <CoverArt
          fluid
          seed={song.album + song.artist}
          title={song.title}
          size={320}
          rounded="rounded-2xl"
          artworkUrl={song.artworkUrl}
          className="shadow-accent"
        />
      </div>

      <div className="mt-6 text-center">
        <h1 className="font-display font-semibold text-[26px] leading-tight tracking-tight text-pearl-50 break-words">
          {title}
        </h1>
        <div className="mt-1.5 text-[14px] text-pearl-400">
          {splitArtists(artist).map((n, i, arr) => (
            <span key={n + i}>
              {i > 0 && <span className="text-pearl-600">, </span>}
              <Link
                href={`/artists/${encodeURIComponent(slugify(n))}`}
                className="hover:text-pearl-100 hover:underline underline-offset-2 transition-colors"
              >
                {n}
              </Link>
              {i === arr.length - 1 && album ? (
                <>
                  {" "}
                  <span className="text-pearl-500">·</span> {album}
                </>
              ) : null}
            </span>
          ))}
        </div>
      </div>

      <div className="mt-8 flex justify-center">
        <button
          onClick={play}
          className="inline-flex items-center gap-2.5 h-12 pl-4 pr-6 rounded-full bg-pearl-50 text-ink-950 font-semibold text-[15px] hover:scale-[1.03] active:scale-95 transition-transform shadow-accent"
        >
          {busy ? (
            <Loader2 size={20} className="animate-spin" />
          ) : (
            <Play size={20} fill="currentColor" className="translate-x-[1px]" />
          )}
          {started ? "Playing" : "Play this song"}
        </button>
      </div>

      <p className="mt-6 text-center text-[12px] text-pearl-500">
        Streaming on{" "}
        <Link href="/" className="text-pearl-300 hover:underline underline-offset-2">
          Ravible
        </Link>
        {" "}— same room, same song, same second.
      </p>
    </div>
  );
}
