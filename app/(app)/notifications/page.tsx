"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Bell, CheckCheck } from "lucide-react";
import { api } from "@/lib/api-client";
import { useSession } from "@/components/session-provider";
import {
  NotificationsList,
  type FeedItem,
} from "@/components/notifications/notifications-list";
import { markAllNotificationsRead } from "@/components/notifications/mark-all-read";

/**
 * Full-page activity feed. This is the surface the bell routes to on phones
 * (where a floating popover would be cramped), and it doubles as the
 * "View all" destination from the desktop popover. Same list renderer as the
 * popover — only the framing differs.
 *
 * Reading is explicit here too: the "Mark all as read" button clears the whole
 * bell (activity + unread DMs); merely viewing the page changes nothing.
 */
export default function NotificationsPage() {
  const { user, loading: sessionLoading } = useSession();
  const [items, setItems] = useState<FeedItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [clearing, setClearing] = useState(false);

  const hasUnread = items.some((i) => i.readAt == null);

  useEffect(() => {
    if (!user) {
      if (!sessionLoading) setLoading(false);
      return;
    }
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
  }, [user, sessionLoading]);

  const markAll = async () => {
    if (clearing || !hasUnread) return;
    setClearing(true);
    const now = Date.now();
    setItems((prev) => prev.map((i) => (i.readAt == null ? { ...i, readAt: now } : i)));
    await markAllNotificationsRead();
    setClearing(false);
  };

  return (
    <div className="space-y-6 pb-8 max-w-2xl">
      <header className="space-y-1.5">
        <div className="flex items-start justify-between gap-3">
          <div className="space-y-1.5">
            <div className="text-[10.5px] uppercase tracking-[0.16em] text-iris-300 flex items-center gap-1.5">
              <Bell size={11} /> Your activity
            </div>
            <h1 className="font-display font-semibold tracking-tight text-pearl-50 text-[32px] sm:text-[38px] leading-tight">
              Notifications.
            </h1>
          </div>
          {user && hasUnread && (
            <button
              onClick={markAll}
              disabled={clearing}
              title="Mark all as read"
              className="mt-1 inline-flex items-center gap-1.5 h-9 px-3 rounded-full border border-white/[0.08] bg-white/[0.03] text-[12px] text-pearl-200 hover:text-pearl-50 hover:bg-white/[0.06] disabled:opacity-50 transition-colors shrink-0"
            >
              <CheckCheck size={14} />
              Mark all read
            </button>
          )}
        </div>
        <p className="text-[13.5px] text-pearl-400 max-w-lg">
          New follows, messages, and fresh releases from the artists you follow.
        </p>
      </header>

      {!user && !sessionLoading ? (
        <div className="rounded-2xl border border-white/[0.08] bg-white/[0.03] px-6 py-12 text-center">
          <div className="mx-auto h-12 w-12 rounded-full bg-white/[0.05] grid place-items-center text-pearl-500 mb-3">
            <Bell size={20} />
          </div>
          <div className="text-[14px] text-pearl-100 font-medium">
            Sign in to see your notifications
          </div>
          <p className="text-[12.5px] text-pearl-500 mt-1 mb-4">
            Follows, messages and new releases all land here.
          </p>
          <Link href="/sign-in" className="btn btn-primary text-[12.5px]">
            Sign in
          </Link>
        </div>
      ) : (
        <div className="rounded-2xl border border-white/[0.06] bg-white/[0.02] overflow-hidden">
          <NotificationsList items={items} loading={loading || sessionLoading} />
        </div>
      )}
    </div>
  );
}
