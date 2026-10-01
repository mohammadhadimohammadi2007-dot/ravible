"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Camera, Loader2, Trash2, X } from "lucide-react";
import { api, type ApiError } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { PlaylistCover } from "@/components/playlist-cover";

const MAX_EDGE = 512;
const JPEG_QUALITY = 0.82;

type Visibility = "private" | "unlisted" | "public";

/**
 * Edit dialog for an existing playlist. Owner-only affordance; call site
 * is responsible for gating on ownership. The dialog is a bottom sheet
 * on mobile and a centered modal on desktop (same shape as
 * CreatePlaylistDialog) so it feels consistent.
 *
 * `onSaved` fires with the patch so the caller can splat it into local
 * state and re-render without a round-trip.
 */
export function EditPlaylistDialog({
  open,
  onClose,
  playlist,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  playlist: {
    id: string;
    name: string;
    description: string;
    coverData: string | null;
    coverSeed: string;
    visibility: Visibility;
  };
  onSaved: (patch: {
    name: string;
    description: string;
    coverData: string | null;
    visibility: Visibility;
  }) => void;
}) {
  const [name, setName] = useState(playlist.name);
  const [description, setDescription] = useState(playlist.description);
  const [visibility, setVisibility] = useState<Visibility>(playlist.visibility);
  // coverData `undefined` = unchanged, `null` = user hit "Remove", string = new upload.
  const [coverData, setCoverData] = useState<string | null | undefined>(undefined);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setName(playlist.name);
      setDescription(playlist.description);
      setVisibility(playlist.visibility);
      setCoverData(undefined);
      setError(null);
    }
  }, [open, playlist.name, playlist.description, playlist.visibility]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [open, onClose]);

  async function onPickCover(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const dataUrl = await resizeCover(file);
      setCoverData(dataUrl);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (saving || !name.trim()) return;
    setSaving(true);
    setError(null);
    // Only send fields the user actually changed. That way "Save" on a
    // rename doesn't quietly re-upload the 40 KB cover data URL.
    const body: Record<string, unknown> = {};
    if (name.trim() !== playlist.name) body.name = name.trim();
    if (description !== playlist.description) body.description = description;
    if (visibility !== playlist.visibility) body.visibility = visibility;
    if (coverData !== undefined) body.coverData = coverData;

    if (Object.keys(body).length === 0) {
      // Nothing changed → just close.
      setSaving(false);
      onClose();
      return;
    }

    try {
      await api(`/api/playlists/${playlist.id}`, {
        method: "PATCH",
        body: JSON.stringify(body),
      });
      onSaved({
        name: name.trim(),
        description,
        coverData: coverData === undefined ? playlist.coverData : coverData,
        visibility,
      });
      onClose();
    } catch (err) {
      const e = err as ApiError;
      setError(e.detail ?? e.code);
    } finally {
      setSaving(false);
    }
  }

  if (!open || typeof window === "undefined") return null;

  // Preview cover: what the user is seeing right now, factoring in any
  // pending change.
  const previewData = coverData === undefined ? playlist.coverData : coverData;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-[200] flex items-end sm:items-center justify-center sm:px-4"
    >
      <div className="absolute inset-0 bg-ink-950/85 backdrop-blur-md" onClick={onClose} />
      <div className="relative w-full sm:max-w-md card-elevated rounded-t-2xl sm:rounded-2xl shadow-lg p-5 sm:p-6 max-h-[90dvh] overflow-y-auto">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-[15px] text-pearl-50 font-medium">Edit playlist</h3>
          <button
            onClick={onClose}
            aria-label="Close"
            className="h-8 w-8 grid place-items-center rounded-lg text-pearl-400 hover:text-pearl-100 hover:bg-white/[0.06]"
          >
            <X size={15} />
          </button>
        </div>

        <form onSubmit={submit} className="space-y-4">
          <div className="flex flex-col sm:flex-row items-center sm:items-start gap-4">
            <button
              type="button"
              onClick={() => inputRef.current?.click()}
              className="relative shrink-0 group"
              aria-label="Change cover"
            >
              <PlaylistCover
                seed={name || playlist.coverSeed}
                dataUrl={previewData}
                size={112}
                rounded="rounded-xl"
              />
              <div className="absolute inset-0 rounded-xl bg-ink-950/60 opacity-0 group-hover:opacity-100 sm:transition-opacity grid place-items-center pointer-events-none">
                <Camera size={16} className="text-pearl-100" />
              </div>
            </button>
            <input
              ref={inputRef}
              type="file"
              accept="image/*"
              onChange={onPickCover}
              className="hidden"
            />
            <div className="w-full sm:flex-1 min-w-0 space-y-3">
              <div>
                <label className="text-[10.5px] uppercase tracking-[0.14em] text-pearl-400">Name</label>
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  maxLength={120}
                  className="mt-1.5 w-full rounded-xl border border-white/[0.07] bg-white/[0.02] px-3 py-2.5 text-[14px] text-pearl-50 outline-none focus:border-iris-500/40"
                  placeholder="Playlist name"
                />
              </div>
              {previewData && (
                <button
                  type="button"
                  onClick={() => setCoverData(null)}
                  className="text-[11px] text-blush-300 hover:text-blush-200 inline-flex items-center gap-1"
                >
                  <Trash2 size={11} /> Remove cover
                </button>
              )}
            </div>
          </div>

          <div>
            <label className="text-[10.5px] uppercase tracking-[0.14em] text-pearl-400">Description</label>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              maxLength={2000}
              rows={2}
              placeholder="Optional"
              className="mt-1.5 w-full rounded-xl border border-white/[0.07] bg-white/[0.02] px-3 py-2 text-[13px] text-pearl-100 outline-none focus:border-iris-500/40 resize-none"
            />
          </div>

          <div>
            <label className="text-[10.5px] uppercase tracking-[0.14em] text-pearl-400">Visibility</label>
            <div className="mt-2 grid grid-cols-3 gap-2">
              {(["private", "unlisted", "public"] as const).map((v) => (
                <button
                  key={v}
                  type="button"
                  onClick={() => setVisibility(v)}
                  className={cn(
                    "rounded-xl border px-3 py-2.5 text-left transition-colors",
                    visibility === v
                      ? "border-iris-500/40 bg-iris-500/[0.08] text-pearl-50"
                      : "border-white/[0.06] text-pearl-300 hover:border-white/[0.12]",
                  )}
                >
                  <div className="text-[12.5px] capitalize">{v}</div>
                  <div className="text-[10.5px] text-pearl-500 mt-0.5 leading-tight">
                    {v === "private" && "Only you"}
                    {v === "unlisted" && "Anyone with link"}
                    {v === "public" && "In your profile"}
                  </div>
                </button>
              ))}
            </div>
          </div>

          {error && <div className="text-[12px] text-blush-400">{error}</div>}

          <div className="flex items-center justify-end gap-2 pt-1 border-t border-white/[0.05]">
            <button type="button" onClick={onClose} className="btn btn-ghost text-[12.5px]">
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || !name.trim()}
              className="btn btn-primary text-[12.5px] disabled:opacity-60 inline-flex items-center gap-2"
            >
              {saving && <Loader2 size={13} className="animate-spin" />}
              {saving ? "Saving…" : "Save changes"}
            </button>
          </div>
        </form>
      </div>
    </div>,
    document.body,
  );
}

async function resizeCover(file: File): Promise<string> {
  if (!/^image\//.test(file.type)) throw new Error("Please pick an image file.");
  const bitmap =
    "createImageBitmap" in window
      ? await createImageBitmap(file)
      : await new Promise<HTMLImageElement>((resolve, reject) => {
          const r = new FileReader();
          r.onerror = () => reject(new Error("Read failed"));
          r.onload = () => {
            const img = new Image();
            img.onload = () => resolve(img);
            img.onerror = () => reject(new Error("Decode failed"));
            img.src = r.result as string;
          };
          r.readAsDataURL(file);
        });
  const w = "width" in bitmap ? bitmap.width : (bitmap as HTMLImageElement).naturalWidth;
  const h = "height" in bitmap ? bitmap.height : (bitmap as HTMLImageElement).naturalHeight;
  const edge = Math.min(w, h);
  const sx = (w - edge) / 2;
  const sy = (h - edge) / 2;
  const canvas = document.createElement("canvas");
  canvas.width = MAX_EDGE;
  canvas.height = MAX_EDGE;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D unavailable");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bitmap as CanvasImageSource, sx, sy, edge, edge, 0, 0, MAX_EDGE, MAX_EDGE);
  const dataUrl = canvas.toDataURL("image/jpeg", JPEG_QUALITY);
  if ("close" in bitmap) (bitmap as ImageBitmap).close();
  return dataUrl;
}
