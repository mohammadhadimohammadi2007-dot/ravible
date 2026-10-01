"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { AnimatePresence, motion } from "framer-motion";
import { Coffee, Globe, Headphones, Lock, MapPin, X, Sparkles, Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { CoverArt } from "@/components/cover-art";
import { cn } from "@/lib/utils";
import { useToasts } from "@/lib/store";
import { api, type ApiError } from "@/lib/api-client";
import { useSession } from "@/components/session-provider";

const VISIBILITIES = [
  { id: "public", label: "Public", detail: "Anyone can find and join.", icon: Globe },
  { id: "private", label: "Private", detail: "Invite link only.", icon: Lock },
] as const;

const KINDS = [
  { id: "room", label: "Room", detail: "A listening party with friends.", icon: Headphones },
  { id: "cafe", label: "Café", detail: "A real place sharing what's playing.", icon: Coffee },
] as const;
type Kind = (typeof KINDS)[number]["id"];

const ROOM_MAX_MEMBERS = 10;

const COVER_SEEDS = [
  "Late Room",
  "Golden Hour",
  "Runner's Weather",
  "Held Breath Club",
  "Northlight",
  "The Blue Hour",
];

/** Also the order the Rooms page lists its filter chips in. */
export const GENRES = ["Electronic", "Indie", "Alt-Pop", "Ambient", "R&B", "Chillhop", "Folk", "Pop", "Rock", "Hip-Hop"] as const;

type CreateRoomResponse = {
  room: { id: string; slug: string; name: string };
};

export function CreateRoomDialog({
  open,
  onOpenChange,
  trigger,
  defaultKind = "room",
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  trigger?: React.ReactNode;
  /** Which kind the form opens on — /cafes opens it pre-set to "cafe". */
  defaultKind?: Kind;
}) {
  const router = useRouter();
  const { user } = useSession();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [genre, setGenre] = useState<(typeof GENRES)[number]>("Electronic");
  const [visibility, setVisibility] = useState<(typeof VISIBILITIES)[number]["id"]>("public");
  const [cover, setCover] = useState(COVER_SEEDS[0]);
  const [members, setMembers] = useState(ROOM_MAX_MEMBERS);
  const [kind, setKind] = useState<Kind>(defaultKind);
  const [location, setLocation] = useState("");
  const [submitting, setSubmitting] = useState(false);
  // Re-seed the kind each time the dialog opens so the /cafes entry point
  // and the /rooms entry point don't inherit each other's last choice.
  useEffect(() => {
    if (open) setKind(defaultKind);
  }, [open, defaultKind]);
  const noun = kind === "cafe" ? "café" : "room";
  const push = useToasts((s) => s.push);

  const reset = () => {
    setName("");
    setDescription("");
    setGenre("Electronic");
    setVisibility("public");
    setCover(COVER_SEEDS[0]);
    setMembers(ROOM_MAX_MEMBERS);
    setLocation("");
    setSubmitting(false);
  };

  const submit = async () => {
    const trimmed = name.trim();
    if (!trimmed) {
      push({ title: `Give your ${noun} a name first` });
      return;
    }
    if (!user) {
      push({
        title: "Sign in to create a room",
        detail: "Rooms are tied to your account.",
      });
      return;
    }
    setSubmitting(true);
    try {
      const res = await api<CreateRoomResponse>("/api/rooms", {
        method: "POST",
        body: JSON.stringify({
          name: trimmed,
          description: description.trim(),
          genre,
          visibility,
          maxMembers: members,
          coverSeed: cover,
          kind,
          location: kind === "cafe" ? location.trim() : undefined,
        }),
      });
      push({
        title: `${kind === "cafe" ? "Café" : "Room"} "${res.room.name}" is live`,
        detail: `${visibility} · up to ${members} members`,
        kind: "success",
      });
      onOpenChange(false);
      reset();
      router.push(`/rooms/${res.room.slug}`);
    } catch (e) {
      const err = e as ApiError;
      const detail =
        err.status === 401
          ? "Please sign in and try again."
          : err.code === "room_limit"
            ? "You already host a room — delete it first, then try again."
            : err.status === 429
              ? "Too many creates. Give it a minute."
              : `Server said ${err.code}`;
      push({ title: "Couldn't create the room", detail, kind: "error" });
      setSubmitting(false);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={(v) => { if (!submitting) onOpenChange(v); }}>
      {trigger && <Dialog.Trigger asChild>{trigger}</Dialog.Trigger>}
      <Dialog.Portal>
        <AnimatePresence>
          {open && (
            <Dialog.Overlay asChild forceMount>
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                className="fixed inset-0 z-50 bg-ink-950/70 backdrop-blur-sm"
              />
            </Dialog.Overlay>
          )}
        </AnimatePresence>
        <AnimatePresence>
          {open && (
            <div className="fixed inset-0 z-50 grid place-items-center p-3 lg:pl-[260px] pointer-events-none">
              <Dialog.Content asChild forceMount>
                <motion.div
                  initial={{ opacity: 0, y: 24, scale: 0.98 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: 16, scale: 0.98 }}
                  transition={{ type: "spring", stiffness: 320, damping: 28 }}
                  className="pointer-events-auto w-[min(560px,100%)] max-h-[90vh] card-elevated rounded-2xl shadow-lg p-6 overflow-auto"
                >
                  <div className="flex items-start justify-between">
                    <div>
                      <div className="text-[10.5px] uppercase tracking-[0.16em] text-iris-300 flex items-center gap-1.5">
                        <Sparkles size={11} /> New {noun}
                      </div>
                      <Dialog.Title className="font-display font-semibold text-[28px] text-pearl-50 leading-tight mt-1.5">
                        {kind === "cafe" ? "Turn your place into a music space." : "Start listening together."}
                      </Dialog.Title>
                      <Dialog.Description className="text-[12.5px] text-pearl-400 mt-1">
                        {kind === "cafe"
                          ? "Guests at your tables can see what's playing and suggest the next song."
                          : "Rooms open the moment you press play. No setup, no waiting."}
                      </Dialog.Description>
                    </div>
                    <Dialog.Close disabled={submitting} className="h-8 w-8 grid place-items-center rounded-full text-pearl-400 hover:text-pearl-100 hover:bg-white/[0.05] disabled:opacity-40" aria-label="Close">
                      <X size={16} />
                    </Dialog.Close>
                  </div>

                  <div className="mt-6 flex gap-4 items-start">
                    <CoverArt seed={cover} title={name || cover} size={96} rounded="rounded-2xl" />
                    <div className="flex flex-wrap gap-1.5">
                      {COVER_SEEDS.map((c) => (
                        <button
                          key={c}
                          onClick={() => setCover(c)}
                          className={cn(
                            "h-10 w-10 rounded-lg overflow-hidden relative border transition",
                            cover === c ? "border-iris-500/70 ring-2 ring-iris-500/30" : "border-white/[0.06] hover:border-white/[0.16]",
                          )}
                          aria-label={`Cover ${c}`}
                        >
                          <CoverArt seed={c} size={40} rounded="rounded-none" />
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="mt-6 grid gap-4">
                    <div className="grid grid-cols-2 gap-2">
                      {KINDS.map(({ id, label, detail, icon: Icon }) => {
                        const active = kind === id;
                        return (
                          <button
                            key={id}
                            type="button"
                            onClick={() => setKind(id)}
                            aria-pressed={active}
                            className={cn(
                              "text-left rounded-xl p-3 border transition-colors",
                              active
                                ? "bg-iris-500/12 border-iris-500/40 ring-1 ring-iris-500/30"
                                : "bg-white/[0.02] border-white/[0.07] hover:bg-white/[0.05]",
                            )}
                          >
                            <div className="flex items-center gap-2 text-pearl-50 text-[13px]">
                              <Icon size={13} className={active ? "text-iris-300" : "text-pearl-400"} />
                              {label}
                            </div>
                            <div className="mt-1 text-[11.5px] text-pearl-400 leading-snug">{detail}</div>
                          </button>
                        );
                      })}
                    </div>

                    <Field label={kind === "cafe" ? "Café name" : "Room name"}>
                      <input
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        placeholder={kind === "cafe" ? "Café Noir" : "Late Room 3AM"}
                        maxLength={80}
                        className="w-full bg-transparent outline-none text-[14.5px] text-pearl-50 placeholder:text-pearl-500"
                      />
                    </Field>

                    {kind === "cafe" && (
                      <Field label="Where is it?">
                        <div className="flex items-center gap-2">
                          <MapPin size={13} className="text-pearl-400 shrink-0" />
                          <input
                            value={location}
                            onChange={(e) => setLocation(e.target.value)}
                            placeholder="Tehran · Enghelab St."
                            maxLength={80}
                            className="w-full bg-transparent outline-none text-[14px] text-pearl-50 placeholder:text-pearl-500"
                          />
                        </div>
                      </Field>
                    )}

                    <Field label="Description">
                      <textarea
                        rows={2}
                        value={description}
                        onChange={(e) => setDescription(e.target.value)}
                        placeholder="A short line about the vibe."
                        maxLength={400}
                        className="w-full bg-transparent outline-none text-[13.5px] text-pearl-100 placeholder:text-pearl-500 resize-none"
                      />
                    </Field>

                    <Field label="Genre">
                      <div className="flex flex-wrap gap-1.5">
                        {GENRES.map((g) => (
                          <button
                            key={g}
                            onClick={() => setGenre(g)}
                            className={cn(
                              "chip transition text-[11.5px]",
                              genre === g ? "chip-iris" : "hover:bg-white/[0.06] hover:text-pearl-100",
                            )}
                          >
                            {g}
                          </button>
                        ))}
                      </div>
                    </Field>

                    <div>
                      <div className="text-[11px] uppercase tracking-[0.14em] text-pearl-400 mb-2">
                        Visibility
                      </div>
                      <div className="grid sm:grid-cols-2 gap-2">
                        {VISIBILITIES.map(({ id, label, detail, icon: Icon }) => {
                          const active = visibility === id;
                          return (
                            <button
                              key={id}
                              onClick={() => setVisibility(id)}
                              className={cn(
                                "text-left rounded-xl p-3 border transition-colors",
                                active
                                  ? "bg-iris-500/12 border-iris-500/40 ring-1 ring-iris-500/30"
                                  : "bg-white/[0.02] border-white/[0.07] hover:bg-white/[0.05]",
                              )}
                            >
                              <div className="flex items-center gap-2 text-pearl-50 text-[13px]">
                                <Icon size={13} className={active ? "text-iris-300" : "text-pearl-400"} />
                                {label}
                              </div>
                              <div className="mt-1 text-[11.5px] text-pearl-400 leading-snug">
                                {detail}
                              </div>
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <Field label={`Maximum members (up to ${ROOM_MAX_MEMBERS})`}>
                      <div className="flex items-center gap-3">
                        <input
                          type="range"
                          min={2}
                          max={ROOM_MAX_MEMBERS}
                          value={members}
                          onChange={(e) => setMembers(Number(e.target.value))}
                          className="flex-1 accent-iris-500"
                        />
                        <span className="font-mono text-[12px] text-pearl-100 tabular-nums w-14 text-right">
                          {members} ppl
                        </span>
                      </div>
                    </Field>
                  </div>

                  <div className="mt-6 flex items-center justify-between gap-3">
                    <div className="text-[11.5px] text-pearl-500">
                      {user ? "You'll be host by default. Transfer anytime." : "You need to sign in to create a room."}
                    </div>
                    <div className="flex gap-2">
                      <Dialog.Close disabled={submitting} className="btn btn-ghost text-[12.5px]">Cancel</Dialog.Close>
                      <button
                        onClick={submit}
                        disabled={submitting || !user}
                        className="btn btn-primary text-[12.5px] disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        {submitting ? <Loader2 size={13} className="animate-spin" /> : null}
                        {submitting ? "Creating…" : `Create ${noun}`}
                      </button>
                    </div>
                  </div>
                </motion.div>
              </Dialog.Content>
            </div>
          )}
        </AnimatePresence>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block rounded-xl border border-white/[0.07] bg-white/[0.02] px-3.5 py-2.5 focus-within:border-iris-500/40 focus-within:ring-1 focus-within:ring-iris-500/25 transition">
      <div className="text-[10.5px] uppercase tracking-[0.14em] text-pearl-400 mb-1">
        {label}
      </div>
      {children}
    </label>
  );
}
