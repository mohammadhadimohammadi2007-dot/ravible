"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Smile } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Emoji picker for the chat composer. Unicode-only — the frog-sticker
 * pack was dropped until a licensed art set is in place.
 *
 * Emojis paste as literal Unicode into the draft at the current caret
 * position (see the caller's `insertEmoji`).
 */

// Compact hand-picked Unicode emoji set, grouped so "find the frog" is
// one tap. Short list = fits on one screen without paging.
const EMOJI_CATEGORIES: { label: string; emojis: string[] }[] = [
  {
    label: "Smileys",
    emojis: [
      "😀", "😃", "😄", "😁", "😆", "😅", "🤣", "😂", "🙂", "🙃",
      "😉", "😊", "😇", "🥰", "😍", "😘", "😗", "😙", "😚", "🥲",
      "😋", "😛", "😜", "🤪", "😝", "🤗", "🤭", "🤫", "🤔", "😐",
      "😑", "😶", "😏", "😒", "🙄", "😬", "😴", "🥱", "😪", "🤤",
      "😔", "😌", "😢", "😭", "😤", "😠", "🤯", "😳", "🥵", "🥶",
    ],
  },
  {
    label: "Animals",
    emojis: [
      "🐸", "🐢", "🐍", "🦎", "🐊", "🐬", "🐳", "🐋", "🐟", "🐠",
      "🐡", "🦈", "🐙", "🦐", "🦞", "🐛", "🦋", "🐝", "🐞", "🕷",
      "🦖", "🐉", "🐲", "🦕", "🐦", "🦆", "🦉", "🐧", "🐤", "🐔",
      "🐣", "🦜", "🦩", "🦢", "🐴", "🦄", "🦥", "🦦", "🐨", "🐼",
    ],
  },
  {
    label: "Hearts",
    emojis: [
      "❤️", "🧡", "💛", "💚", "💙", "💜", "🤎", "🖤", "🤍", "💔",
      "❣️", "💕", "💞", "💓", "💗", "💖", "💘", "💝", "💟", "♥️",
      "💯", "💢", "💥", "💫", "💦", "💨", "🕳", "💬", "🗨", "🗯",
    ],
  },
  {
    label: "Music",
    emojis: [
      "🎵", "🎶", "🎼", "🎧", "🎤", "🎸", "🎹", "🥁", "🎷", "🎺",
      "🎻", "🪕", "🪗", "🪘", "📀", "💿", "📻", "🔊", "🔉", "🔈",
      "▶️", "⏸", "⏹", "⏭", "⏮", "⏯", "🔀", "🔁", "🔂", "🔇",
    ],
  },
  {
    label: "Reactions",
    emojis: [
      "👍", "👎", "👏", "🙌", "🫶", "🙏", "🤝", "💪", "✌️", "🤞",
      "🤟", "🤘", "👌", "🤌", "🤏", "🖐", "✋", "👋", "🤚", "🫰",
      "🔥", "✨", "⭐️", "🌟", "🎉", "🎊", "🏆", "🥇", "🥂", "🎁",
    ],
  },
];

export function EmojiStickerPicker({
  onPickEmoji,
}: {
  onPickEmoji: (emoji: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (!rootRef.current) return;
      if (!rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const filtered = useMemo(() => {
    if (!query.trim()) return EMOJI_CATEGORIES;
    const q = query.trim().toLowerCase();
    return EMOJI_CATEGORIES.filter((c) => c.label.toLowerCase().includes(q));
  }, [query]);

  return (
    <div ref={rootRef} className="relative inline-block">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label="Emojis"
        aria-expanded={open}
        className={cn(
          "h-7 w-7 grid place-items-center rounded-full transition-colors",
          open
            ? "bg-iris-500/15 text-iris-200"
            : "text-pearl-400 hover:bg-white/[0.06] hover:text-pearl-100",
        )}
      >
        <Smile size={14} />
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Emojis"
          className="absolute bottom-full mb-2 left-0 z-50 w-[340px] card-elevated rounded-2xl shadow-lg overflow-hidden animate-in fade-in-0 slide-in-from-bottom-2"
        >
          <div className="p-2 border-b border-white/[0.05]">
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search categories…"
              className="w-full bg-white/[0.03] border border-white/[0.06] rounded-full px-3 py-1 text-[11.5px] text-pearl-100 placeholder:text-pearl-500 outline-none focus:border-iris-500/40"
            />
          </div>
          <div className="max-h-[300px] overflow-y-auto p-3 space-y-3">
            {filtered.length === 0 ? (
              <div className="py-6 text-center text-[12px] text-pearl-500">
                Nothing matches “{query}”.
              </div>
            ) : (
              filtered.map((c) => (
                <section key={c.label}>
                  <div className="text-[11px] uppercase tracking-[0.14em] text-pearl-500 mb-1.5">
                    {c.label}
                  </div>
                  <div className="grid grid-cols-10 gap-0.5">
                    {c.emojis.map((e, i) => (
                      <button
                        key={`${c.label}-${i}-${e}`}
                        type="button"
                        onClick={() => {
                          onPickEmoji(e);
                          setOpen(false);
                        }}
                        className="h-7 w-7 grid place-items-center rounded-md hover:bg-white/[0.06] text-[16px] leading-none"
                      >
                        {e}
                      </button>
                    ))}
                  </div>
                </section>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}
