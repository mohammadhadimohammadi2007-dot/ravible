"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { ArrowLeft, Camera, Loader2 } from "lucide-react";
import { api, type ApiError } from "@/lib/api-client";
import { useSession } from "@/components/session-provider";
import { PlaylistCover } from "@/components/playlist-cover";
import { cn } from "@/lib/utils";

const MAX_EDGE = 512;
const JPEG_QUALITY = 0.82;

/**
 * Dedicated create-playlist page. Same shape as the modal but as a full
 * route so the sidebar's "New playlist" button can go straight here and the
 * user has a stable URL to bookmark / share while composing.
 *
 * Empty playlists are fine — the only required field is `name`. Users can
 * add tracks later via the "Add to playlist" popover on any song card.
 */
export default function NewPlaylistPage() {
  const router = useRouter();
  const { user, loading } = useSession();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [visibility, setVisibility] = useState<"private" | "unlisted" | "public">("private");
  const [coverData, setCoverData] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!loading && !user) router.replace("/sign-in?next=/library/playlists/new");
  }, [loading, user, router]);

  async function onPickCover(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      setCoverData(await resizeCover(file));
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
      router.replace(`/playlists/${res.playlist.id}`);
      router.refresh();
    } catch (err) {
      const e = err as ApiError;
      setError(e.detail ?? e.code);
      setSaving(false);
    }
  }

  return (
    <div className="max-w-2xl mx-auto pb-8 space-y-6">
      <Link href="/library/playlists" className="inline-flex items-center gap-1.5 text-[12.5px] text-pearl-400 hover:text-pearl-100 transition-colors">
        <ArrowLeft size={13} /> Back to playlists
      </Link>

      <header>
        <div className="text-[10.5px] uppercase tracking-[0.16em] text-iris-300">New playlist</div>
        <h1 className="mt-1 font-display font-semibold text-pearl-50 text-[36px] leading-tight tracking-tight">
          Start something
        </h1>
        <p className="mt-1 text-[13px] text-pearl-400">
          Name it now, add songs whenever. Empty playlists are fine.
        </p>
      </header>

      <form onSubmit={submit} className="card rounded-3xl p-6 sm:p-8 space-y-6">
        <div className="flex items-start gap-5">
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            className="relative group shrink-0"
            aria-label="Change cover"
          >
            <PlaylistCover
              seed={name || "playlist"}
              dataUrl={coverData}
              size={132}
              rounded="rounded-2xl"
              className="shadow-lg"
            />
            <div className="absolute inset-0 rounded-2xl bg-ink-950/60 opacity-0 group-hover:opacity-100 transition-opacity grid place-items-center">
              <span className="inline-flex items-center gap-1.5 text-[11.5px] text-pearl-100">
                <Camera size={12} /> Change
              </span>
            </div>
          </button>
          <input
            ref={inputRef}
            type="file"
            accept="image/*"
            onChange={onPickCover}
            className="hidden"
          />
          <div className="flex-1 min-w-0 space-y-4">
            <div>
              <label className="text-[10.5px] uppercase tracking-[0.14em] text-pearl-400">Name</label>
              <input
                autoFocus
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={120}
                placeholder="Late-night driving"
                className="mt-1.5 w-full rounded-xl border border-white/[0.07] bg-white/[0.02] px-3.5 py-2.5 text-[15px] text-pearl-50 outline-none focus:border-iris-500/40"
              />
            </div>
            <div>
              <label className="text-[10.5px] uppercase tracking-[0.14em] text-pearl-400">Description</label>
              <textarea
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                maxLength={2000}
                rows={2}
                placeholder="Optional"
                className="mt-1.5 w-full rounded-xl border border-white/[0.07] bg-white/[0.02] px-3.5 py-2.5 text-[13px] text-pearl-100 outline-none focus:border-iris-500/40 resize-none"
              />
            </div>
          </div>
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
                  "rounded-xl border px-3 py-2.5 text-[12.5px] capitalize transition-colors text-left",
                  visibility === v
                    ? "border-iris-500/40 bg-iris-500/[0.08] text-pearl-50"
                    : "border-white/[0.06] text-pearl-300 hover:border-white/[0.12]",
                )}
              >
                <div className="text-[13px]">{v}</div>
                <div className="text-[10.5px] text-pearl-500 mt-0.5">
                  {v === "private" && "Only you"}
                  {v === "unlisted" && "Anyone with link"}
                  {v === "public" && "In your profile"}
                </div>
              </button>
            ))}
          </div>
        </div>

        {error && <div className="text-[12px] text-blush-400">{error}</div>}

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-white/[0.05]">
          <Link href="/library/playlists" className="btn btn-ghost text-[12.5px]">Cancel</Link>
          <button
            type="submit"
            disabled={saving || !name.trim()}
            className="btn btn-primary text-[12.5px] inline-flex items-center gap-2 disabled:opacity-60"
          >
            {saving && <Loader2 size={13} className="animate-spin" />}
            {saving ? "Creating…" : "Create playlist"}
          </button>
        </div>
      </form>
    </div>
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
