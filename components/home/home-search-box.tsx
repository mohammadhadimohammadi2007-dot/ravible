"use client";

import { useRouter } from "next/navigation";
import { KeyboardEvent, useState } from "react";
import { ShortcutHint } from "@/components/layout/shortcut-hint";
import { Mic, Search } from "lucide-react";

/**
 * Home search box — a big, always-visible search field that hands the entered
 * text to /search on submit. The design also shows a mic on the right; we
 * keep it as an affordance that opens /search focused (voice-search is not
 * wired up yet, and quietly punting to the real search field beats a dead
 * icon).
 */
export function HomeSearchBox() {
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
    <div className="relative">
      <div className="flex items-center gap-3 rounded-2xl border border-white/[0.08] bg-white/[0.03] px-4 py-3.5 focus-within:border-iris-500/40 focus-within:ring-1 focus-within:ring-iris-500/25 transition">
        <Search size={16} className="text-pearl-500 shrink-0" />
        <input
          data-search-input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={onKey}
          placeholder="Search songs, artists, playlists, cafés, or rooms…"
          className="flex-1 bg-transparent outline-none text-[14px] text-pearl-50 placeholder:text-pearl-500 min-w-0"
        />
        <button
          type="button"
          onClick={submit}
          aria-label="Search"
          className="h-7 w-7 grid place-items-center rounded-md text-pearl-500 hover:text-pearl-100 hover:bg-white/[0.06] transition-colors shrink-0"
          title="Search"
        >
          <Mic size={14} />
        </button>
        <ShortcutHint className="hidden sm:inline-flex items-center gap-1 h-6 px-1.5 rounded border border-white/[0.08] bg-white/[0.03] text-[11px] text-pearl-500 font-mono" />
      </div>
    </div>
  );
}
