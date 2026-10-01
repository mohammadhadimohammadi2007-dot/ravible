"use client";

import Link from "next/link";
import { Headphones, Radio, Users, Lock } from "lucide-react";
import { CoverArt } from "@/components/cover-art";
import { WaveRibbon } from "@/components/wave-ribbon";

export type ApiRoom = {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  genre: string;
  coverSeed: string | null;
  visibility: "public" | "private" | "friends";
  ownerHandle?: string;
  ownerName?: string;
  memberCount: number;
  nowPlayingTitle?: string | null;
  nowPlayingArtist?: string | null;
  isPlaying?: boolean;
};

export function RoomCard({ room, featured = false }: { room: ApiRoom; featured?: boolean }) {
  const coverSeed = room.coverSeed ?? room.name;
  const hasNowPlaying = !!(room.nowPlayingTitle && room.nowPlayingArtist);

  return (
    <div className="group relative card rounded-2xl overflow-hidden shadow-lg hover:border-iris-500/25 transition-colors">
      {featured && (
        <div className="absolute inset-x-0 -top-px h-[1.5px] bg-gradient-to-r from-transparent via-iris-500 to-transparent opacity-70" />
      )}
      <Link href={`/rooms/${room.slug}`} className="block p-4">
        <div className="flex items-start gap-4">
          <div className="relative">
            <CoverArt seed={coverSeed} title={room.name} size={96} rounded="rounded-xl" />
            {room.isPlaying && (
              <span className="absolute -bottom-2 -right-2 chip chip-live shadow-lg">
                <span className="h-1.5 w-1.5 rounded-full bg-mint-500 animate-pulse" />
                Live
              </span>
            )}
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 text-[10.5px] uppercase tracking-[0.14em] text-pearl-500">
              <Radio size={11} />
              {room.genre}
              {room.visibility !== "public" && (
                <>
                  <span className="text-pearl-500">·</span>
                  <Lock size={10} />
                  {room.visibility}
                </>
              )}
            </div>
            <div className="mt-1 text-[17px] leading-snug text-pearl-50 font-medium tracking-tight truncate">
              {room.name}
            </div>
            {room.description && (
              <div className="mt-0.5 text-[12.5px] text-pearl-400 truncate">{room.description}</div>
            )}

            {hasNowPlaying ? (
              <div className="mt-3 text-[11.5px] text-pearl-500 flex items-center gap-1.5 min-w-0">
                <span className="text-pearl-300 shrink-0">Now playing</span>
                <span className="text-pearl-100 truncate">{room.nowPlayingTitle}</span>
                <span className="text-pearl-500 shrink-0">— {room.nowPlayingArtist}</span>
              </div>
            ) : (
              <div className="mt-3 text-[11.5px] text-pearl-500">Nothing queued yet — walk in and start something.</div>
            )}
          </div>
        </div>

        <div className="mt-4 flex items-center gap-3">
          {/* Only animates while the room is actually playing — a moving
              waveform over "Nothing queued yet" told the visitor otherwise. */}
          <WaveRibbon
            seed={room.id + (room.nowPlayingTitle ?? room.name)}
            bars={44}
            height={22}
            active={!!room.isPlaying}
            className={"flex-1" + (room.isPlaying ? "" : " opacity-40")}
          />
        </div>

        <div className="mt-4 flex items-center justify-between">
          <div className="flex items-center gap-2 text-[11.5px] text-pearl-400">
            <Users size={12} />
            <span className="text-pearl-100 font-medium">{room.memberCount}</span>
            {room.memberCount === 1 ? "member" : "members"}
            {room.ownerHandle && (
              <>
                <span className="text-pearl-500">·</span>
                <span className="truncate">hosted by @{room.ownerHandle}</span>
              </>
            )}
          </div>

          <span className="inline-flex items-center gap-1.5 rounded-lg bg-iris-500/12 border border-iris-500/25 text-iris-300 text-[12px] px-3 py-1.5 group-hover:bg-iris-500/20 transition-colors">
            <Headphones size={13} />
            Join
          </span>
        </div>
      </Link>
    </div>
  );
}
