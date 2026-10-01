"use client";

import { AnimatePresence, motion } from "framer-motion";
import { useToasts } from "@/lib/store";
import {
  AlertCircle,
  Check,
  Music2,
  PlusCircle,
  Sparkles,
  UserPlus,
} from "lucide-react";

const iconFor = (kind?: string) => {
  switch (kind) {
    case "join":
      return <UserPlus size={14} />;
    case "song":
      return <Music2 size={14} />;
    case "queue":
      return <PlusCircle size={14} />;
    case "success":
      return <Check size={14} />;
    case "error":
      return <AlertCircle size={14} />;
    default:
      return <Sparkles size={14} />;
  }
};

const iconClassFor = (kind?: string) => {
  // Error toasts pick up the danger tint so a screen reader-user's
  // sighted teammate can spot the difference at a glance. Everything
  // else stays on the calm accent surface.
  if (kind === "error") {
    return "bg-danger-soft text-danger border border-danger-border";
  }
  return "bg-accent-soft text-accent-hover";
};

export function Toaster() {
  const { toasts, dismiss } = useToasts();
  return (
    // `role="status"` + `aria-live="polite"` turns this stack into an
    // announcer region: any child added here gets read aloud by a screen
    // reader without stealing focus from whatever the user is doing.
    // Polite (not assertive) so it queues behind more critical speech
    // — Ravible toasts are informational, never alarms.
    <div
      role="status"
      aria-live="polite"
      aria-relevant="additions"
      aria-label="Notifications"
      className="fixed top-4 right-4 z-50 flex flex-col gap-2 items-end pointer-events-none"
    >
      <AnimatePresence>
        {toasts.map((t) => (
          <motion.div
            key={t.id}
            layout
            initial={{ opacity: 0, x: 24, scale: 0.96 }}
            animate={{ opacity: 1, x: 0, scale: 1 }}
            exit={{ opacity: 0, x: 24, scale: 0.96 }}
            transition={{ type: "spring", stiffness: 340, damping: 30 }}
            className="pointer-events-auto min-w-[240px] max-w-[360px] card-elevated rounded-xl shadow-lg px-3.5 py-3 flex items-start gap-3 cursor-pointer"
            onClick={() => dismiss(t.id)}
            // Keyboard equivalent for the click-to-dismiss affordance.
            role="button"
            tabIndex={0}
            aria-label={t.detail ? `${t.title}. ${t.detail}. Click to dismiss.` : `${t.title}. Click to dismiss.`}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                dismiss(t.id);
              }
            }}
          >
            <div className={`h-7 w-7 rounded-lg grid place-items-center shrink-0 ${iconClassFor(t.kind)}`} aria-hidden>
              {iconFor(t.kind)}
            </div>
            <div className="min-w-0">
              <div className="text-[13px] text-pearl-50 leading-tight">{t.title}</div>
              {t.detail && (
                <div className="text-[11.5px] text-pearl-400 mt-0.5">
                  {t.detail}
                </div>
              )}
            </div>
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}
