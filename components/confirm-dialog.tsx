"use client";

import { useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { AnimatePresence, motion } from "framer-motion";
import { AlertTriangle, Loader2, X } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Generic in-app confirmation dialog. Replaces window.confirm() so destructive
 * flows (delete room, leave, kick, etc.) render in the app's chrome and can
 * show a spinner while the action runs.
 *
 * onConfirm may return a Promise — the dialog stays open with a spinner until
 * it resolves, then auto-closes. If it throws, the dialog stays open so the
 * caller can surface an error via a toast without the modal being gone.
 */

export type ConfirmDialogProps = {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  title: string;
  description?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: "danger" | "default";
  onConfirm: () => void | Promise<void>;
};

export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  tone = "danger",
  onConfirm,
}: ConfirmDialogProps) {
  const [busy, setBusy] = useState(false);

  const handle = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await onConfirm();
      onOpenChange(false);
    } catch {
      // Leave the dialog open — the caller toasts.
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={(v) => !busy && onOpenChange(v)}>
      <Dialog.Portal>
        <AnimatePresence>
          {open && (
            <>
              <Dialog.Overlay asChild forceMount>
                <motion.div
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  className="fixed inset-0 z-50 bg-ink-950/70 backdrop-blur-sm"
                />
              </Dialog.Overlay>
              <div className="fixed inset-0 z-50 grid place-items-center p-4 pointer-events-none">
                <Dialog.Content asChild forceMount>
                  <motion.div
                    initial={{ opacity: 0, y: 12, scale: 0.98 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: 8, scale: 0.98 }}
                    transition={{ type: "spring", stiffness: 320, damping: 28 }}
                    className="relative pointer-events-auto w-full max-w-sm card-elevated rounded-2xl shadow-lg overflow-hidden"
                  >
                    <div className="p-5">
                      <div className="flex items-start gap-3">
                        {tone === "danger" && (
                          <div className="h-9 w-9 shrink-0 grid place-items-center rounded-xl bg-blush-500/12 border border-blush-500/25 text-blush-300">
                            <AlertTriangle size={16} />
                          </div>
                        )}
                        <div className="min-w-0 flex-1">
                          <Dialog.Title className="text-[15px] text-pearl-50 font-medium tracking-tight">
                            {title}
                          </Dialog.Title>
                          {description && (
                            <Dialog.Description className="mt-1 text-[13px] text-pearl-400 leading-relaxed">
                              {description}
                            </Dialog.Description>
                          )}
                        </div>
                        <Dialog.Close asChild>
                          <button
                            aria-label="Close"
                            disabled={busy}
                            className="h-7 w-7 grid place-items-center rounded-lg text-pearl-400 hover:text-pearl-100 hover:bg-white/[0.05] transition-colors disabled:opacity-40"
                          >
                            <X size={13} />
                          </button>
                        </Dialog.Close>
                      </div>

                      <div className="mt-5 flex items-center justify-end gap-2">
                        <Dialog.Close asChild>
                          <button
                            disabled={busy}
                            className="btn btn-ghost text-[12.5px] px-3 py-1.5 disabled:opacity-50"
                          >
                            {cancelLabel}
                          </button>
                        </Dialog.Close>
                        <button
                          onClick={handle}
                          disabled={busy}
                          className={cn(
                            "inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12.5px] font-medium transition-colors border disabled:opacity-60",
                            tone === "danger"
                              ? "bg-blush-500/20 border-blush-500/40 text-blush-100 hover:bg-blush-500/30"
                              : "bg-iris-500/20 border-iris-500/40 text-iris-100 hover:bg-iris-500/30",
                          )}
                        >
                          {busy && <Loader2 size={13} className="animate-spin" />}
                          {confirmLabel}
                        </button>
                      </div>
                    </div>
                  </motion.div>
                </Dialog.Content>
              </div>
            </>
          )}
        </AnimatePresence>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
