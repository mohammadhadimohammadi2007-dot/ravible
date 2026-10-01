"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Headphones,
  Home,
  Library,
  MessageCircle,
  Search,
  User as UserIcon,
} from "lucide-react";
import { useSession } from "@/components/session-provider";
import { Avatar } from "@/components/avatar";
import { api } from "@/lib/api-client";
import { getSocket } from "@/lib/socket/client";
import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";

/**
 * Bottom tab bar for phones. Replaces the hamburger + drawer as the primary
 * navigation on <lg — every major music app (Spotify, Apple Music, YouTube
 * Music, Tidal) puts the top five destinations here so they sit under the
 * user's thumb. The drawer stays available for the deeper catalogue
 * (playlists, followed artists) but is no longer the default entry point.
 *
 * The bar is fixed to the bottom, respects the iOS home indicator via
 * `.pb-safe`, and disappears above `lg` where the persistent sidebar takes
 * over. It also floats above the mini-player, which repositions itself
 * upward so nothing gets covered.
 */

type Tab = {
  href: string;
  label: string;
  icon: React.ComponentType<{ size?: number; className?: string }>;
  match?: (pathname: string) => boolean;
};

// Order the user asked for reads right→left in Persian, which maps to
// left→right in the app's LTR layout as: Search · Rooms · Chat · Library ·
// Profile. Home leads the row: without it the only way back to the home
// feed on a phone was the logo in the top strip. Profile is rendered specially after this array (it needs the
// session avatar), so it sits at the right edge — the thumb-friendly spot
// for a right-handed reader who is holding the phone one-handed.
const TABS: Tab[] = [
  { href: "/", label: "Home", icon: Home, match: (p) => p === "/" },
  { href: "/search", label: "Search", icon: Search },
  { href: "/rooms", label: "Rooms", icon: Headphones },
  { href: "/people", label: "Chat", icon: MessageCircle, match: (p) => p.startsWith("/people") },
  { href: "/library", label: "Library", icon: Library, match: (p) => p.startsWith("/library") },
];

export function MobileTabBar() {
  const pathname = usePathname() ?? "/";
  const { user } = useSession();

  // Unread DM badge on the Chat tab — cold-loaded from the REST endpoint
  // and then kept live via the `notify:unread` socket event, mirroring the
  // sidebar's badge. Guests always see zero.
  const [chatUnread, setChatUnread] = useState(0);
  useEffect(() => {
    if (!user) {
      setChatUnread(0);
      return;
    }
    let cancelled = false;
    api<{ threads: { unread: number }[] }>("/api/dm/threads")
      .then((b) => {
        if (cancelled) return;
        setChatUnread(b.threads.reduce((a, t) => a + (t.unread ?? 0), 0));
      })
      .catch(() => {});
    const socket = getSocket();
    if (!socket.connected) socket.connect();
    const onUnread = (p: { dm: number }) => {
      if (!cancelled) setChatUnread(p.dm);
    };
    socket.on("notify:unread", onUnread);
    return () => {
      cancelled = true;
      socket.off("notify:unread", onUnread);
    };
  }, [user]);

  // Hide inside the room detail — the room UI takes the whole viewport
  // and its own controls own playback + queue. Also hide on auth pages,
  // which use their own dedicated layout.
  if (pathname.startsWith("/rooms/") && pathname !== "/rooms") return null;
  if (
    pathname.startsWith("/sign-in") ||
    pathname.startsWith("/sign-up") ||
    pathname.startsWith("/reset") ||
    pathname.startsWith("/verify")
  ) {
    return null;
  }

  const youHref = user ? `/profile/${encodeURIComponent(user.handle)}` : "/sign-in";
  const youActive =
    pathname.startsWith("/settings") ||
    (user ? pathname === youHref : pathname.startsWith("/sign-in"));

  return (
    <nav
      aria-label="Primary"
      className="app-chrome lg:hidden fixed inset-x-0 bottom-0 z-40"
    >
      {/* Edge-to-edge, and the coloured bar reaches the very bottom. The
          safe-area padding lives HERE, inside the background — the bug was
          putting it on the <nav> instead: that pushed this coloured div up and
          left a transparent strip below it, so the bar never touched the
          screen edge. Now the bar fills to the bottom and the icons still
          clear the iOS home indicator via this padding. */}
      <div
        className="border-t border-line-subtle bg-surface-1 shadow-lg rounded-t-2xl"
        style={{ paddingBottom: "max(0.375rem, env(safe-area-inset-bottom, 0.375rem))" }}
      >
        <div className="mx-auto max-w-[640px]">
          <ul className="grid grid-cols-6 items-stretch">
            {TABS.map(({ href, label, icon: Icon, match }) => {
              const active = match ? match(pathname) : pathname.startsWith(href);
              const badge = href === "/people" && chatUnread > 0 ? chatUnread : null;
              return (
                <li key={href} className="min-w-0">
                  <Link
                    href={href}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "relative flex flex-col items-center justify-center gap-1 py-2.5 min-h-[54px] transition-colors duration-fast ease-standard",
                      active ? "text-accent-hover" : "text-fg-muted hover:text-fg",
                    )}
                  >
                    <span className="relative">
                      <Icon size={20} />
                      {badge !== null && (
                        <span className="absolute -top-1 -right-2 inline-flex items-center justify-center min-w-[16px] h-[16px] px-1 rounded-full bg-blush-500 text-white text-[9.5px] font-semibold tabular-nums">
                          {badge > 99 ? "99+" : badge}
                        </span>
                      )}
                    </span>
                    <span className="text-[10.5px] leading-none tracking-[0.02em]">
                      {label}
                    </span>
                  </Link>
                </li>
              );
            })}
            {/* Profile sits at the right edge — the user asked for the order
                to read right→left as Profile · Library · Chat · Rooms ·
                Search, so in LTR the "You" cell is last and lands under a
                right-handed thumb. */}
            <li className="min-w-0">
              <Link
                href={youHref}
                aria-current={youActive ? "page" : undefined}
                className={cn(
                  "flex flex-col items-center justify-center gap-1 py-2.5 min-h-[54px] transition-colors duration-fast ease-standard",
                  youActive ? "text-accent-hover" : "text-fg-muted hover:text-fg",
                )}
              >
                {user ? (
                  <Avatar
                    name={user.name}
                    src={user.avatarData}
                    size={22}
                    ring={youActive ? "iris" : undefined}
                  />
                ) : (
                  <UserIcon size={20} />
                )}
                <span className="text-[10.5px] leading-none tracking-[0.02em]">
                  {user ? "You" : "Sign in"}
                </span>
              </Link>
            </li>
          </ul>
        </div>
      </div>
    </nav>
  );
}
