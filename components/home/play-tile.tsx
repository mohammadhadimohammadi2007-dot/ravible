"use client";

import { Play } from "lucide-react";
import { useRouter, usePathname } from "next/navigation";
import { CoverArt } from "@/components/cover-art";
import { usePlayer, useToasts } from "@/lib/store";
import { useSession } from "@/components/session-provider";
import { buildStreamUrl } from "@/lib/stream-url";
import { usePrewarm } from "@/lib/hooks/use-prewarm";
import type { Song } from "@/lib/mock-data";

/**
 * A "Recently liked" row tile. Clicking it plays the track through the same
 * store pipeline every other card uses — first loadTracks so the metadata
 * is available to the audio engine, then playTrack(song), which the engine
 * subscribes to. The shelf prepares the first few tracks in the background.
 *
 * The home page hands us bare DB/seed rows with no audio source, and
 * playTrack refuses to start a song that has neither streamUrl nor
 * previewUrl — so the tile fills in the same live-resolve URL the search
 * and artist cards use. Guests are bounced to /sign-in like SongCard does,
 * since the stream endpoint 401s without a session.
 */
export function PrewarmHomeSongs({ songs }: { songs: Song[] }) {
  usePrewarm(songs.map(song => ({ streamUrl: song.streamUrl ?? buildStreamUrl(song) })));
  return null;
}

export function PlayTile({ song }: { song: Song }) {
  const playTrack = usePlayer((s) => s.playTrack);
  const loadTracks = usePlayer((s) => s.loadTracks);
  const currentId = usePlayer((s) => s.currentId);
  const isPlaying = usePlayer((s) => s.isPlaying);
  const push = useToasts((s) => s.push);
  const { user, waitForSession } = useSession();
  const router = useRouter();
  const pathname = usePathname();
  const active = currentId === song.id && isPlaying;

  return (
    <button
      type="button"
      onClick={async () => {
        // A signed-in listener can tap before the session lookup lands.
        if (!user && !(await waitForSession())) {
          push({ title: "Sign in to keep listening", detail: "Free — takes 10 seconds." });
          router.push(`/sign-in?next=${encodeURIComponent(pathname || "/")}`);
          return;
        }
        const playable: Song = song.streamUrl
          ? song
          : {
              ...song,
              streamUrl: buildStreamUrl(song),
            };
        loadTracks([playable]);
        playTrack(playable);
      }}
      className="w-[140px] sm:w-[160px] shrink-0 snap-start group text-left"
    >
      <div className="relative rounded-xl overflow-hidden">
        <CoverArt
          seed={(song.album ?? "") + song.artist}
          title={song.title}
          size={160}
          rounded="rounded-xl"
          artworkUrl={song.artworkUrl}
          // Without artist/album the CoverArt fallback chain can't reach the
          // iTunes `/api/cover` lookup, so seed songs (no artworkUrl) fell back
          // to a bare letter tile. Passing them lets real album art resolve.
          artist={song.artist}
          album={song.album}
          className="!w-full !h-auto aspect-square"
        />
        <span
          aria-hidden
          style={!active ? ({ "--reveal-off": "scale(0.9)" } as React.CSSProperties) : undefined}
          className={
            "absolute bottom-2 right-2 h-9 w-9 grid place-items-center rounded-full bg-white/95 text-ink-950 shadow-lg " +
            // `reveal` shows the glyph on touch devices (where the whole tile
            // taps to play) and fades it in on hover for mouse users. The old
            // group-hover-only form left touchscreen users with no play cue.
            (active ? "opacity-100 scale-100 transition-all duration-fast" : "reveal")
          }
        >
          <Play size={14} fill="currentColor" />
        </span>
      </div>
      <div className="mt-2 text-[13px] text-pearl-50 truncate leading-tight">
        {song.title}
      </div>
      <div className="text-[11.5px] text-pearl-500 truncate">{song.artist}</div>
    </button>
  );
}
