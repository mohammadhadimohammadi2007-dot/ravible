"use client";

import { useRouter } from "next/navigation";
import { KeyboardEvent, useState } from "react";
import { ShortcutHint } from "@/components/layout/shortcut-hint";
import { Search } from "lucide-react";
import { NotificationsBell } from "@/components/notifications/notifications-bell";

/**
 * Home top bar — the strip that heads the home page: a wide search field and,
 * on desktop, the notification bell. It replaces the old standalone
 * `<HomeSearchBox>` that sat further down the page; the search moved up here
 * per the design brief.
 *
 * No account chip lives here. The signed-in user (or the "Sign in" prompt) is
 * shown once, in the sidebar's persistent account footer on desktop and the
 * bottom tab bar's "You" cell on mobile — this strip used to repeat it, so
 * desktop showed the same account in two places at once.
 *
 * The search behaves exactly like the old box — Enter (or the icon) hands the
 * text to `/search`. The bell is `<NotificationsBell>`: it drops an activity
 * popover on wide screens and routes to the full-page `/notifications` surface
 * on phones, carrying the unread badge on both.
 */
export function HomeTopBar() {
  const router = useRouter();
  const [q, setQ] = useState("");

  const submit = () => {
    const t = q.trim();
    router.push(t ? `/search?q=${encodeURIComponent(t)}` : "/search");
  };

  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") {
      e.preventDefault();
      submit();
    }
  };

  return (
    <div className="flex items-center gap-2.5 sm:gap-4">
      {/* Search — takes the remaining width, capped so it doesn't sprawl on
          ultra-wide screens. */}
      <div className="relative flex-1 min-w-0">
        <div className="flex items-center gap-3 rounded-2xl border border-white/[0.08] bg-white/[0.03] px-4 py-3 focus-within:border-iris-500/40 focus-within:ring-1 focus-within:ring-iris-500/25 transition">
          <Search size={16} className="text-pearl-500 shrink-0" />
          <input
            data-search-input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={onKey}
            placeholder="Search for songs, artists, playlists, or rooms…"
            aria-label="Search"
            className="flex-1 bg-transparent outline-none text-[14px] text-pearl-50 placeholder:text-pearl-500 min-w-0"
          />
          <ShortcutHint className="hidden sm:inline-flex items-center gap-1 h-6 px-1.5 rounded border border-white/[0.08] bg-white/[0.03] text-[11px] text-pearl-500 font-mono" />
        </div>
      </div>

      {/* Notification bell — DESKTOP-ONLY (lg+), gated to exactly where the
          slim MobileBar disappears. On phones and tablets the bell already
          lives in the MobileBar, so rendering it here too gave the home header
          two bells. On mobile this strip is just search. The wrapper owns the
          visibility so the bell keeps its own `grid` centering. */}
      <div className="hidden lg:block shrink-0">
        <NotificationsBell
          iconSize={18}
          className="h-11 w-11 rounded-full border border-white/[0.08] bg-white/[0.03] text-pearl-300 hover:text-pearl-50 hover:bg-white/[0.06] transition-colors"
        />
      </div>
    </div>
  );
}
