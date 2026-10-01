"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Bell, CheckCheck, X } from "lucide-react";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { NotificationsList, type FeedItem } from "./notifications-list";
import { markAllNotificationsRead } from "./mark-all-read";

/**
 * Bell-anchored activity popover for wide screens. Opens under the bell in
 * the home top bar, portal-rendered so it floats above the page chrome, and
 * closes on outside-click or Escape (the same contract as `RadioPopover`).
 *
 * Reading is now explicit: opening no longer silently marks anything: the
 * "Mark all as read" control clears the whole bell — stored activity
 * notifications AND unread DMs — so the badge empties in one deliberate tap.
 *
 * Phones never see this — the bell routes them to `/notifications` instead.
 */
export function NotificationsPopover({ onClose }: { onClose: () => void }) {
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [items, setItems] = useState<FeedItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [clearing, setClearing] = useState(false);

  const hasUnread = items.some((i) => i.readAt == null);

  useEffect(() => {
    let cancelled = false;
    api<{ items: FeedItem[] }>("/api/notifications/feed")
      .then((b) => {
        if (cancelled) return;
        setItems(b.items ?? []);
        setLoading(false);
      })
      .catch(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  const markAll = async () => {
    if (clearing || !hasUnread) return;
    setClearing(true);
    // Optimistically flip every row to read; the badge zeroes via the event.
    const now = Date.now();
    setItems((prev) => prev.map((i) => (i.readAt == null ? { ...i, readAt: now } : i)));
    await markAllNotificationsRead();
    setClearing(false);
  };

  if (typeof window === "undefined") return null;

  return createPortal(
    <div className="fixed inset-0 z-[150] flex items-end sm:items-start sm:justify-end pointer-events-none">
      <div
        className="absolute inset-0 pointer-events-auto bg-ink-950/40 backdrop-blur-sm sm:hidden"
        onClick={onClose}
      />
      <div
        ref={menuRef}
        className={cn(
          "pointer-events-auto relative w-full sm:w-[380px] card-elevated",
          "rounded-t-2xl sm:rounded-2xl shadow-lg",
          "sm:m-4 sm:mr-6 max-h-[85dvh] flex flex-col",
        )}
      >
        <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-white/[0.05] shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <Bell size={14} className="text-iris-300 shrink-0" />
            <span className="text-[13px] text-pearl-50 font-medium">Notifications</span>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            {hasUnread && (
              <button
                onClick={markAll}
                disabled={clearing}
                title="Mark all as read"
                className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg text-[11.5px] text-pearl-300 hover:text-pearl-50 hover:bg-white/[0.06] disabled:opacity-50 transition-colors"
              >
                <CheckCheck size={14} />
                Mark all read
              </button>
            )}
            <button
              onClick={onClose}
              aria-label="Close"
              className="h-8 w-8 grid place-items-center rounded-lg text-pearl-400 hover:text-pearl-100 hover:bg-white/[0.06]"
            >
              <X size={14} />
            </button>
          </div>
        </div>

        <div className="overflow-y-auto flex-1">
          <NotificationsList items={items} loading={loading} onNavigate={onClose} />
        </div>

        <div className="border-t border-white/[0.05] p-2 shrink-0">
          <Link
            href="/notifications"
            onClick={onClose}
            className="block text-center text-[12.5px] text-pearl-300 hover:text-pearl-50 py-2 rounded-lg hover:bg-white/[0.04] transition-colors"
          >
            View all notifications
          </Link>
        </div>
      </div>
    </div>,
    document.body,
  );
}
