"use client";

import { useEffect, useMemo, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { AnimatePresence, motion } from "framer-motion";
import { Check, Copy, Link as LinkIcon, X } from "lucide-react";
import { useToasts } from "@/lib/store";

/**
 * Invite Dialog.
 *
 * Simple, focused share sheet: the room's shareable URL, a big Copy button,
 * and (when available) the native Web Share API. Uses navigator.clipboard
 * with a legacy textarea fallback so it works over http:// in dev too.
 */

export function InviteDialog({
  open,
  onOpenChange,
  roomName,
  roomSlug,
  inviteCode,
  visibility,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  roomName: string;
  roomSlug: string;
  /** Non-null only for the host of a non-public room. */
  inviteCode?: string | null;
  visibility?: "public" | "private" | "friends";
}) {
  const push = useToasts((s) => s.push);
  const [copied, setCopied] = useState(false);
  const isPrivate = visibility !== undefined && visibility !== "public";

  // A private room's URL is useless without the invite code — the room id is
  // no longer an access token, so the link has to carry the secret itself.
  const url = useMemo(() => {
    const origin = typeof window === "undefined" ? "" : window.location.origin;
    const suffix = isPrivate && inviteCode ? `?invite=${encodeURIComponent(inviteCode)}` : "";
    return `${origin}/rooms/${roomSlug}${suffix}`;
  }, [roomSlug, inviteCode, isPrivate]);

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1800);
    return () => clearTimeout(t);
  }, [copied]);

  const copy = async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
      } else {
        // Legacy fallback for insecure contexts (e.g. http://localhost dev).
        const ta = document.createElement("textarea");
        ta.value = url;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
      }
      setCopied(true);
      push({ title: "Link copied", detail: "Recipients can paste it into Open a room invite in the Ravible app." });
    } catch {
      push({ title: "Couldn't copy", detail: "Copy the link manually.", kind: "error" });
    }
  };

  const share = async () => {
    if (!navigator.share) return copy();
    try {
      await navigator.share({
        title: `Listen with me — ${roomName}`,
        text: `Join my listening room "${roomName}" on Ravible.`,
        url,
      });
    } catch {
      // User dismissed the share sheet — not an error worth toasting.
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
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
                    className="relative pointer-events-auto w-full max-w-md card-elevated rounded-2xl shadow-lg overflow-hidden"
                  >
                    <div className="p-5">
                      <div className="flex items-start justify-between gap-4">
                        <div>
                          <div className="text-[10.5px] uppercase tracking-[0.16em] text-iris-300">
                            Invite
                          </div>
                          <Dialog.Title className="font-display font-semibold text-[24px] text-pearl-50 leading-tight mt-1.5">
                            Bring the group in.
                          </Dialog.Title>
                          <Dialog.Description className="mt-1 text-[13px] text-pearl-400">
                            Anyone with this link can join <span className="text-pearl-100">{roomName}</span>.
                            {isPrivate && " Treat it like a password — it's the only way in."}
                          </Dialog.Description>
                        </div>
                        <Dialog.Close asChild>
                          <button
                            aria-label="Close"
                            className="h-8 w-8 grid place-items-center rounded-lg text-pearl-400 hover:text-pearl-100 hover:bg-white/[0.05] transition-colors"
                          >
                            <X size={14} />
                          </button>
                        </Dialog.Close>
                      </div>

                      <div className="mt-5 flex items-center gap-2 rounded-xl border border-white/[0.06] bg-white/[0.02] px-3 py-2.5">
                        <LinkIcon size={14} className="text-pearl-400 shrink-0" />
                        <input
                          readOnly
                          value={url}
                          onFocus={(e) => e.currentTarget.select()}
                          className="flex-1 bg-transparent outline-none text-[13px] text-pearl-100 font-mono truncate"
                        />
                        <button
                          onClick={copy}
                          className={
                            "inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-[12px] transition-colors " +
                            (copied
                              ? "bg-mint-500/15 text-mint-300 border border-mint-500/30"
                              : "bg-iris-500/15 text-iris-200 border border-iris-500/30 hover:bg-iris-500/25")
                          }
                        >
                          {copied ? <Check size={13} /> : <Copy size={13} />}
                          {copied ? "Copied" : "Copy"}
                        </button>
                      </div>

                      {typeof navigator !== "undefined" && "share" in navigator && (
                        <button
                          onClick={share}
                          className="mt-3 w-full btn btn-primary text-[13px] py-2"
                        >
                          Share…
                        </button>
                      )}

                      <div className="mt-4 text-[11.5px] text-pearl-500 leading-relaxed">
                        {isPrivate
                          ? "This room is private. Only people you send this link to can open it, and they'll need an account to chat or queue."
                          : "Guests can listen along without an account. To chat or queue a track they'll need to sign in — it's free."}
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
