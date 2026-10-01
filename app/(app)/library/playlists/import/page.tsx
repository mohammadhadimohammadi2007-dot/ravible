"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { ArrowLeft, Download, Loader2 } from "lucide-react";
import { api, type ApiError } from "@/lib/api-client";
import { useSession } from "@/components/session-provider";
import { cn } from "@/lib/utils";

type Source = "spotify" | "soundcloud";

const SOURCES: {
  key: Source;
  label: string;
  hint: string;
  placeholder: string;
  match: RegExp;
}[] = [
  {
    key: "spotify",
    label: "Spotify",
    hint: "Public playlists only. Uses your Spotify Web API credentials on the server.",
    placeholder: "https://open.spotify.com/playlist/...",
    match: /open\.spotify\.com\/(?:intl-[a-z]+\/)?playlist\//i,
  },
  {
    key: "soundcloud",
    label: "SoundCloud",
    hint: "Any /sets/ URL. Resolved through your Lavalink node — plays through the same audio bridge.",
    placeholder: "https://soundcloud.com/user/sets/name",
    match: /soundcloud\.com\/.+\/sets\//i,
  },
];

export default function ImportPlaylistPage() {
  const router = useRouter();
  const { user, loading } = useSession();
  const [source, setSource] = useState<Source>("spotify");
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [result, setResult] = useState<{
    imported: number;
    requested: number;
    skipped: number;
    playlistId: string;
  } | null>(null);

  useEffect(() => {
    if (!loading && !user) router.replace("/sign-in?next=/library/playlists/import");
  }, [loading, user, router]);

  // Auto-detect source when the user pastes a URL.
  useEffect(() => {
    const match = SOURCES.find((s) => s.match.test(url));
    if (match && match.key !== source) setSource(match.key);
  }, [url, source]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy || !url.trim()) return;
    setBusy(true);
    setError(null);
    setErrorCode(null);
    setResult(null);
    try {
      const res = await api<{
        playlistId: string;
        imported: number;
        requested: number;
        skipped: number;
      }>("/api/playlists/import", {
        method: "POST",
        body: JSON.stringify({ source, url: url.trim() }),
      });
      setResult(res);
    } catch (err) {
      const e = err as ApiError;
      setErrorCode(e.code);
      setError(e.detail ?? e.code);
    } finally {
      setBusy(false);
    }
  }

  const current = SOURCES.find((s) => s.key === source)!;

  return (
    <div className="max-w-2xl mx-auto pb-8 space-y-6">
      <Link
        href="/library/playlists"
        className="inline-flex items-center gap-1.5 text-[12.5px] text-pearl-400 hover:text-pearl-100 transition-colors"
      >
        <ArrowLeft size={13} /> Back to playlists
      </Link>

      <header>
        <div className="text-[10.5px] uppercase tracking-[0.16em] text-iris-300">Import</div>
        <h1 className="mt-1 font-display font-semibold text-pearl-50 text-[36px] leading-tight tracking-tight">
          Bring in a playlist
        </h1>
        <p className="mt-1 text-[13px] text-pearl-400">
          Tracks are re-resolved through our own audio pipeline so playback
          stays consistent across the app.
        </p>
      </header>

      {result ? (
        <div className="card rounded-3xl p-8">
          <div className="text-[10.5px] uppercase tracking-[0.16em] text-mint-400">Done</div>
          <h2 className="mt-1 font-display font-semibold text-pearl-50 text-[28px]">
            {result.imported} of {result.requested} tracks imported
          </h2>
          {result.skipped > 0 && (
            <p className="mt-2 text-[12.5px] text-pearl-400">
              {result.skipped} track{result.skipped === 1 ? " was" : "s were"} skipped — either
              duplicates or the resolver couldn't find a matching source.
            </p>
          )}
          <div className="mt-6 flex items-center gap-2">
            <button
              onClick={() => {
                setResult(null);
                setUrl("");
              }}
              className="btn btn-ghost text-[12.5px]"
            >
              Import another
            </button>
            <button
              onClick={() => {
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
        <form onSubmit={submit} className="card rounded-3xl p-6 sm:p-8 space-y-6">
          <div>
            <label className="text-[10.5px] uppercase tracking-[0.14em] text-pearl-400">Source</label>
            <div className="mt-2 grid grid-cols-2 gap-2">
              {SOURCES.map((s) => (
                <button
                  key={s.key}
                  type="button"
                  onClick={() => setSource(s.key)}
                  className={cn(
                    "rounded-xl border px-4 py-3 text-left transition-colors",
                    source === s.key
                      ? "border-iris-500/40 bg-iris-500/[0.08]"
                      : "border-white/[0.06] hover:border-white/[0.12]",
                  )}
                >
                  <div className="text-[13.5px] text-pearl-50 font-medium">{s.label}</div>
                  <div className="text-[11.5px] text-pearl-400 mt-1 leading-snug">{s.hint}</div>
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="text-[10.5px] uppercase tracking-[0.14em] text-pearl-400">
              Playlist URL
            </label>
            <input
              autoFocus
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder={current.placeholder}
              className="mt-1.5 w-full rounded-xl border border-white/[0.07] bg-white/[0.02] px-3.5 py-2.5 text-[13.5px] text-pearl-50 outline-none focus:border-iris-500/40 font-mono"
            />
          </div>

          {error && (
            <div className="rounded-xl border border-blush-500/30 bg-blush-500/[0.06] px-4 py-3 text-[12.5px] text-blush-200 space-y-1">
              <div className="font-medium">Import failed</div>
              <div className="text-blush-300">{error}</div>
              {errorCode && (
                <div className="text-[10.5px] text-blush-400/70 font-mono">code: {errorCode}</div>
              )}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-white/[0.05]">
            <Link href="/library/playlists" className="btn btn-ghost text-[12.5px]">
              Cancel
            </Link>
            <button
              type="submit"
              disabled={busy || !url.trim()}
              className="btn btn-primary text-[12.5px] inline-flex items-center gap-2 disabled:opacity-60"
            >
              {busy ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />}
              {busy ? "Importing…" : `Import from ${current.label}`}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
