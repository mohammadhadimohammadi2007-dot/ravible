"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";

/**
 * Horizontal shelf row. Touch and trackpad users swipe; mouse users had no
 * way to reach the tiles past the right edge short of shift-scrolling, so
 * the row now carries previous/next buttons on devices with a fine pointer.
 * Each button only shows when there is somewhere to go in that direction.
 */
export function Rail({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [canPrev, setCanPrev] = useState(false);
  const [canNext, setCanNext] = useState(false);

  const update = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    setCanPrev(el.scrollLeft > 4);
    setCanNext(el.scrollLeft + el.clientWidth < el.scrollWidth - 4);
  }, []);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    update();
    el.addEventListener("scroll", update, { passive: true });
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => {
      el.removeEventListener("scroll", update);
      ro.disconnect();
    };
  }, [update]);

  const page = (dir: 1 | -1) => {
    const el = ref.current;
    if (!el) return;
    el.scrollBy({ left: dir * el.clientWidth * 0.85, behavior: "smooth" });
  };

  const btn =
    "hidden [@media(pointer:fine)]:grid absolute top-[calc(50%-24px)] -translate-y-1/2 z-10 h-9 w-9 place-items-center rounded-full bg-ink-950/85 border border-white/[0.1] text-pearl-100 shadow-lg backdrop-blur hover:bg-ink-900 transition";

  return (
    <div className="relative -mx-3 sm:-mx-6 lg:mx-0">
      <div
        ref={ref}
        className="px-3 sm:px-6 lg:px-0 flex gap-3 sm:gap-4 overflow-x-auto snap-x snap-mandatory no-scrollbar pb-1"
      >
        {children}
      </div>
      {canPrev && (
        <button type="button" aria-label="Scroll back" onClick={() => page(-1)} className={btn + " left-1"}>
          <ChevronLeft size={18} />
        </button>
      )}
      {canNext && (
        <button type="button" aria-label="Scroll forward" onClick={() => page(1)} className={btn + " right-1"}>
          <ChevronRight size={18} />
        </button>
      )}
    </div>
  );
}
