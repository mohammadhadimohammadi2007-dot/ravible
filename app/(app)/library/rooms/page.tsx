"use client";

import Link from "next/link";
import { AnimatePresence, motion } from "framer-motion";
import { Crown, Headphones, Lock, Plus, Radio, Trash2, UserPlus, Users } from "lucide-react";
import { useEffect, useState } from "react";
import { CoverArt } from "@/components/cover-art";
import { CreateRoomDialog } from "@/components/create-room-dialog";
import { WaveRibbon } from "@/components/wave-ribbon";
import { useSession } from "@/components/session-provider";
import { useToasts } from "@/lib/store";
import { api, type ApiError } from "@/lib/api-client";
import { InviteDialog } from "@/components/room/invite-dialog";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { cn } from "@/lib/utils";
import { SignInGate } from "@/components/sign-in-gate";

type MyRoom = {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  genre: string;
  coverSeed: string | null;
  visibility: "public" | "private" | "friends";
  memberCount: number;
  /** Only present on rooms the caller hosts — it's the room's access secret. */
  inviteCode?: string | null;
};

type MineResponse = { hosted: MyRoom[]; joined: MyRoom[] };

export default function YourRoomsPage() {
  const { user, loading: sessionLoading } = useSession();
  const [tab, setTab] = useState<"hosting" | "joined">("hosting");
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<MineResponse | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (sessionLoading) return;
    if (!user) {
      setData(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const r = await fetch("/api/rooms/mine", { cache: "no-store" });
        if (!r.ok) throw new Error(String(r.status));
        const body = (await r.json()) as MineResponse;
        if (!cancelled) setData(body);
      } catch {
        if (!cancelled) setData({ hosted: [], joined: [] });
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user, sessionLoading, open]); // refetch after create-dialog closes

  const hosted = data?.hosted ?? [];
  const joined = data?.joined ?? [];
  const totalMembers = hosted.reduce((n, r) => n + r.memberCount, 0);

  return (
    <div className="space-y-8 pb-8">
      <header className="space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="text-[10.5px] uppercase tracking-[0.16em] text-iris-300">Your library</div>
            <h1 className="mt-1.5 font-display font-semibold text-pearl-50 tracking-tight text-[42px] leading-tight">
              Your rooms.
            </h1>
            <p className="mt-1.5 text-[13.5px] text-pearl-400 max-w-lg">
              Rooms you host and rooms you&apos;ve joined. Everything here is yours to open.
            </p>
          </div>
          <button onClick={() => setOpen(true)} className="btn btn-primary text-[13px]" disabled={!user}>
            <Plus size={14} />
            New room
          </button>
        </div>

        <div className="grid sm:grid-cols-3 gap-3">
          <StatCard label="Hosting" value={hosted.length} tone="iris" />
          <StatCard label="Joined" value={joined.length} tone="mint" />
          <StatCard label="Members across your rooms" value={totalMembers} tone="blush" />
        </div>

        <div className="flex items-center gap-1 border-b border-white/[0.05]">
          {[
            { id: "hosting", label: `Hosting · ${hosted.length}` },
            { id: "joined", label: `Joined · ${joined.length}` },
          ].map((t) => (
            <button
              key={t.id}
              onClick={() => setTab(t.id as typeof tab)}
              className={cn(
                "relative px-3 py-2.5 text-[12.5px] transition-colors",
                tab === t.id ? "text-pearl-50" : "text-pearl-400 hover:text-pearl-100",
              )}
            >
              {t.label}
              {tab === t.id && (
                <motion.span
                  layoutId="rooms-tab-underline"
                  className="absolute left-2 right-2 -bottom-px h-[2px] rounded-full progress-fill"
                />
              )}
            </button>
          ))}
        </div>
      </header>

      {!user && !sessionLoading ? (
        <SignInPrompt />
      ) : loading ? (
        <div className="card rounded-2xl p-14 text-center text-pearl-400 text-sm">Loading your rooms…</div>
      ) : (
        <AnimatePresence mode="wait">
          <motion.div
            key={tab}
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            transition={{ duration: 0.18 }}
          >
            {tab === "hosting" && (
              <div className="grid md:grid-cols-2 gap-3">
                {hosted.map((room) => (
                  <MyRoomCard
                    key={room.id}
                    room={room}
                    owned
                    onDeleted={() =>
                      setData((prev) =>
                        prev
                          ? { ...prev, hosted: prev.hosted.filter((r) => r.id !== room.id) }
                          : prev,
                      )
                    }
                  />
                ))}
                {hosted.length === 0 && <EmptyState onCreate={() => setOpen(true)} />}
              </div>
            )}
            {tab === "joined" && (
              <div className="grid md:grid-cols-2 gap-3">
                {joined.map((room) => (
                  <MyRoomCard key={room.id} room={room} />
                ))}
                {joined.length === 0 && (
                  <div className="col-span-full card rounded-2xl p-10 text-center text-[13px] text-pearl-400">
                    You haven&apos;t joined anyone else&apos;s room yet.{" "}
                    <Link href="/rooms" className="text-iris-300 hover:underline">
                      Browse rooms →
                    </Link>
                  </div>
                )}
              </div>
            )}
          </motion.div>
        </AnimatePresence>
      )}

      <CreateRoomDialog open={open} onOpenChange={setOpen} />
    </div>
  );
}

function StatCard({ label, value, tone }: { label: string; value: number; tone: "iris" | "mint" | "blush" }) {
  const bg =
    tone === "iris"
      ? "from-iris-500/15 to-transparent"
      : tone === "mint"
        ? "from-mint-500/15 to-transparent"
        : "from-blush-500/15 to-transparent";
  return (
    <div className="card rounded-2xl p-4 relative overflow-hidden">
      <div className={cn("absolute -top-10 -right-6 h-28 w-28 rounded-full bg-gradient-to-br opacity-70", bg)} />
      <div className="relative">
        <div className="text-[10.5px] uppercase tracking-[0.14em] text-pearl-400">{label}</div>
        <div className="mt-1 font-display font-semibold text-[32px] leading-none text-pearl-50 tabular-nums">
          {value}
        </div>
      </div>
    </div>
  );
}

function MyRoomCard({
  room,
  owned = false,
  onDeleted,
}: {
  room: MyRoom;
  owned?: boolean;
  onDeleted?: () => void;
}) {
  const coverSeed = room.coverSeed ?? room.name;
  const [inviteOpen, setInviteOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const push = useToasts((s) => s.push);

  const del = async () => {
    try {
      await api(`/api/rooms/${encodeURIComponent(room.slug)}`, { method: "DELETE" });
      push({ title: `Deleted "${room.name}"` });
      onDeleted?.();
    } catch (e) {
      push({ title: "Couldn't delete", detail: (e as ApiError).code, kind: "error" });
      throw e;
    }
  };

  return (
    <div className="card rounded-2xl p-4 hover:border-iris-500/25 transition-colors">
      <div className="flex items-start gap-4">
        <CoverArt seed={coverSeed} title={room.name} size={80} rounded="rounded-xl" />
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 text-[10.5px] uppercase tracking-[0.14em] text-pearl-500">
            <Radio size={11} />
            {room.genre}
            {room.visibility !== "public" && (
              <>
                <span className="text-pearl-500">·</span>
                <Lock size={11} /> {room.visibility}
              </>
            )}
          </div>
          <div className="mt-1 text-[16px] text-pearl-50 truncate font-medium">{room.name}</div>
          {room.description && (
            <div className="mt-0.5 text-[12px] text-pearl-400 truncate">{room.description}</div>
          )}
          <div className="mt-2 flex items-center gap-1.5 text-[11.5px] text-pearl-400">
            {owned && (
              <span className="chip chip-iris">
                <Crown size={10} /> You host
              </span>
            )}
            <span className="chip">
              <Users size={10} />
              {room.memberCount} {room.memberCount === 1 ? "member" : "members"}
            </span>
          </div>
        </div>
      </div>

      <div className="mt-3 flex items-center gap-2">
        <WaveRibbon seed={room.id + room.name} bars={40} height={20} active={false} className="flex-1 opacity-40" />
        {/* Only the host can share a private room — the link carries the
            room's invite code, and members never receive it. */}
        {(owned || room.visibility === "public") && (
          <button
            onClick={() => setInviteOpen(true)}
            className="h-8 w-8 grid place-items-center rounded-lg text-pearl-300 hover:text-pearl-50 hover:bg-white/[0.05] transition-colors"
            aria-label="Invite friends"
            title="Copy invite link"
          >
            <UserPlus size={13} />
          </button>
        )}
        {owned && (
          <button
            onClick={() => setDeleteOpen(true)}
            className="h-8 w-8 grid place-items-center rounded-lg text-blush-300 hover:text-blush-200 hover:bg-blush-500/10 transition-colors"
            aria-label="Delete room"
            title="Delete room"
          >
            <Trash2 size={13} />
          </button>
        )}
        <Link
          href={`/rooms/${room.slug}`}
          className="btn btn-ghost text-[12px] px-3 py-1.5 hover:bg-iris-500/15 hover:border-iris-500/25 hover:text-iris-300"
        >
          <Headphones size={12} />
          Open
        </Link>
      </div>

      <InviteDialog
        open={inviteOpen}
        onOpenChange={setInviteOpen}
        roomName={room.name}
        roomSlug={room.slug}
        inviteCode={room.inviteCode ?? null}
        visibility={room.visibility}
      />
      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={`Delete "${room.name}"?`}
        description="Everyone in the room will be kicked and the queue clears. This can't be undone."
        confirmLabel="Delete room"
        onConfirm={del}
      />
    </div>
  );
}

function SignInPrompt() {
  return (
    <SignInGate
      icon={Radio}
      title="Sign in to see your rooms"
      body="Rooms live on your account so you can host or rejoin them from any device."
    />
  );
}

function EmptyState({ onCreate }: { onCreate: () => void }) {
  return (
    <div className="col-span-full card rounded-2xl p-12 text-center">
      <div className="mx-auto h-14 w-14 grid place-items-center rounded-2xl bg-iris-500/12 border border-iris-500/25">
        <Radio size={20} className="text-iris-300" />
      </div>
      <div className="mt-4 text-[16px] text-pearl-50 font-medium">
        You haven&apos;t hosted a room yet.
      </div>
      <div className="mt-1.5 text-[13px] text-pearl-400 max-w-sm mx-auto">
        Start one and invite a friend. The first play is on you.
      </div>
      <button onClick={onCreate} className="btn btn-primary text-[12.5px] mt-4 inline-flex">
        <Plus size={13} />
        Create your first room
      </button>
    </div>
  );
}
