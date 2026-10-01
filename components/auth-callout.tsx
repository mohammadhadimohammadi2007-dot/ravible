"use client";

import { AlertCircle, AlertTriangle, Info } from "lucide-react";
import type { AuthMessage } from "@/lib/auth-messages";

/**
 * Colour and icon per tone. Kept as maps so switching a message's tone
 * from "danger" to "warn" in the dictionary flips both automatically —
 * no per-page CSS to keep in sync. Amber ("warn") is used for correct-
 * password-but-unverified and rate limits; iris ("info") for capacity /
 * duplicate-email; blush ("danger") for genuine failures.
 */
const TONES = {
  danger: {
    border: "border-blush-500/30",
    bg: "bg-blush-500/10",
    ink: "text-blush-200",
    ring: "text-blush-400",
    Icon: AlertCircle,
  },
  warn: {
    border: "border-amber-500/30",
    bg: "bg-amber-500/10",
    ink: "text-amber-100",
    ring: "text-amber-300",
    Icon: AlertTriangle,
  },
  info: {
    border: "border-iris-500/30",
    bg: "bg-iris-500/10",
    ink: "text-pearl-100",
    ring: "text-iris-300",
    Icon: Info,
  },
} as const;

export function AuthCallout({
  message,
  action,
}: {
  message: AuthMessage;
  action?: React.ReactNode;
}) {
  const t = TONES[message.tone];
  const Icon = t.Icon;
  return (
    <div
      role={message.tone === "danger" ? "alert" : "status"}
      aria-live="polite"
      className={`rounded-xl border ${t.border} ${t.bg} px-3 py-2.5 flex gap-2.5`}
    >
      <Icon size={15} className={`${t.ring} shrink-0 mt-[1px]`} />
      <div className={`flex-1 space-y-1 text-[12.5px] ${t.ink}`}>
        <div className="font-medium">{message.title}</div>
        <div className="text-pearl-300 leading-relaxed">{message.body}</div>
        {message.hint && (
          <div className="text-pearl-400 leading-relaxed">{message.hint}</div>
        )}
        {action && <div className="pt-0.5">{action}</div>}
      </div>
    </div>
  );
}
