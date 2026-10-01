"use client";

import { useRef, useState } from "react";
import type React from "react";

/**
 * Pointer-based drag-to-reorder for a vertical list. Used by both the
 * desktop queue popover and the mobile now-playing sheet's queue view.
 *
 * The drag handle is a `<button>` that receives its props from
 * `handleProps(id, index)`. On pointerdown it grabs pointer capture, so
 * subsequent move / up events flow to that same element even if the
 * finger drifts over other rows or briefly leaves the list. React reuses
 * the button's DOM node across re-renders (rows are keyed by song id),
 * which keeps the capture alive as the store reorders the queue
 * underneath us.
 *
 * The store is the source of truth: while the pointer is down we call
 * `onMove(from, to)` as the drag crosses row boundaries, and the store's
 * `moveInQueue` re-emits the new list. React re-renders with the new
 * order; because we track the dragged item by id and keep pointer
 * capture on its handle, the gesture continues seamlessly.
 *
 * Visual: only the dragged row rides the finger (via `translateY(dy)`);
 * every other row snaps to its store-reordered spot with a short
 * transition, so the surrounding items appear to slide out of the way
 * as the drag moves past their thresholds.
 */
export function useQueueDrag(onMove: (from: number, to: number) => void) {
  const [state, setState] = useState<{
    id: string;
    startIndex: number;
    currentIndex: number;
    dy: number;
  } | null>(null);
  // Refs so pointer handlers always read the LIVE state, not the closure
  // captured when they were attached. Reading state through a ref makes
  // the handler independent of when React re-renders — the pointer
  // stream is fast enough that missing a state update would produce
  // visible jitter.
  const stateRef = useRef(state);
  stateRef.current = state;
  const startY = useRef(0);
  const rowH = useRef(56);
  const rowRefs = useRef<Record<number, HTMLElement | null>>({});

  const registerRow = (i: number) => (el: HTMLElement | null) => {
    if (el) rowRefs.current[i] = el;
    else delete rowRefs.current[i];
  };

  const onPointerDown = (e: React.PointerEvent, id: string, index: number) => {
    // Only respond to the primary button / touch. Right-clicks and
    // multi-touch pinches shouldn't start a drag.
    if (e.button !== undefined && e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const row = rowRefs.current[index];
    if (row) rowH.current = row.getBoundingClientRect().height || rowH.current;
    startY.current = e.clientY;
    try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch {
      /* older browsers without capture — the drag still works, imperfectly */
    }
    setState({ id, startIndex: index, currentIndex: index, dy: 0 });
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const s = stateRef.current;
    if (!s) return;
    const dy = e.clientY - startY.current;
    const steps = Math.round(dy / rowH.current);
    const listLen = Object.keys(rowRefs.current).length;
    // Steps are always measured RELATIVE to the current resting spot, not
    // the drag's origin — every time we reorder we also shift `startY` by
    // one row height, so `dy` restarts from zero at the new position. Using
    // `startIndex` as the base here would immediately reverse each reorder
    // on the very next pointermove (the previous bug: pick up any row,
    // move it one slot, and the next 1-pixel drift would yank it back to
    // its original spot, corrupting every row it had already passed).
    const nextIndex = Math.max(0, Math.min(listLen - 1, s.currentIndex + steps));
    if (nextIndex !== s.currentIndex) {
      onMove(s.currentIndex, nextIndex);
      startY.current += (nextIndex - s.currentIndex) * rowH.current;
      setState({ ...s, currentIndex: nextIndex, dy: e.clientY - startY.current });
    } else if (dy !== s.dy) {
      setState({ ...s, dy });
    }
  };

  const onPointerUp = (e: React.PointerEvent) => {
    if (!stateRef.current) return;
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {
      /* pointer already released — nothing to undo */
    }
    setState(null);
  };

  const rowOffset = (i: number) => {
    const s = stateRef.current;
    if (!s || i !== s.currentIndex) return 0;
    return s.dy;
  };

  return {
    isDragging: state !== null,
    draggingId: state?.id ?? null,
    registerRow,
    handleProps: (id: string, index: number) => ({
      onPointerDown: (e: React.PointerEvent) => onPointerDown(e, id, index),
      onPointerMove,
      onPointerUp,
      onPointerCancel: onPointerUp,
    }),
    rowOffset,
  };
}
