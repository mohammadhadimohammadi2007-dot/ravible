"use client";

import { useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { MobileSidebar, Sidebar } from "./sidebar";
import { MiniPlayer } from "./mini-player";
import { NowPlayingSheet } from "./now-playing-sheet";
import { NowPlayingPanel } from "./now-playing-panel";
import { Toaster } from "./toaster";
import { KeyboardShortcuts } from "./keyboard-shortcuts";
import { MobileBar } from "./mobile-bar";
import { MobileTabBar } from "./mobile-tab-bar";
import { HomeTopBar } from "@/components/home/home-top-bar";
import { usePlayer, useUI } from "@/lib/store";
import { cn } from "@/lib/utils";

/**
 * App layout scaffold. Responsibilities are split by breakpoint:
 *
 *   Desktop (≥ lg): fixed left sidebar, standard vertical scroll, mini-player
 *     floats at bottom-right of the main area.
 *   Mobile (< lg): a slim top bar that only opens the deeper-catalogue
 *     drawer, a bottom tab bar that owns primary navigation, and the
 *     mini-player stacks directly above the tab bar. The old hamburger-only
 *     model made every top-level destination two taps away and put the nav
 *     trigger in the top-left corner — the least thumb-reachable pixel on a
 *     phone. Tabs at the bottom follow every mainstream music app for a
 *     reason: they're one tap, and they're where the hand already is.
 *
 * Padding math on `<main>`:
 *   pt-safe                — leaves room for the status bar / notch
 *   pt-safe + top-bar (44) — mobile top strip when it's rendered
 *   pb-… varies by whether the mini-player is showing and whether the
 *     bottom tab bar is present (mobile only).
 */
export function AppShell({ children }: { children: React.ReactNode }) {
  const [drawerOpen, setDrawerOpen] = useState(false);

  const currentTrack = usePlayer((s) => s.tracks[s.currentId]);
  // Kept in sync with usePlayer.playTrack — either source counts, since the
  // audio engine falls back to the preview if the primary stream fails.
  const hasAudio = !!(currentTrack?.streamUrl || currentTrack?.previewUrl);
  const pathname = usePathname();
  const onRoomPage = !!pathname && pathname.startsWith("/rooms/") && pathname !== "/rooms";
  const playerVisible = hasAudio && !onRoomPage;
  const showTopBar =
    !onRoomPage && !pathname?.startsWith("/search") && !pathname?.startsWith("/people");
  // The side panel is a real column, not an overlay: main content gives up
  // the width instead of being covered by it.
  const panelOpen = useUI((s) => s.panelOpen);
  const openPanel = useUI((s) => s.openPanel);

  // Open the right rail the first time playback actually starts — a
  // rising edge on isPlaying. It does NOT open on page load or when the
  // resume feature merely seats a paused track: only a real play() opens
  // it. After that the user can close it; it won't fight them until the
  // next time playback starts from a stopped state.
  const isPlaying = usePlayer((s) => s.isPlaying);
  const wasPlayingRef = useRef(false);
  useEffect(() => {
    if (isPlaying && !wasPlayingRef.current) openPanel();
    wasPlayingRef.current = isPlaying;
  }, [isPlaying, openPanel]);

  // The right rail is a permanent column on 2xl+ (with a "nothing playing"
  // state). It was xl+ in the original brief, but that squeezed 13" laptops
  // hard once the panel auto-opened on play, so it now waits for 2xl width.
  // It still hides on room pages, where the room itself fills the width.
  const panelVisible = panelOpen && !onRoomPage;

  return (
    <div className="relative min-h-screen overflow-x-hidden">
      {/* Skip link — keyboard users land here first and can jump straight to
          main content, past the sidebar and every icon button. */}
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[100] focus:px-3 focus:py-2 focus:rounded-md focus:bg-surface-3 focus:text-fg-strong focus:shadow-lg"
      >
        Skip to content
      </a>

      <KeyboardShortcuts />
      <Sidebar />
      <MobileBar onOpenMenu={() => setDrawerOpen(true)} />
      <MobileSidebar open={drawerOpen} onClose={() => setDrawerOpen(false)} />

      <main
        id="main-content"
        style={{
          // Mobile: top strip (48 px) + iPhone status-bar / notch safe area.
          // Desktop: sidebar owns its own offset, so 24 px is plenty. Using
          // an inline var here (instead of an arbitrary Tailwind class) so
          // env(safe-area-inset-top) is resolved at layout time.
          // Must equal the mobile header's height + a gap. The header is
          // pt-safe (min 0.75rem) + 48px, so this uses the identical safe
          // expression — env(...,0) here silently dropped the 12px floor and
          // let the bar cover the first line of content.
          paddingTop: "calc(48px + max(0.75rem, env(safe-area-inset-top, 0.75rem)) + 12px)",
        }}
        className={cn(
          "lg:pl-[248px]",
          "lg:!pt-6",
          // Bottom padding, Spotify layout:
          //   • Mobile with player  → tab bar (~64 px inc. safe) at bottom,
          //     mini-player (~72 px) above it with ~30 px air, plus 12 px
          //     content air = ~180 px.
          //   • Mobile no player    → just the tab bar (~64 px inc. safe).
          //   • Desktop with player → ~90 px mini-player + 12 px offset.
          playerVisible
            ? "pb-[180px] sm:pb-[172px] lg:pb-[104px]"
            : "pb-[80px] lg:pb-6",
          // Panel width (340/368) plus its right gutter and a gap. Gated at
          // 2xl to match the rail itself (see NowPlayingPanel) — below that
          // the main column keeps its full width on smaller laptops.
          panelVisible && "2xl:pr-[392px]",
        )}
      >
        <div className="mx-auto max-w-[1400px] px-3 sm:px-6 lg:pl-4 lg:pr-8 min-w-0">
          {/* Desktop search + notification bell on every page. They used to
              live in the home page only, so on any other screen the bell —
              the only way into notifications on desktop — was gone. Skipped
              where the page brings its own: /search has a bigger search box,
              and Chat and a room pin their own full-height layouts. On
              phones the top strip and tab bar already cover both. */}
          {showTopBar && (
            <div className="hidden lg:block mb-6">
              <HomeTopBar />
            </div>
          )}
          {children}
        </div>
      </main>

      <NowPlayingPanel />
      <MiniPlayer />
      <MobileTabBar />
      <NowPlayingSheet />
      <Toaster />
    </div>
  );
}
