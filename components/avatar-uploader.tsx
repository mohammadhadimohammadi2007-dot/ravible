"use client";

import { useRef, useState } from "react";
import { Camera, Loader2, Trash2 } from "lucide-react";
import { Avatar } from "@/components/avatar";
import { cn } from "@/lib/utils";
import { api, type ApiError } from "@/lib/api-client";

type Props = {
  name: string;
  currentDataUrl: string | null;
  onSaved: (dataUrl: string | null) => void;
};

const MAX_EDGE = 256; // px — final square canvas size
const JPEG_QUALITY = 0.85; // ~15 KB for a typical photo

/**
 * Avatar picker that does ALL the image work in the browser:
 *   1. Read the picked file into a `<canvas>`.
 *   2. Centre-crop to a square, resize to 256px.
 *   3. Re-encode as JPEG @0.85 → ~15 KB data URL.
 *   4. PATCH /api/user/profile with the data URL.
 *
 * Server never sees the raw multi-megapixel upload, which keeps the wire
 * cheap AND avoids needing an image library on the backend.
 */
export function AvatarUploader({ name, currentDataUrl, onSaved }: Props) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [preview, setPreview] = useState<string | null>(currentDataUrl);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onPick(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = ""; // let the user re-pick the same file
    if (!file) return;
    if (!/^image\//.test(file.type)) {
      setError("Please pick an image file.");
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const dataUrl = await resizeToDataUrl(file);
      setPreview(dataUrl);
      await api("/api/user/profile", {
        method: "PATCH",
        body: JSON.stringify({ avatarData: dataUrl }),
      });
      onSaved(dataUrl);
    } catch (err) {
      const e = err as ApiError | Error;
      setError("code" in e ? (e.detail ?? e.code) : e.message);
      setPreview(currentDataUrl);
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await api("/api/user/profile", {
        method: "PATCH",
        body: JSON.stringify({ avatarData: null }),
      });
      setPreview(null);
      onSaved(null);
    } catch (err) {
      const e = err as ApiError;
      setError(e.detail ?? e.code);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex items-center gap-4">
      <div className="relative shrink-0">
        {preview ? (
          <img
            src={preview}
            alt={name}
            className="h-20 w-20 rounded-2xl object-cover ring-2 ring-white/[0.06]"
          />
        ) : (
          <Avatar name={name} size={80} />
        )}
        {busy && (
          <div className="absolute inset-0 grid place-items-center rounded-2xl bg-ink-950/60">
            <Loader2 size={22} className="animate-spin text-pearl-100" />
          </div>
        )}
      </div>
      <div className="min-w-0 flex-1">
        <div className="text-[13.5px] text-pearl-100">Profile photo</div>
        <div className="text-[11.5px] text-pearl-400 mt-0.5">
          Square JPEG/PNG/WebP up to ~1MB. We resize to 256×256 in your browser.
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            disabled={busy}
            className="btn btn-ghost text-[12px] disabled:opacity-60"
          >
            <Camera size={13} />
            {preview ? "Change" : "Upload"}
          </button>
          {preview && (
            <button
              type="button"
              onClick={remove}
              disabled={busy}
              className={cn(
                "btn btn-ghost text-[12px] text-blush-300 hover:text-blush-200 disabled:opacity-60",
              )}
            >
              <Trash2 size={13} />
              Remove
            </button>
          )}
          <input
            ref={inputRef}
            type="file"
            accept="image/*"
            onChange={onPick}
            className="hidden"
          />
        </div>
        {error && (
          <div className="mt-2 text-[11.5px] text-blush-400">{error}</div>
        )}
      </div>
    </div>
  );
}

/**
 * Read `file`, draw it centre-cropped and resized onto a canvas, and return
 * a JPEG data URL. Rejects on decode failure (corrupt file, HEIC on browsers
 * without built-in decoder, etc.).
 */
async function resizeToDataUrl(file: File): Promise<string> {
  const bitmap =
    "createImageBitmap" in window
      ? await createImageBitmap(file)
      : await fileToImage(file);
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

function fileToImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Read failed"));
    reader.onload = () => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("Decode failed"));
      img.src = reader.result as string;
    };
    reader.readAsDataURL(file);
  });
}
