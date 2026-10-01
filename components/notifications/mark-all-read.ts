"use client";

import { api } from "@/lib/api-client";

/**
 * Fired on `window` after a successful "mark all as read" so any mounted
 * `NotificationsBell` can zero its badge without a refetch — the popover and
 * the full-page surface both dispatch it, and the bell listens.
 */
export const NOTIFICATIONS_READ_EVENT = "ravible:notifications-read";

/**
 * Clear the whole bell: mark stored activity notifications (follows, playlist
 * follows, releases) read AND flush unread inbound DMs. Best-effort — a failed
 * half still dispatches so the UI reflects what did land, and the next feed
 * fetch reconciles anything that didn't.
 */
export async function markAllNotificationsRead(): Promise<void> {
  await Promise.allSettled([
    api("/api/notifications", { method: "POST" }),
    api("/api/dm/read-all", { method: "POST" }),
  ]);
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(NOTIFICATIONS_READ_EVENT));
  }
}
