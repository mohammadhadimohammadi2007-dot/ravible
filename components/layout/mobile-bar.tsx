"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Menu } from "lucide-react";
import { Logo } from "@/components/logo";
import { NotificationsBell } from "@/components/notifications/notifications-bell";

/**
 * Slim top strip on phones. Since the bottom tab bar now owns primary
 * navigation (Home / Search / Rooms / Library / You), this strip is
 * intentionally minimal — a menu button that opens the deeper-catalogue
 * drawer (playlists, followed artists, settings shortcuts) and the brand
 * mark. Nothing else: extra icons here would compete with the tab bar
 * and shrink the content area for no gain.
 *
 * Hidden on the room detail and on auth pages, which use full-viewport
 * layouts.
 */
export function MobileBar({ onOpenMenu }: { onOpenMenu: () => void }) {
  const pathname = usePathname() ?? "/";
  if (pathname.startsWith("/rooms/") && pathname !== "/rooms") return null;
  if (
    pathname.startsWith("/sign-in") ||
    pathname.startsWith("/sign-up") ||
    pathname.startsWith("/reset") ||
    pathname.startsWith("/verify")
  ) {
    return null;
  }

  return (
    <div
      className="lg:hidden fixed top-0 left-0 right-0 z-30 border-b border-line-subtle bg-surface-1 pt-safe"
    >
      <div className="flex items-center justify-between px-3 h-[48px]">
        <button
          onClick={onOpenMenu}
          className="h-10 w-10 grid place-items-center rounded-lg text-fg-muted hover:text-fg hover:bg-surface-hover transition-colors duration-fast ease-standard"
          aria-label="Open menu"
          aria-haspopup="dialog"
        >
          <Menu size={18} aria-hidden />
        </button>
        <Link href="/" aria-label="Home">
          <Logo size={36} />
        </Link>
        {/* Notification bell — on phones this routes to the full-page
            /notifications surface. It also balances the menu button so the
            logo stays optically centred. */}
        <NotificationsBell
          iconSize={18}
          className="h-10 w-10 rounded-lg text-fg-muted hover:text-fg hover:bg-surface-hover transition-colors duration-fast ease-standard"
        />
      </div>
    </div>
  );
}
