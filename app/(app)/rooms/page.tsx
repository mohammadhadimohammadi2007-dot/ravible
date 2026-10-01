"use client";

import { useEffect, useMemo, useState } from "react";
import { Plus, Search as SearchIcon, X } from "lucide-react";
import { RoomCard, type ApiRoom } from "@/components/room-card";
import { CreateRoomDialog, GENRES } from "@/components/create-room-dialog";
import { cn } from "@/lib/utils";

export default function RoomsPage() {
  const [q, setQ] = useState("");
  // "All" clears the filter; every other value is matched case-insensitively
  // against the room's genre column.
  const [genre, setGenre] = useState<string>("All");
  const [open, setOpen] = useState(false);
  const [rooms, setRooms] = useState<ApiRoom[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/rooms", { cache: "no-store" })
      .then(async (r) => {
        if (!r.ok) throw new Error(`http_${r.status}`);
        return (await r.json()) as { rooms: ApiRoom[] };
      })
      .then((d) => !cancelled && setRooms(d.rooms))
      .catch((e) => !cancelled && setError((e as Error).message));
    return () => {
      cancelled = true;
    };
  }, []);

  const filtered = useMemo(() => {
    if (!rooms) return [];
    let out = rooms;
    if (genre !== "All") out = out.filter((r) => r.genre.toLowerCase() === genre.toLowerCase());
    if (q.trim()) {
      const t = q.toLowerCase();
      out = out.filter(
        (r) => r.name.toLowerCase().includes(t) || (r.description ?? "").toLowerCase().includes(t),
      );
    }
    return out;
  }, [rooms, genre, q]);

  // Chips for the genres that actually have a room right now. The list used
  // to be hard-coded and had drifted from the create dialog's — a "Pop" room
  // had no chip to find it by, while chips like "Folk" led to an empty page.
  // Known genres keep the create dialog's order; anything else goes last.
  const genreFilters = useMemo(() => {
    const present = new Map<string, string>();
    for (const r of rooms ?? []) {
      const g = r.genre?.trim();
      if (g && !present.has(g.toLowerCase())) present.set(g.toLowerCase(), g);
    }
    const known = GENRES.filter((g) => present.has(g.toLowerCase()));
    const knownKeys = new Set(known.map((g) => g.toLowerCase()));
    const extra = [...present.entries()]
      .filter(([k]) => !knownKeys.has(k))
      .map(([, g]) => g)
      .sort();
    return ["All", ...known, ...extra];
  }, [rooms]);

  const totalMembers = rooms?.reduce((n, r) => n + r.memberCount, 0) ?? 0;

  return (
    <div className="space-y-8 pb-8">
      <header className="space-y-5">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <div className="text-[10.5px] uppercase tracking-[0.16em] text-iris-300">Listening rooms</div>
            <h1 className="mt-1.5 font-display font-semibold tracking-tight text-pearl-50 text-[38px] leading-tight">
              Rooms open now.
            </h1>
            <p className="mt-1.5 text-[13.5px] text-pearl-400">
              {rooms === null ? (
                "Loading rooms…"
              ) : (
                <>
                  <span className="text-pearl-100 font-medium">{rooms.length}</span> public ·{" "}
                  <span className="text-pearl-100 font-medium">{totalMembers}</span>{" "}
                  {totalMembers === 1 ? "member across them" : "members across them"}
                </>
              )}
            </p>
          </div>

          <button onClick={() => setOpen(true)} className="btn btn-primary text-[13px]">
            <Plus size={14} />
            New room
          </button>
        </div>

        <div className="card rounded-2xl px-4 py-3 flex items-center gap-3">
          <SearchIcon size={16} className="text-pearl-400" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search rooms by name or vibe…"
            className="flex-1 bg-transparent outline-none text-[14px] text-pearl-50 placeholder:text-pearl-500"
          />
          {q && (
            <button
              onClick={() => setQ("")}
              className="h-7 w-7 grid place-items-center rounded-full text-pearl-400 hover:text-pearl-100 hover:bg-white/[0.05]"
              aria-label="Clear"
            >
              <X size={14} />
            </button>
          )}
        </div>

        {genreFilters.length > 2 && (
        <div className="flex flex-wrap gap-1.5">
          {genreFilters.map((g) => (
            <button
              key={g}
              onClick={() => setGenre(g)}
              className={cn(
                "chip transition",
                genre === g ? "chip-iris" : "hover:bg-white/[0.06] hover:text-pearl-100",
              )}
            >
              {g}
            </button>
          ))}
        </div>
        )}
      </header>

      {error && (
        <div className="card rounded-2xl p-6 text-center text-blush-300 text-[13px]">
          Couldn&apos;t load rooms ({error}). Try refreshing.
        </div>
      )}

      {rooms !== null && !error && (
        <div className="grid lg:grid-cols-2 xl:grid-cols-3 gap-4">
          {filtered.map((room, i) => (
            <RoomCard key={room.id} room={room} featured={i < 2} />
          ))}
        </div>
      )}

      {rooms !== null && !error && filtered.length === 0 && (
        <div className="card rounded-2xl p-10 text-center">
          <div className="text-[15px] text-pearl-100">
            {rooms.length === 0 ? "No rooms open right now." : "No rooms match that yet."}
          </div>
          <div className="mt-1.5 text-[13px] text-pearl-400">
            Be the first — start one and pick your soundtrack.
          </div>
          <button onClick={() => setOpen(true)} className="btn btn-primary text-[12.5px] mt-4 inline-flex">
            <Plus size={14} /> Start a room
          </button>
        </div>
      )}

      <CreateRoomDialog open={open} onOpenChange={setOpen} />
    </div>
  );
}
