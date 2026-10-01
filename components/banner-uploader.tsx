"use client";

import { useRef, useState } from "react";
import { Check, ImagePlus, Loader2, Trash2 } from "lucide-react";
import { cn, gradientFromSeed } from "@/lib/utils";
import { api, type ApiError } from "@/lib/api-client";
import { BANNER_PRESETS, bannerGradient } from "@/lib/banners";

type Props = {
  /** Handle drives the seeded fallback gradient. */
  seed: string;
  bannerData: string | null;
  bannerColor: string | null;
  onSaved: (next: { bannerData: string | null; bannerColor: string | null }) => void;
};

// A wide banner crop. 1280×426 is ~3:1 — matches the strip's aspect on the
// profile page and keeps the JPEG comfortably under the 300 KB data-URL
// ceiling the API enforces.
const BANNER_W = 1280;
const BANNER_H = 426;
const JPEG_QUALITY = 0.82;

/**
 * Banner picker for the settings profile tab. Two ways to set a backdrop:
 *   • Tap a gradient preset  → saves `bannerColor`, clears any uploaded image.
 *   • Upload a photo          → resized to a wide crop in the browser, saves
 *                               `bannerData`, clears the preset.
 * "Reset" clears both, falling back to the handle-seeded gradient.
 *
 * All image work happens client-side (canvas) so the server never sees the
 * raw upload — same approach as the avatar uploader.
 */
export function BannerUploader({ seed, bannerData, bannerColor, onSaved }: Props) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [busy, setBusy] = useState<null | "upload" | "reset" | string>(null);
  const [error, setError] = useState<string | null>(null);

  const [s1, s2, s3] = gradientFromSeed(seed);
  const seededGradient = `linear-gradient(135deg, ${s1} 0%, ${s2} 55%, ${s3} 100%)`;

  // What the live preview shows: uploaded image wins, then the chosen preset,
  // then the seeded fallback.
  const previewBackground = bannerData
    ? undefined
    : bannerGradient(bannerColor) ?? seededGradient;

  async function pickPreset(key: string) {
    if (busy) return;
    setBusy(key);
    setError(null);
    try {
      await api("/api/user/profile", {
        method: "PATCH",
        body: JSON.stringify({ bannerColor: key }),
      });
      onSaved({ bannerData: null, bannerColor: key });
    } catch (err) {
      const e = err as ApiError;
      setError(e.detail ?? e.code);
    } finally {
      setBusy(null);
    }
  }

  async function onUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (!/^image\//.test(file.type)) {
      setError("Please pick an image file.");
      return;
    }
    setBusy("upload");
    setError(null);
    try {
      const dataUrl = await resizeToBanner(file);
      await api("/api/user/profile", {
        method: "PATCH",
        body: JSON.stringify({ bannerData: dataUrl }),
      });
      onSaved({ bannerData: dataUrl, bannerColor: null });
    } catch (err) {
      const e = err as ApiError | Error;
      setError("code" in e ? (e.detail ?? e.code) : e.message);
    } finally {
      setBusy(null);
    }
  }

  async function reset() {
    if (busy) return;
    setBusy("reset");
    setError(null);
    try {
      await api("/api/user/profile", {
        method: "PATCH",
        body: JSON.stringify({ bannerData: null, bannerColor: null }),
      });
      onSaved({ bannerData: null, bannerColor: null });
    } catch (err) {
      const e = err as ApiError;
      setError(e.detail ?? e.code);
    } finally {
      setBusy(null);
    }
  }

  const hasCustom = !!bannerData || !!bannerColor;

  return (
    <div>
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <div className="text-[13.5px] text-pearl-100">Profile banner</div>
          <div className="text-[11.5px] text-pearl-400 mt-0.5">
            Pick a gradient or upload your own — shown behind your avatar.
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            disabled={!!busy}
            className="btn btn-ghost text-[12px] disabled:opacity-60"
          >
            {busy === "upload" ? <Loader2 size={13} className="animate-spin" /> : <ImagePlus size={13} />}
            {bannerData ? "Change photo" : "Upload"}
          </button>
          {hasCustom && (
            <button
              type="button"
              onClick={reset}
              disabled={!!busy}
              className="btn btn-ghost text-[12px] text-blush-300 hover:text-blush-200 disabled:opacity-60"
            >
              {busy === "reset" ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />}
              Reset
            </button>
          )}
          <input
            ref={inputRef}
            type="file"
            accept="image/*"
            onChange={onUpload}
            className="hidden"
          />
        </div>
      </div>

      {/* Live preview strip */}
      <div
        className="mt-3 h-[104px] w-full rounded-2xl overflow-hidden ring-1 ring-white/[0.06]"
        style={previewBackground ? { background: previewBackground } : undefined}
      >
        {bannerData && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={bannerData} alt="Your banner" className="h-full w-full object-cover" />
        )}
      </div>

      {/* Preset swatches */}
      <div className="mt-3 grid grid-cols-4 sm:grid-cols-8 gap-2">
        {BANNER_PRESETS.map((p) => {
          const active = !bannerData && bannerColor === p.key;
          return (
            <button
              key={p.key}
              type="button"
              onClick={() => pickPreset(p.key)}
              disabled={!!busy}
              title={p.label}
              aria-label={p.label}
              aria-pressed={active}
              className={cn(
                "relative h-11 rounded-xl overflow-hidden ring-1 transition disabled:opacity-60",
                active ? "ring-2 ring-iris-400" : "ring-white/[0.08] hover:ring-white/[0.2]",
              )}
              style={{ background: p.gradient }}
            >
              {active && (
                <span className="absolute inset-0 grid place-items-center bg-black/20">
                  <Check size={15} className="text-white drop-shadow" />
                </span>
              )}
              {busy === p.key && (
                <span className="absolute inset-0 grid place-items-center bg-black/40">
                  <Loader2 size={14} className="animate-spin text-white" />
                </span>
              )}
            </button>
          );
        })}
      </div>

      {error && <div className="mt-2 text-[11.5px] text-blush-400">{error}</div>}
    </div>
  );
}

/**
 * Read `file`, centre-crop to the banner aspect ratio, resize, and return a
 * JPEG data URL. Rejects on decode failure.
 */
async function resizeToBanner(file: File): Promise<string> {
  const bitmap =
    "createImageBitmap" in window
      ? await createImageBitmap(file)
      : await fileToImage(file);
  const w = "width" in bitmap ? bitmap.width : (bitmap as HTMLImageElement).naturalWidth;
  const h = "height" in bitmap ? bitmap.height : (bitmap as HTMLImageElement).naturalHeight;

  // Centre-crop the source to the target aspect ratio, then scale to fit.
  const targetRatio = BANNER_W / BANNER_H;
  const srcRatio = w / h;
  let sx = 0;
  let sy = 0;
  let sw = w;
  let sh = h;
  if (srcRatio > targetRatio) {
    // Source is wider — crop the sides.
    sw = Math.round(h * targetRatio);
    sx = Math.round((w - sw) / 2);
  } else {
    // Source is taller — crop top/bottom.
    sh = Math.round(w / targetRatio);
    sy = Math.round((h - sh) / 2);
  }

  const canvas = document.createElement("canvas");
  canvas.width = BANNER_W;
  canvas.height = BANNER_H;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas 2D unavailable");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bitmap as CanvasImageSource, sx, sy, sw, sh, 0, 0, BANNER_W, BANNER_H);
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
