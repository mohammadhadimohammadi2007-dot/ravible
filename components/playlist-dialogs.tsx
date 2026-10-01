"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { Camera, Download, Loader2, X } from "lucide-react";
import { api, type ApiError } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { PlaylistCover } from "@/components/playlist-cover";

const MAX_EDGE = 512;
const JPEG_QUALITY = 0.82;

/* ─── Dialog shell ─────────────────────────────────────────────────── */

function DialogShell({
  open,
  onClose,
  title,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return;
    // Lock body scroll while the sheet/modal is up so scrolling inside the
    // dialog on mobile doesn't drag the page underneath.
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, [open]);

  if (!open || typeof window === "undefined") return null;

  // Portalled into document.body so the sheet always paints above every
  // sticky header / mobile bar / open popover regardless of ancestor
  // stacking contexts. `z-[200]` sits above the AddToPlaylistButton
  // popover (z-100) so opening a dialog from that popover doesn't leave
  // the popover overlaid on top.
  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-[200] flex items-end sm:items-center justify-center sm:px-4"
    >
      <div className="absolute inset-0 bg-ink-950/85 backdrop-blur-md" onClick={onClose} />
      {/* Bottom-sheet on mobile (full width, rounded top, slides up), centered
          modal on desktop. `max-h-[90dvh] overflow-y-auto` keeps long content
          scrollable inside the sheet without pushing the page. */}
      <div className="relative w-full sm:max-w-md card-elevated rounded-t-2xl sm:rounded-2xl shadow-lg p-5 sm:p-6 max-h-[90dvh] overflow-y-auto">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-[15px] text-pearl-50 font-medium">{title}</h3>
          <button
            onClick={onClose}
            aria-label="Close"
            className="h-8 w-8 grid place-items-center rounded-lg text-pearl-400 hover:text-pearl-100 hover:bg-white/[0.06] transition-colors"
          >
            <X size={15} />
          </button>
        </div>
        {children}
      </div>
    </div>,
    document.body,
  );
}

/* ─── Create dialog ────────────────────────────────────────────────── */

export function CreatePlaylistDialog({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated?: (id: string) => void;
}) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [visibility, setVisibility] = useState<"private" | "unlisted" | "public">("private");
  const [coverData, setCoverData] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setName("");
      setDescription("");
      setVisibility("private");
      setCoverData(null);
      setError(null);
    }
  }, [open]);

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
    try {
      const res = await api<{ playlist: { id: string } }>("/api/playlists", {
        method: "POST",
        body: JSON.stringify({
          name: name.trim(),
          description: description.trim(),
          visibility,
          coverData,
        }),
      });
      onCreated?.(res.playlist.id);
      onClose();
      router.push(`/playlists/${res.playlist.id}`);
      router.refresh();
    } catch (err) {
      const e = err as ApiError;
      setError(e.detail ?? e.code);
    } finally {
      setSaving(false);
    }
  }

  return (
    <DialogShell open={open} onClose={onClose} title="New playlist">
      <form onSubmit={submit} className="space-y-4">
        {/* Stacked layout on mobile (cover above name), side-by-side from sm
            up. The cramped side-by-side on a phone was pushing the name
            input to ~120 px wide, which is what looked broken in the report. */}
        <div className="flex flex-col sm:flex-row items-center sm:items-start gap-4">
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            className="relative shrink-0 group"
            aria-label="Change cover"
          >
            <PlaylistCover
              seed={name || "playlist"}
              dataUrl={coverData}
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
                autoFocus
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={120}
                className="mt-1.5 w-full rounded-xl border border-white/[0.07] bg-white/[0.02] px-3 py-2.5 text-[14px] text-pearl-50 outline-none focus:border-iris-500/40"
                placeholder="My playlist"
              />
            </div>
          </div>
        </div>

        <div>
          <label className="text-[10.5px] uppercase tracking-[0.14em] text-pearl-400">Description</label>
          <textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            maxLength={2000}
            rows={2}
            className="mt-1.5 w-full rounded-xl border border-white/[0.07] bg-white/[0.02] px-3 py-2 text-[13px] text-pearl-100 outline-none focus:border-iris-500/40 resize-none"
            placeholder="Optional"
          />
        </div>

        <div>
          <label className="text-[10.5px] uppercase tracking-[0.14em] text-pearl-400">Visibility</label>
          <div className="mt-2 grid grid-cols-3 gap-1.5">
            {(["private", "unlisted", "public"] as const).map((v) => (
              <button
                key={v}
                type="button"
                onClick={() => setVisibility(v)}
                className={cn(
                  "rounded-lg border px-2.5 py-1.5 text-[12px] capitalize transition-colors",
                  visibility === v
                    ? "border-iris-500/40 bg-iris-500/[0.08] text-pearl-50"
                    : "border-white/[0.06] text-pearl-300 hover:border-white/[0.12]",
                )}
              >
                {v}
              </button>
            ))}
          </div>
        </div>

        {error && <div className="text-[12px] text-blush-400">{error}</div>}

        <div className="flex items-center justify-end gap-2 pt-1">
          <button type="button" onClick={onClose} className="btn btn-ghost text-[12.5px]">
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving || !name.trim()}
            className="btn btn-primary text-[12.5px] disabled:opacity-60"
          >
            {saving ? "Creating…" : "Create"}
          </button>
        </div>
      </form>
    </DialogShell>
  );
}

/* ─── Import dialog ────────────────────────────────────────────────── */

export function ImportPlaylistDialog({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const router = useRouter();
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ imported: number; requested: number; playlistId: string } | null>(null);

  useEffect(() => {
    if (open) {
      setUrl("");
      setError(null);
      setResult(null);
    }
  }, [open]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy || !url.trim()) return;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const res = await api<{ playlistId: string; imported: number; requested: number }>(
        "/api/playlists/import",
        {
          method: "POST",
          body: JSON.stringify({ source: "spotify", url: url.trim() }),
        },
      );
      setResult(res);
    } catch (err) {
      const e = err as ApiError;
      setError(e.detail ?? e.code);
    } finally {
      setBusy(false);
    }
  }

  return (
    <DialogShell open={open} onClose={onClose} title="Import from Spotify">
      {result ? (
        <div className="space-y-4">
          <p className="text-[13px] text-pearl-200">
            Imported <span className="text-pearl-50 font-medium">{result.imported}</span> of{" "}
            <span className="text-pearl-100">{result.requested}</span> tracks.
          </p>
          <div className="flex justify-end gap-2">
            <button onClick={onClose} className="btn btn-ghost text-[12.5px]">Close</button>
            <button
              onClick={() => {
                onClose();
                router.push(`/playlists/${result.playlistId}`);
                router.refresh();
              }}
              className="btn btn-primary text-[12.5px]"
            >
              Open playlist
            </button>
          </div>
        </div>
      ) : (
        <form onSubmit={submit} className="space-y-4">
          <div>
            <label className="text-[10.5px] uppercase tracking-[0.14em] text-pearl-400">
              Spotify playlist URL
            </label>
            <input
              autoFocus
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://open.spotify.com/playlist/..."
              className="mt-1.5 w-full rounded-xl border border-white/[0.07] bg-white/[0.02] px-3 py-2 text-[13px] text-pearl-50 outline-none focus:border-iris-500/40"
            />
            <p className="mt-2 text-[11.5px] text-pearl-500 leading-relaxed">
              Only PUBLIC playlists work. Tracks are re-resolved through our own
              search so playback goes through the same audio bridge as the rest
              of the app.
            </p>
          </div>

          {error && <div className="text-[12px] text-blush-400">{error}</div>}

          <div className="flex items-center justify-end gap-2">
            <button type="button" onClick={onClose} className="btn btn-ghost text-[12.5px]">
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy || !url.trim()}
              className="btn btn-primary text-[12.5px] disabled:opacity-60 inline-flex items-center gap-2"
            >
              {busy ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />}
              {busy ? "Importing…" : "Import"}
            </button>
          </div>
        </form>
      )}
    </DialogShell>
  );
}

/* ─── Cover resizer ────────────────────────────────────────────────── */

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
