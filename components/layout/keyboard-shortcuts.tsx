"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/**
 * The shortcuts the sidebar advertises.
 *
 * The `S` and `R` badges have been sitting next to Search and Rooms for a
 * while with nothing behind them — the UI promised a shortcut that no handler
 * ever listened for. This is that handler, and the badges are now the truth.
 *
 * Kept deliberately small. Single letters are cheap to press by accident, so:
 *
 *   • anything typed into a field, a textarea or a contenteditable is left
 *     alone — otherwise "s" in the search box would navigate away mid-word;
 *   • any modifier means the key belongs to the browser or the OS
 *     (⌘S, Ctrl+R) and is not ours to take;
 *   • an open dialog or sheet swallows them, so a shortcut can't fire behind
 *     something modal.
 */
const ROUTES: Record<string, string> = {
  s: "/search",
  r: "/rooms",
};

function isTypingTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

export function KeyboardShortcuts() {
  const router = useRouter();

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Ctrl+K / ⌘K — the search boxes have advertised it all along, but
      // nothing listened. Focus the search field on this page if there is
      // one, otherwise go to /search. Works from inside a field too, as the
      // convention expects.
      if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") {
        if (document.querySelector('[role="dialog"], [aria-modal="true"]')) return;
        e.preventDefault();
        const field = document.querySelector<HTMLInputElement>("[data-search-input]");
        if (field && field.offsetParent !== null) {
          field.focus();
          field.select();
        } else {
          router.push("/search");
        }
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.defaultPrevented) return;
      if (isTypingTarget(e.target)) return;
      if (document.querySelector('[role="dialog"], [aria-modal="true"]')) return;

      const href = ROUTES[e.key.toLowerCase()];
      if (!href) return;
      e.preventDefault();
      router.push(href);
    };

    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [router]);

  return null;
}
