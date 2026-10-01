"use client";

import { useEffect, useRef } from "react";

/**
 * Modal focus management.
 *
 * When `active` becomes true, this hook:
 *   1. Remembers whatever element had focus before the modal opened.
 *   2. Moves focus to the first tabbable node inside the returned ref
 *      (skipping the wrapper itself so screen readers announce the
 *      dialog title / first control rather than a plain container).
 *   3. Intercepts Tab / Shift-Tab so focus cycles inside the container
 *      instead of bleeding onto the (aria-hidden) page underneath.
 *
 * When `active` becomes false, focus is restored to the element the
 * modal was launched from — so keyboard users pick up right where they
 * left off. This is the piece missing from a hand-rolled `role="dialog"`,
 * and the reason mainstream libraries reach for a helper here.
 *
 * Use it inside any component that renders a modal / drawer / sheet:
 *
 *   const ref = useFocusTrap<HTMLDivElement>(isOpen);
 *   return <div ref={ref} role="dialog" aria-modal="true">…</div>;
 */
export function useFocusTrap<T extends HTMLElement>(active: boolean) {
  const containerRef = useRef<T | null>(null);
  const returnRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!active) return;
    // Snapshot the element to hand focus back to on close. Some triggers
    // are inside portals (e.g. Radix menus) — we only care that it's an
    // HTMLElement with `focus()`.
    const prev = document.activeElement as HTMLElement | null;
    returnRef.current = prev && typeof prev.focus === "function" ? prev : null;

    // Wait for the DOM to settle so Radix / framer-motion animations have
    // mounted their nodes before we query for tabbables.
    const t = window.requestAnimationFrame(() => {
      const focusables = getFocusables(containerRef.current);
      if (focusables.length > 0) focusables[0].focus();
      else containerRef.current?.focus();
    });

    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      const focusables = getFocusables(containerRef.current);
      if (focusables.length === 0) {
        e.preventDefault();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const activeEl = document.activeElement as HTMLElement | null;

      if (!e.shiftKey && activeEl === last) {
        e.preventDefault();
        first.focus();
      } else if (e.shiftKey && activeEl === first) {
        e.preventDefault();
        last.focus();
      } else if (activeEl && !containerRef.current?.contains(activeEl)) {
        // Focus somehow escaped — pull it back to the nearest edge.
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      }
    };

    document.addEventListener("keydown", onKey);
    return () => {
      window.cancelAnimationFrame(t);
      document.removeEventListener("keydown", onKey);
      // Restore focus. Use a microtask so React finishes tearing down
      // the modal first — otherwise we'd try to focus an unmounted node.
      queueMicrotask(() => {
        if (returnRef.current && document.contains(returnRef.current)) {
          returnRef.current.focus();
        }
      });
    };
  }, [active]);

  return containerRef;
}

/**
 * All tabbable descendants of the container, in document order.
 * Excludes elements hidden by `display:none`, `visibility:hidden`,
 * `disabled`, or `tabindex="-1"`. Matches the WICG focus-visible list.
 */
function getFocusables(root: HTMLElement | null): HTMLElement[] {
  if (!root) return [];
  const selector = [
    "a[href]",
    "area[href]",
    "button:not([disabled])",
    "input:not([disabled]):not([type=hidden])",
    "select:not([disabled])",
    "textarea:not([disabled])",
    "iframe",
    "audio[controls]",
    "video[controls]",
    "[contenteditable]:not([contenteditable=false])",
    '[tabindex]:not([tabindex="-1"])',
  ].join(",");
  const list = Array.from(root.querySelectorAll<HTMLElement>(selector));
  return list.filter((el) => {
    if (el.hasAttribute("disabled")) return false;
    if (el.getAttribute("aria-hidden") === "true") return false;
    // Cheap visibility check — skip nodes that aren't rendered.
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") return false;
    // Zero-size elements (Radix's screen-reader-only helpers) aren't
    // tabbable in practice.
    if (el.offsetWidth === 0 && el.offsetHeight === 0 && el.getClientRects().length === 0) {
      return false;
    }
    return true;
  });
}
