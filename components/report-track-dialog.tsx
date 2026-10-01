"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { Flag, X } from "lucide-react";
import { useState } from "react";
import { api, type ApiError } from "@/lib/api-client";
import { useToasts } from "@/lib/store";

/**
 * Listener-facing "report track problem" dialog.
 *
 * Six enumerated reasons match the server-side allow-list in
 * `app/api/tracks/report/route.ts` — anything else would fail Zod
 * validation and confuse the toast copy. The dialog is deliberately
 * shallow: one radio group, one textarea, one submit. If we grow this
 * later (per-reason follow-up prompts, "which song did you expect"),
 * the extra fields can attach without changing the endpoint contract.
 */
/**
 * English like the rest of the interface — this dialog alone was written in
 * Persian (RTL), so it read as if a different app had opened on top.
 */
const REASONS: { value: string; label: string; desc: string }[] = [
  { value: "wrong_track", label: "Wrong song", desc: "What's playing isn't the song I picked at all." },
  { value: "wrong_version", label: "Wrong version", desc: "A live, remix, cover or sped-up version instead of the original." },
  { value: "wrong_duration", label: "Wrong length", desc: "The length shown doesn't match the actual song." },
  { value: "playback_error", label: "Won't play", desc: "The song doesn't play at all, or cuts out partway." },
  { value: "wrong_metadata", label: "Wrong details", desc: "The title, artist or album is wrong." },
  { value: "other", label: "Something else", desc: "Another problem — describe it below." },
];

export function ReportTrackDialog({
  trackId,
  trackTitle,
  open,
  onOpenChange,
}: {
  trackId: string;
  trackTitle: string;
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  const [reason, setReason] = useState("wrong_track");
  const [message, setMessage] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const push = useToasts((s) => s.push);

  async function submit() {
    if (submitting) return;
    setSubmitting(true);
    try {
      const res = await api<{ ok: true; invalidated: boolean }>("/api/tracks/report", {
        method: "POST",
        body: JSON.stringify({ trackId, reason, message: message.trim() || undefined }),
      });
      push({
        kind: "success",
        title: res.invalidated
          ? "Reported — we'll try a different source next time."
          : "Thanks for the report.",
      });
      setMessage("");
      onOpenChange(false);
    } catch (err) {
      const e = err as ApiError;
      const text =
        e.status === 429
          ? "Too many reports — give it a moment."
          : e.status === 401
            ? "Sign in to report a problem."
            : "Couldn't send the report. Try again.";
      push({ kind: "error", title: text });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[300]" />
        <Dialog.Content
          className="fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 z-[301] w-[92vw] max-w-md rounded-2xl border border-white/[0.09] bg-cosmos-950 p-5 shadow-2xl"
        >
          <div className="flex items-start justify-between">
            <div>
              <Dialog.Title className="text-[15px] font-semibold text-pearl-50">
                Report a problem
              </Dialog.Title>
              <Dialog.Description dir="auto" className="mt-1 text-[12px] text-pearl-400 line-clamp-1">
                “{trackTitle}”
              </Dialog.Description>
            </div>
            <Dialog.Close
              aria-label="Close"
              className="text-pearl-400 hover:text-pearl-100"
            >
              <X size={16} />
            </Dialog.Close>
          </div>

          <div className="mt-4 space-y-2 max-h-[42vh] overflow-y-auto pl-1">
            {REASONS.map((r) => (
              <label
                key={r.value}
                className={
                  "flex gap-3 rounded-xl border px-3 py-2.5 cursor-pointer transition-colors " +
                  (reason === r.value
                    ? "border-iris-500/50 bg-iris-500/10"
                    : "border-white/[0.06] hover:border-white/[0.12]")
                }
              >
                <input
                  type="radio"
                  name="report-reason"
                  value={r.value}
                  checked={reason === r.value}
                  onChange={() => setReason(r.value)}
                  className="mt-1 accent-iris-400"
                />
                <div>
                  <div className="text-[13px] text-pearl-100 font-medium">{r.label}</div>
                  <div className="text-[11.5px] text-pearl-400 mt-0.5">{r.desc}</div>
                </div>
              </label>
            ))}
          </div>

          <label className="block mt-4">
            <span className="text-[11px] uppercase tracking-[0.14em] text-pearl-400">
              Details (optional)
            </span>
            <textarea
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              maxLength={500}
              rows={2}
              placeholder="Anything that would help us fix it…"
              className="mt-1 w-full resize-none rounded-xl border border-white/[0.07] bg-white/[0.03] px-3 py-2 text-[13px] text-pearl-50 placeholder:text-pearl-500 outline-none focus:border-iris-500/40"
            />
            <div className="mt-1 text-right text-[10.5px] text-pearl-500">
              {message.length}/500
            </div>
          </label>

          <div className="mt-2 flex items-center justify-end gap-2">
            <Dialog.Close className="btn btn-ghost text-[12.5px]">Cancel</Dialog.Close>
            <button
              type="button"
              disabled={submitting}
              onClick={submit}
              className="btn btn-primary text-[12.5px] disabled:opacity-60 inline-flex items-center gap-1.5"
            >
              <Flag size={13} />
              Send report
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
