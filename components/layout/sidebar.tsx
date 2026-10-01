"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { AnimatePresence, motion } from "framer-motion";
import {
  Radio,
  Headphones,
  Heart,
  Download,
  Home,
  ListMusic,
  Plus,
  Search,
  Settings,
  User,
  Users,
  X,
} from "lucide-react";
import { Logo } from "@/components/logo";
import { cn } from "@/lib/utils";
import { Avatar } from "@/components/avatar";
import { useSession } from "@/components/session-provider";
import { usePlayer } from "@/lib/store";
import { useEffect, useMemo, useState } from "react";
import { PlaylistNav } from "@/components/layout/playlist-nav";
import { GetAppLink } from "@/components/get-app-link";
import { api } from "@/lib/api-client";
import { getSocket } from "@/lib/socket/client";
import { useFocusTrap } from "@/lib/hooks/use-focus-trap";

/**
 * Places you go. Radio belongs here rather than under Library: it is a
 * destination like Home or Rooms, not something you own a collection of —
 * filing it with "Liked songs" was the odd one out.
 *
 * Rooms took the Radio glyph before, which collided with Radio itself once
 * the two sat in the same list; headphones reads as "listen together".
 */
// Primary nav — the top group with no heading: Home · Rooms · Radio ·
// Chat. Labelled "Rooms" to match the URL, the page heading and the phone
// tab bar — it was "Spaces" here alone (kept at /rooms so
// old links still work). The library collections live in their own
// "Your Music" group below, so there's no separate "Library" entry here.
const NAV: Array<{
  href: string;
  label: string;
  icon: typeof Home;
  kbd?: string;
  match?: (p: string) => boolean;
}> = [
  { href: "/", label: "Home", icon: Home },
  // Search had no entry here — on desktop the only way in was the bar at the
  // top of the page. The S shortcut already pointed at it.
  { href: "/search", label: "Search", icon: Search, kbd: "S" },
  { href: "/rooms", label: "Rooms", icon: Headphones, kbd: "R" },
  { href: "/radio", label: "Radio", icon: Radio },
  { href: "/people", label: "Chat", icon: Users },
];

/** "Your Music" group — the collections you own, top to bottom: liked
 *  tracks, followed artists, then playlists. The live playlist list and
 *  the "Import playlist" action render directly under "Your Playlists". */
const MUSIC = [
  { href: "/library/liked", label: "Liked Songs", icon: Heart },
  { href: "/library/artists", label: "Your Artists", icon: User },
  { href: "/library/playlists", label: "Your Playlists", icon: ListMusic },
];

function SidebarContent({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname();
  const { user, loading: sessionLoading } = useSession();
  const liked = usePlayer((s) => s.liked);
  const likedCount = useMemo(
    () => Object.values(liked).filter(Boolean).length,
    [liked],
  );
  const currentId = usePlayer((s) => s.currentId);
  const radioLive = currentId?.startsWith("radio:") ?? false;

  // Followed-artist count — read from /api/artists/followed and re-fetched
  // whenever the route changes so hitting Follow on a profile updates the
  // sidebar badge without a page reload. Anonymous users see nothing here.
  const [followedCount, setFollowedCount] = useState<number | null>(null);
  useEffect(() => {
    if (!user) {
      setFollowedCount(null);
      return;
    }
    let cancelled = false;
    api<{ artists: unknown[] }>("/api/artists/followed")
      .then((b) => !cancelled && setFollowedCount(b.artists.length))
      .catch(() => !cancelled && setFollowedCount(null));
    return () => {
      cancelled = true;
    };
  }, [user, pathname]);

  // Unread counts. The badge next to People is now the DM count only —
  // this nav item is "your messages", so folding generic notifications
  // into it made the number lie ("6 unread" surfacing even when the
  // inbox was quiet). Notifications are still tracked so a future
  // notifications surface can consume them.
  //
  // Cold-load path: hit both REST endpoints so a fresh tab shows the
  // right number before the socket handshake resolves. Live updates
  // come from `notify:unread`.
  const [unread, setUnread] = useState<{ dm: number; notifications: number }>({
    dm: 0,
    notifications: 0,
  });
  useEffect(() => {
    if (!user) {
      setUnread({ dm: 0, notifications: 0 });
      return;
    }
    let cancelled = false;
    api<{ unreadCount: number }>("/api/notifications")
      .then((b) => !cancelled && setUnread((prev) => ({ ...prev, notifications: b.unreadCount })))
      .catch(() => {});
    api<{ threads: { unread: number }[] }>("/api/dm/threads")
      .then((b) => {
        if (cancelled) return;
        const dm = b.threads.reduce((a, t) => a + (t.unread ?? 0), 0);
        setUnread((prev) => ({ ...prev, dm }));
      })
      .catch(() => {});
    const socket = getSocket();
    if (!socket.connected) socket.connect();
    const onUnread = (p: { dm: number; notifications: number }) => {
      if (!cancelled) setUnread(p);
    };
    socket.on("notify:unread", onUnread);
    return () => {
      cancelled = true;
      socket.off("notify:unread", onUnread);
    };
  }, [user]);
  const peopleUnread = unread.dm;
  return (
    <>
      <div className="px-5 pt-5 pb-3 shrink-0">
        <Link href="/" onClick={onNavigate} className="inline-flex">
          <Logo size={46} />
        </Link>
      </div>

      {/* Everything from the main nav down to the last playlist scrolls as
          ONE column now — the previous split (only playlists scrolled, the
          nav + library above stayed fixed) meant the scrollbar sat on a
          thin strip in the middle of the drawer, which is fiddly to hit on
          phones. Grouping the whole navigable area under one overflow lets
          a thumb-swipe anywhere in the drawer body scroll the list. */}
      <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain">
      <nav className="mt-2 px-3 flex flex-col gap-0.5">
        {NAV.map(({ href: rawHref, label, icon: Icon, kbd, match }) => {
          // "Profile" points at the signed-in user's own public profile page
          // (falls back to /settings for guests, which prompts sign-in).
          const href =
            label === "Profile" && user ? `/profile/${user.handle}` : rawHref;
          const active =
            label === "Profile"
              ? pathname.startsWith("/profile")
              : match
                ? match(pathname)
                : href === "/"
                  ? pathname === "/"
                  : pathname.startsWith(href);
          const badge = href === "/people" && peopleUnread > 0 ? peopleUnread : null;
          // Radio keeps its on-air indicator now that it sits up here — it
          // is the one nav item whose state changes while you are elsewhere.
          const live = href === "/radio" && radioLive;
          return (
            <Link
              key={href}
              href={href}
              onClick={onNavigate}
              className={cn(
                "group flex items-center justify-between px-3 py-2 rounded-lg text-sm transition-colors",
                active
                  ? "bg-white/[0.08] text-pearl-50"
                  : "text-pearl-300 hover:bg-white/[0.05] hover:text-pearl-50",
              )}
            >
              <span className="flex items-center gap-2.5">
                <Icon
                  size={16}
                  className={active ? "text-iris-300" : live ? "text-blush-300" : ""}
                />
                {label}
              </span>
              <span className="flex items-center gap-1.5">
                {live && (
                  <span
                    className="h-1.5 w-1.5 rounded-full bg-blush-400 animate-pulse"
                    title="On air"
                    aria-label="On air"
                  />
                )}
                {badge !== null && (
                  <span className="inline-flex items-center justify-center min-w-[18px] h-[18px] px-1.5 rounded-full bg-blush-500 text-white text-[10px] font-semibold tabular-nums">
                    {badge > 99 ? "99+" : badge}
                  </span>
                )}
                {/* Keyboard hint — only on hover, and titled. Shown all the
                    time, a lone "R" next to one item read as a badge or a
                    rating, not a shortcut. */}
                {kbd && (
                  <span
                    className="kbd opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100 transition-opacity"
                    title={`Shortcut: press ${kbd}`}
                    aria-hidden
                  >
                    {kbd}
                  </span>
                )}
              </span>
            </Link>
          );
        })}
      </nav>

      <div className="mt-4 px-3">
        {/* "Your Music" — the collections you own. The playlist create /
            import actions live on this heading; the live playlist list
            renders directly beneath "Your Playlists". */}
        <div className="flex items-center justify-between px-3 mb-1.5">
          {/* The heading opens the library overview (liked songs, playlists
              and followed artists on one page). */}
          <Link
            href="/library"
            onClick={onNavigate}
            className={cn(
              "text-[10.5px] uppercase tracking-[0.14em] hover:text-pearl-200 transition-colors",
              pathname === "/library" ? "text-iris-300" : "text-pearl-500",
            )}
          >
            Your Music
          </Link>
          {user && (
            <span className="flex items-center gap-0.5">
              <Link
                href="/library/playlists/new"
                onClick={onNavigate}
                title="New playlist"
                aria-label="New playlist"
                className="h-6 w-6 grid place-items-center rounded-md text-pearl-400 hover:text-pearl-50 hover:bg-white/[0.06] transition-colors"
              >
                <Plus size={13} />
              </Link>
            </span>
          )}
        </div>
        <div className="flex flex-col gap-0.5">
          {MUSIC.map(({ href, label, icon: Icon }) => {
            const active = pathname.startsWith(href);
            const count =
              href === "/library/liked"
                ? likedCount
                : href === "/library/artists"
                  ? followedCount
                  : null;
            return (
              <Link
                key={label}
                href={href}
                onClick={onNavigate}
                className={cn(
                  "flex items-center justify-between px-3 py-2 rounded-lg text-sm transition-colors",
                  active
                    ? "bg-white/[0.06] text-pearl-50"
                    : "text-pearl-300 hover:bg-white/[0.04] hover:text-pearl-50",
                )}
              >
                <span className="flex items-center gap-2.5">
                  <Icon size={16} className={active ? "text-iris-300" : ""} />
                  {label}
                </span>
                {count !== null && count > 0 && (
                  <span className="text-[11px] text-pearl-500">{count}</span>
                )}
              </Link>
            );
          })}
        </div>
      </div>

      {/* Playlists continue directly under "Your Playlists" — no gap, no
          second heading — so they read as one scrollable column. */}
      <div className="mt-0.5">
        <PlaylistNav onNavigate={onNavigate} />
      </div>

      {/* "Import playlist" closes the Your Music group — the last action in
          the playlists cluster, sitting directly under the live playlist
          list. Authenticated action only, so it's hidden for guests. */}
      {user && (
        <div className="mt-0.5 px-3">
          <Link
            href="/library/playlists/import"
            onClick={onNavigate}
            className={cn(
              "flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm transition-colors",
              pathname.startsWith("/library/playlists/import")
                ? "bg-white/[0.06] text-pearl-50"
                : "text-pearl-300 hover:bg-white/[0.04] hover:text-pearl-50",
            )}
          >
            <Download
              size={16}
              className={
                pathname.startsWith("/library/playlists/import") ? "text-iris-300" : ""
              }
            />
            Import Playlist
          </Link>
        </div>
      )}
      </div>

      {/* The full-width "New room" button used to live here. Rooms was then
          named three times in one sidebar — the nav item, "Your rooms", and
          this — for a create action the Rooms page already offers. Dropping
          it removes the duplication and gives the list its height back. */}
      <div className="p-3 shrink-0">
        <GetAppLink onNavigate={onNavigate} />
        {user ? (
          <div className="flex items-center gap-3 rounded-xl px-2 py-2 hover:bg-white/[0.04] transition-colors group">
            <Link
              href={`/profile/${user.handle}`}
              onClick={onNavigate}
              className="flex items-center gap-3 min-w-0 flex-1 rounded-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-iris-500/60"
              title="Your profile"
            >
              <Avatar name={user.name} src={user.avatarData} size={34} ring="iris" />
              <div className="min-w-0 flex-1">
                <div className="text-sm text-pearl-50 truncate">{user.name}</div>
                <div className="text-[11.5px] text-pearl-400 truncate">@{user.handle}</div>
              </div>
            </Link>
            <Link
              href="/settings"
              onClick={onNavigate}
              aria-label="Settings"
              title="Settings"
              className="h-8 w-8 grid place-items-center rounded-lg text-pearl-400 hover:text-pearl-50 hover:bg-white/[0.06] transition-colors shrink-0 opacity-60 group-hover:opacity-100"
            >
              <Settings size={15} />
            </Link>
          </div>
        ) : sessionLoading ? (
          // Session lookup still in flight: hold the space empty rather than
          // flash the sign-up button at someone who is signed in.
          <div className="mt-3 h-[66px]" aria-hidden />
        ) : (
          // A real button rather than a "?" avatar and grey text — this is
          // the only account entry in the sidebar, and it read as disabled.
          <div className="mt-3 space-y-2">
            <Link
              href="/sign-up"
              onClick={onNavigate}
              className="btn btn-primary w-full text-[12.5px]"
            >
              Create free account
            </Link>
            <Link
              href="/sign-in"
              onClick={onNavigate}
              className="block text-center text-[12px] text-pearl-400 hover:text-pearl-100 transition-colors"
            >
              Already have one? Sign in
            </Link>
          </div>
        )}
      </div>
    </>
  );
}

export function Sidebar() {
  return (
    <aside
      aria-label="Primary navigation"
      className="app-chrome hidden lg:flex fixed left-4 top-4 bottom-4 w-[232px] flex-col card rounded-2xl shadow-lg overflow-hidden z-30"
    >
      <SidebarContent />
    </aside>
  );
}

export function MobileSidebar({ open, onClose }: { open: boolean; onClose: () => void }) {
  // Focus trap — Tab / Shift-Tab cycles inside the drawer, focus starts
  // on the first tabbable node (the close button, in this layout), and
  // returns to the menu trigger on close.
  const trapRef = useFocusTrap<HTMLDivElement>(open);

  // Escape dismisses the drawer, matching the OS-back gesture on Android
  // and the ARIA authoring practice for modal dialogs. Body scroll is
  // locked while open so background content doesn't drift under the fixed
  // panel — mirrors the NowPlayingSheet's own overflow lock.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [open, onClose]);

  return (
    <AnimatePresence>
      {open && (
        <>
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            // Presentation click-shield: has no semantic role and is
            // excluded from the a11y tree — the dialog's own dismiss
            // button + Escape key are the real close paths.
            role="presentation"
            aria-hidden
            onClick={onClose}
            className="lg:hidden fixed inset-0 z-40 bg-ink-950/70 backdrop-blur-sm"
          />
          <motion.aside
            ref={trapRef}
            initial={{ x: "-100%" }}
            animate={{ x: 0 }}
            exit={{ x: "-100%" }}
            transition={{ type: "spring", stiffness: 320, damping: 32 }}
            role="dialog"
            aria-modal="true"
            aria-label="Menu"
            tabIndex={-1}
            className="app-chrome lg:hidden fixed left-2 top-2 bottom-2 w-[260px] flex flex-col card-elevated rounded-2xl shadow-lg overflow-hidden z-50 focus:outline-none"
          >
            <button
              onClick={onClose}
              className="absolute top-3 right-3 h-10 w-10 grid place-items-center rounded-full text-pearl-400 hover:text-pearl-100 hover:bg-surface-hover transition-colors duration-fast ease-standard"
              aria-label="Close menu"
            >
              <X size={16} />
            </button>
            <SidebarContent onNavigate={onClose} />
          </motion.aside>
        </>
      )}
    </AnimatePresence>
  );
}
