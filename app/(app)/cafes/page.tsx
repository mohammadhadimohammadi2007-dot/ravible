"use client";

import { useEffect, useMemo, useState } from "react";
import { Coffee, MapPin, Plus, Search as SearchIcon, Sparkles, X } from "lucide-react";
import { CoverArt } from "@/components/cover-art";
import { CreateRoomDialog } from "@/components/create-room-dialog";
import { useSession } from "@/components/session-provider";
import Link from "next/link";
import { cn } from "@/lib/utils";
import type { ApiRoom } from "@/components/room-card";

// A café is a Room with `kind = "cafe"`. The API is the same endpoint
// (`/api/rooms?kind=cafe`), the join flow is the same, the socket protocol
// is the same — what differs is the framing: a café is a real place. That
// means we show its location, we don't lead with a genre chip, and the
// discovery language talks about "places" instead of "rooms".
type ApiCafe = ApiRoom & { location?: string | null };

export default function CafesPage() {
  const [q, setQ] = useState("");
  const [open, setOpen] = useState(false);
  const [cafes, setCafes] = useState<ApiCafe[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { user } = useSession();

  useEffect(() => {
    let cancelled = false;
    fetch("/api/rooms?kind=cafe", { cache: "no-store" })
      .then(async (r) => {
        if (!r.ok) throw new Error(`http_${r.status}`);
        return (await r.json()) as { rooms: ApiCafe[] };
      })
      .then((d) => !cancelled && setCafes(d.rooms))
      .catch((e) => !cancelled && setError((e as Error).message));
    return () => {
      cancelled = true;
    };
  }, []);

  const filtered = useMemo(() => {
    if (!cafes) return [];
    if (!q.trim()) return cafes;
    const t = q.toLowerCase();
    return cafes.filter(
      (c) =>
        c.name.toLowerCase().includes(t) ||
        (c.description ?? "").toLowerCase().includes(t) ||
        (c.location ?? "").toLowerCase().includes(t),
    );
  }, [cafes, q]);

  return (
    <div className="space-y-8 pb-8">
      <header className="space-y-5">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <div className="text-[10.5px] uppercase tracking-[0.16em] text-iris-300 flex items-center gap-1.5">
              <Coffee size={11} /> Places on Ravible
            </div>
            <h1 className="mt-1.5 font-display font-semibold tracking-tight text-pearl-50 text-[38px] leading-tight">
              Cafés.
            </h1>
            <p className="mt-1.5 text-[13.5px] text-pearl-400 max-w-lg">
              {cafes === null
                ? "Loading places…"
                : cafes.length === 0
                  ? "No cafés yet — be the first place to broadcast."
                  : "Real places sharing what's on their speakers. Drop in, see what's playing, suggest the next one."}
            </p>
          </div>

          <button
            onClick={() => setOpen(true)}
            disabled={!user}
            className="btn btn-primary text-[12.5px] disabled:opacity-50"
            title={user ? "Turn your place into a café" : "Sign in to create a café"}
          >
            <Plus size={13} /> New café
          </button>
        </div>

        <div className="flex items-center gap-3 rounded-2xl border border-white/[0.08] bg-white/[0.03] px-4 py-3 focus-within:border-iris-500/40 focus-within:ring-1 focus-within:ring-iris-500/25 transition">
          <SearchIcon size={14} className="text-pearl-500 shrink-0" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search a café by name or city…"
            className="flex-1 bg-transparent outline-none text-[13.5px] text-pearl-50 placeholder:text-pearl-500 min-w-0"
          />
          {q && (
            <button
              type="button"
              onClick={() => setQ("")}
              className="h-6 w-6 grid place-items-center rounded-md text-pearl-500 hover:text-pearl-100 hover:bg-white/[0.06] transition-colors shrink-0"
              aria-label="Clear"
            >
              <X size={13} />
            </button>
          )}
        </div>
      </header>

      {error && (
        <div className="rounded-xl border border-danger-border bg-danger-soft px-4 py-3 text-[12.5px] text-danger">
          Couldn&apos;t load cafés ({error}). Try refreshing.
        </div>
      )}

      {cafes !== null && !error && filtered.length > 0 && (
        <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-3">
          {filtered.map((c) => (
            <CafeCard key={c.id} cafe={c} />
          ))}
        </div>
      )}

      {cafes !== null && cafes.length === 0 && !error && (
        <EmptyState
          onCreate={user ? () => setOpen(true) : undefined}
        />
      )}

      <CreateRoomDialog
        open={open}
        onOpenChange={setOpen}
        defaultKind="cafe"
      />
    </div>
  );
}

function CafeCard({ cafe }: { cafe: ApiCafe }) {
  const seed = cafe.coverSeed ?? cafe.name;
  return (
    <Link
      href={`/rooms/${cafe.slug}`}
      className={cn(
        "group relative flex items-start gap-4 rounded-2xl border border-white/[0.06] bg-white/[0.03] p-4",
        "hover:border-orange-500/25 hover:bg-white/[0.05] transition-colors",
      )}
    >
      <CoverArt seed={seed} title={cafe.name} size={72} rounded="rounded-xl" />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5 text-[10.5px] uppercase tracking-[0.14em] text-orange-300">
          <Coffee size={10} /> Café
          {cafe.isPlaying && (
            <>
              <span className="text-pearl-500">·</span>
              <span className="inline-flex items-center gap-1 text-blush-300">
                <span className="h-1.5 w-1.5 rounded-full bg-blush-400 animate-pulse" />
                Playing
              </span>
            </>
          )}
        </div>
        <div className="mt-1 text-[15.5px] text-pearl-50 leading-tight truncate">
          {cafe.name}
        </div>
        {cafe.location && (
          <div className="mt-1 flex items-center gap-1 text-[11.5px] text-pearl-400 truncate">
            <MapPin size={11} /> {cafe.location}
          </div>
        )}
        {cafe.nowPlayingTitle && cafe.nowPlayingArtist && (
          <div className="mt-2 text-[12px] text-pearl-300 truncate">
            <span className="text-pearl-500">Now:</span> {cafe.nowPlayingTitle}
            <span className="text-pearl-500"> · </span>
            <span className="text-pearl-400">{cafe.nowPlayingArtist}</span>
          </div>
        )}
        <div className="mt-2 text-[11px] text-pearl-500">
          {cafe.memberCount} {cafe.memberCount === 1 ? "guest" : "guests"} inside
        </div>
      </div>
    </Link>
  );
}

function EmptyState({ onCreate }: { onCreate?: () => void }) {
  return (
    <div className="rounded-2xl border border-white/[0.06] bg-white/[0.03] p-8 flex flex-col items-center text-center gap-3">
      <div
        className="h-14 w-14 rounded-2xl grid place-items-center"
        style={{
          background:
            "linear-gradient(135deg, #7C2D12 0%, #EA580C 60%, #F59E0B 100%)",
        }}
      >
        <Sparkles size={22} className="text-white" />
      </div>
      <div>
        <div className="text-pearl-50 text-[16px]">Turn any place into a music space.</div>
        <div className="text-pearl-400 text-[12.5px] mt-1 max-w-sm">
          Your bar, your café, your record shop — broadcast what&apos;s playing on the floor and let guests suggest the next song.
        </div>
      </div>
      {onCreate ? (
        <button onClick={onCreate} className="btn btn-primary text-[12.5px]">
          Start a café
        </button>
      ) : (
        <Link href="/sign-in" className="btn btn-primary text-[12.5px]">
          Sign in to start
        </Link>
      )}
    </div>
  );
}
