"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Bell } from "lucide-react";
import { api } from "@/lib/api-client";
import { getSocket } from "@/lib/socket/client";
import { useSession } from "@/components/session-provider";
import { cn } from "@/lib/utils";
import { NotificationsPopover } from "./notifications-popover";
import { NOTIFICATIONS_READ_EVENT } from "./mark-all-read";

/**
 * The bell that heads the app: unread badge, and a click that adapts to the
 * viewport. On a wide screen it drops the `NotificationsPopover` open in
 * place so you never leave the page; on a phone — where a floating panel
 * would be cramped — it routes to the full-page `/notifications` surface.
 *
 * The badge sums unread activity (follows / playlist follows) and unread
 * DMs, matching what the popover shows. It cold-loads from
 * `/api/notifications/feed` and then tracks the live `notify:unread` socket
 * event so it stays honest without polling.
 *
 * `className` styles the button so each host (home top bar vs. the slim
 * mobile bar) can size it to fit; `iconSize` matches the surrounding icons.
 */
export function NotificationsBell({
  className,
  iconSize = 18,
}: {
  className?: string;
  iconSize?: number;
}) {
  const { user } = useSession();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [counts, setCounts] = useState<{ activity: number; dm: number }>({
    activity: 0,
    dm: 0,
  });
  const unread = counts.activity + counts.dm;

  useEffect(() => {
    if (!user) {
      setCounts({ activity: 0, dm: 0 });
      return;
    }
    let cancelled = false;
    api<{ unreadActivity: number; unreadMessages: number }>("/api/notifications/feed")
      .then((b) => {
        if (cancelled) return;
        setCounts({ activity: b.unreadActivity ?? 0, dm: b.unreadMessages ?? 0 });
      })
      .catch(() => {});

    const socket = getSocket();
    if (!socket.connected) socket.connect();
    const onUnread = (p: { dm: number; notifications: number }) => {
      if (!cancelled) setCounts({ activity: p.notifications ?? 0, dm: p.dm ?? 0 });
    };
    socket.on("notify:unread", onUnread);

    // "Mark all as read" fired from the popover or the /notifications page →
    // empty the badge immediately, wherever this bell is mounted.
    const onCleared = () => !cancelled && setCounts({ activity: 0, dm: 0 });
    window.addEventListener(NOTIFICATIONS_READ_EVENT, onCleared);

    return () => {
      cancelled = true;
      socket.off("notify:unread", onUnread);
      window.removeEventListener(NOTIFICATIONS_READ_EVENT, onCleared);
    };
  }, [user]);

  const handleClick = () => {
    const isPhone =
      typeof window !== "undefined" &&
      window.matchMedia?.("(max-width: 639px)").matches;
    if (isPhone) {
      router.push("/notifications");
      return;
    }
    setOpen((v) => !v);
  };

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        aria-label={unread > 0 ? `Notifications, ${unread} unread` : "Notifications"}
        aria-haspopup="dialog"
        aria-expanded={open}
        title="Notifications"
        className={cn("relative grid place-items-center", className)}
      >
        <Bell size={iconSize} />
        {unread > 0 && (
          <span className="absolute -top-0.5 -right-0.5 inline-flex items-center justify-center min-w-[17px] h-[17px] px-1 rounded-full bg-blush-500 text-white text-[9.5px] font-semibold tabular-nums ring-2 ring-ink-950">
            {unread > 99 ? "99+" : unread}
          </span>
        )}
      </button>
      {open && <NotificationsPopover onClose={() => setOpen(false)} />}
    </>
  );
}
