"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { api, type ApiError } from "@/lib/api-client";
import { useSession } from "@/components/session-provider";
import { cn } from "@/lib/utils";
import { PlaylistCover } from "@/components/playlist-cover";

type PlaylistSummary = {
  id: string;
  name: string;
  coverData: string | null;
  coverSeed: string;
  trackCount: number;
  ownerHandle?: string;
  isOwner?: boolean;
  followed?: boolean;
};

/**
 * The current user's playlists, rendered as a plain list.
 *
 * This used to carry its own "Playlists" heading, its own new/import
 * buttons and an "All playlists" row above the playlists it was already
 * showing. The sidebar now owns the heading and the actions, so the three
 * stacked section headers collapsed into one and the redundant row is gone.
 *
 * Hidden entirely for logged-out visitors — playlists are an authenticated
 * feature. Reload is triggered by pathname changes (post-create/import the
 * dialog pushes to /playlists/[id], which changes the pathname).
 */
export function PlaylistNav({ onNavigate }: { onNavigate?: () => void }) {
  const { user, loading } = useSession();
  const pathname = usePathname();
  const [items, setItems] = useState<PlaylistSummary[] | null>(null);

  const refresh = useCallback(async () => {
    if (!user) {
      setItems(null);
      return;
    }
    try {
      const res = await api<{ playlists: PlaylistSummary[] }>("/api/playlists");
      setItems(res.playlists);
    } catch (err) {
      const e = err as ApiError;
      if (e.status !== 401) console.warn("[playlist-nav] fetch failed", e);
      setItems([]);
    }
  }, [user]);

  useEffect(() => {
    if (loading) return;
    refresh();
  }, [loading, refresh, pathname]);

  // Show all playlists — empty ones are still valid entries. Scroll comes
  // from the outer `overflow-y-auto` container in sidebar.tsx.
  const list = items ?? [];

  if (!user) return null;

  return (
    <div className="px-3">
      {list.length > 0 && (
        <div className="flex flex-col gap-0.5">
          {list.map((p) => {
            const href = `/playlists/${p.id}`;
            const active = pathname === href;
            return (
              <Link
                key={p.id}
                href={href}
                onClick={onNavigate}
                className={cn(
                  "group flex items-center gap-2.5 px-2 py-1.5 rounded-lg transition-colors",
                  active
                    ? "bg-white/[0.08] text-pearl-50"
                    : "text-pearl-300 hover:bg-white/[0.05] hover:text-pearl-50",
                )}
              >
                <PlaylistCover
                  seed={p.coverSeed}
                  dataUrl={p.coverData}
                  name={p.name}
                  size={26}
                  rounded="rounded-md"
                />
                {/* Track counts used to sit here. In a nav they are noise —
                    the number never changes which playlist you click — and
                    dropping them lets long names use the full width. */}
                <span className="min-w-0 flex-1 truncate text-[13px]">{p.name}</span>
              </Link>
            );
          })}
        </div>
      )}
    </div>
  );
}
