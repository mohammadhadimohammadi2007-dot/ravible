"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import * as Slider from "@radix-ui/react-slider";
import {
  ArrowLeft,
  Crown,
  Loader2,
  LogOut,
  Music,
  Pause,
  Play,
  Plus,
  Radio,
  Repeat1,
  Rewind,
  Search as SearchIcon,
  Send,
  SkipForward,
  FastForward,
  Trash2,
  UserPlus,
  Users,
  Volume2,
  Wifi,
  WifiOff,
} from "lucide-react";
import { CoverArt } from "@/components/cover-art";
import { LoadingRing } from "@/components/loading-ring";
import { Avatar } from "@/components/avatar";
import { formatTime, cn } from "@/lib/utils";
import { usePlayer, useToasts } from "@/lib/store";
import { useSession } from "@/components/session-provider";
import { api, type ApiError } from "@/lib/api-client";
import { useRoomSocket } from "@/lib/socket/client";
import { InviteDialog } from "@/components/room/invite-dialog";
import { ConfirmDialog } from "@/components/confirm-dialog";
import type {
  ChatEvent,
  PlaybackState,
  PublicMember,
  QueueEntry,
  TrackMeta,
} from "@/lib/socket/events";
import type { Song } from "@/lib/mock-data";

export type RoomMember = {
  userId: string;
  handle: string;
  name: string;
  role: "host" | "moderator" | "member";
};

export type RoomViewData = {
  id: string;
  slug: string;
  name: string;
  description: string;
  genre: string;
  coverSeed: string;
  visibility: "public" | "private" | "friends";
  ownerId: string;
  owner: { id: string; name: string; handle: string };
  /**
   * Invite credential for non-public rooms. Server-rendered for the host
   * only — members and invited guests receive null and never see it.
   */
  inviteCode: string | null;
  nowPlaying:
    | {
        id: string;
        title: string;
        artist: string;
        album: string;
        durationSec: number;
        artworkUrl?: string;
      }
    | null;
  members: RoomMember[];
};

function trackToSong(t: TrackMeta): Song {
  return {
    id: t.id,
    title: t.title,
    artist: t.artist,
    album: t.album,
    durationSec: t.durationSec,
    genre: "Music",
    artworkUrl: t.artworkUrl,
    previewUrl: t.previewUrl,
    streamUrl: `/api/tracks/stream?q=${encodeURIComponent(t.streamQuery)}`,
  };
}

export function RoomView({ data }: { data: RoomViewData }) {
  const router = useRouter();
  const { user } = useSession();
  const push = useToasts((s) => s.push);
  const isHost = !!user && user.id === data.ownerId;

  // An invited guest arrives at /rooms/<slug>?invite=<code>. The socket join
  // needs that code for the same reason the page render did — membership
  // hasn't been established yet. Reading it back out of the URL leaks nothing:
  // the visitor already has it. Hosts and existing members join on their
  // membership row and never need it.
  const searchParams = useSearchParams();
  const urlInvite = searchParams.get("invite");

  const { socket, connected, error: socketError } = useRoomSocket(data.id, urlInvite);

  // Live room state driven by the socket.
  const [members, setMembers] = useState<PublicMember[]>(
    data.members.map((m) => ({
      ...m,
      micMuted: true,
      inVoice: false,
      isSpeaking: false,
    })),
  );
  const [queue, setQueue] = useState<QueueEntry[]>([]);
  const [chat, setChat] = useState<ChatEvent[]>([]);
  const [playback, setPlayback] = useState<PlaybackState>({
    track: data.nowPlaying
      ? {
          id: data.nowPlaying.id,
          title: data.nowPlaying.title,
          artist: data.nowPlaying.artist,
          album: data.nowPlaying.album,
          durationSec: data.nowPlaying.durationSec,
          artworkUrl: data.nowPlaying.artworkUrl,
          streamQuery: `${data.nowPlaying.title} ${data.nowPlaying.artist}`,
        }
      : null,
    positionMs: 0,
    serverTime: Date.now(),
    isPlaying: false,
    loop: false,
  });
  const [membership, setMembership] = useState<"idle" | "leaving">("idle");
  const [inviteOpen, setInviteOpen] = useState(false);
  const [mobileTab, setMobileTab] = useState<"queue" | "chat" | "people">("queue");
  const [deleteOpen, setDeleteOpen] = useState(false);
  // Optimistic join flag — flips true as soon as the HTTP POST succeeds so the
  // header UI doesn't sit on "Joining…" while we wait for the socket snapshot
  // (or forever if the socket server isn't running).
  const [joinedOptimistic, setJoinedOptimistic] = useState(false);

  const iAmMember =
    !!user && (joinedOptimistic || members.some((m) => m.userId === user.id));

  // Auto-join via REST so membership persists even without a socket
  // connection. Socket also joins on connect; both are idempotent, and both
  // are gated by the same server-side check — a private room needs the invite
  // code, which we forward from the URL.
  useEffect(() => {
    if (!user || iAmMember) return;
    if (data.visibility !== "public" && !urlInvite) return;
    let cancelled = false;
    const qs = urlInvite ? `?invite=${encodeURIComponent(urlInvite)}` : "";
    api(`/api/rooms/${encodeURIComponent(data.slug)}/join${qs}`, { method: "POST" })
      .then(() => {
        if (cancelled) return;
        setJoinedOptimistic(true);
        // Show ourselves in the member list straight away. Only the socket
        // snapshot used to add us, so with the socket down the header offered
        // "Leave" while the list (and count) still said we weren't in the room.
        // The next snapshot/presence event replaces this list wholesale.
        setMembers((prev) =>
          prev.some((m) => m.userId === user.id)
            ? prev
            : [
                ...prev,
                {
                  userId: user.id,
                  handle: user.handle,
                  name: user.name,
                  role: "member",
                  micMuted: true,
                  inVoice: false,
                  isSpeaking: false,
                },
              ],
        );
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [user, iAmMember, data.visibility, data.slug, urlInvite]);

  // Subscribe to socket events.
  useEffect(() => {
    const onSnapshot = (payload: {
      roomId: string;
      members: PublicMember[];
      queue: QueueEntry[];
      playback: PlaybackState;
      recentChat: ChatEvent[];
    }) => {
      setMembers(payload.members);
      setQueue(payload.queue);
      setPlayback(payload.playback);
      setChat(payload.recentChat);
    };
    const onPresence = (payload: { members: PublicMember[] }) => setMembers(payload.members);
    const onChat = (msg: ChatEvent) => setChat((prev) => [...prev, msg].slice(-100));
    const onQueue = (payload: { queue: QueueEntry[] }) => setQueue(payload.queue);
    const onPlayback = (payload: { playback: PlaybackState }) => setPlayback(payload.playback);

    socket.on("room:snapshot", onSnapshot);
    socket.on("room:presence", onPresence);
    socket.on("chat:message", onChat);
    socket.on("queue:updated", onQueue);
    socket.on("playback:tick", onPlayback);
    return () => {
      socket.off("room:snapshot", onSnapshot);
      socket.off("room:presence", onPresence);
      socket.off("chat:message", onChat);
      socket.off("queue:updated", onQueue);
      socket.off("playback:tick", onPlayback);
    };
  }, [socket]);

  // Sync the local audio engine to the room's playback state whenever the
  // server ticks. Non-hosts follow silently; the host also mirrors so their
  // own audio element stays consistent after a re-join.
  const {
    playTrack,
    play,
    pause,
    seek: seekLocal,
    progressSec,
    isPlaying: localIsPlaying,
    isLoading: localIsLoading,
    current,
    volume,
    setVolume,
    setLoopMode,
  } = usePlayer();
  const lastAppliedTrackId = useRef<string | null>(null);

  // Mirror the server's loop flag into the local audio engine so every
  // client's audio element restarts on end when the host enables loop.
  useEffect(() => {
    setLoopMode(playback.loop);
  }, [playback.loop, setLoopMode]);

  useEffect(() => {
    if (!playback.track) {
      lastAppliedTrackId.current = null;
      pause();
      return;
    }
    if (playback.track.id !== lastAppliedTrackId.current) {
      playTrack(trackToSong(playback.track));
      lastAppliedTrackId.current = playback.track.id;
    }
    // Apply position from server (accounting for network hop).
    const targetSec = Math.floor(playback.positionMs / 1000);
    if (Math.abs(targetSec - progressSec) > 2) seekLocal(targetSec);
    if (playback.isPlaying !== localIsPlaying) {
      if (playback.isPlaying) play();
      else pause();
    }
    // We intentionally omit progressSec / localIsPlaying from deps so we
    // don't loop against our own player. This effect fires when the server
    // updates playback, and the store reconciles internally.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playback.track?.id, playback.isPlaying, playback.serverTime]);

  // When the host's audio ends, tell the server to advance. With loop on,
  // the native audio.loop attribute handles restart client-side and the
  // server already knows to hold the current track — sending playback:next
  // here would race the loop and briefly push progressSec past duration.
  //
  // Guard with a ref so the emit fires exactly once per track transition.
  // Otherwise tick's ~4Hz updates could hold `progressSec >= duration - 1`
  // true across several frames and fire `playback:next` multiple times,
  // skipping past the next queue entry entirely.
  const advancedForTrackRef = useRef<string | null>(null);
  useEffect(() => {
    if (!isHost) return;
    if (playback.loop) return;
    const song = current();
    if (!song || !playback.track) return;
    const tid = playback.track.id;
    if (advancedForTrackRef.current === tid) return;
    if (progressSec >= song.durationSec - 1 && progressSec > 0 && playback.isPlaying) {
      advancedForTrackRef.current = tid;
      socket.emit("playback:next", data.id);
    }
  }, [isHost, progressSec, playback.isPlaying, playback.loop, playback.track, data.id, socket, current]);

  // Reset the "already advanced" guard when the server confirms the track
  // actually changed. Without this, coming back to a track later in the
  // session would find the ref still pointing at it and skip auto-next.
  useEffect(() => {
    advancedForTrackRef.current = null;
  }, [playback.track?.id]);

  // ─── Actions ────────────────────────────────────────────────────────
  const sendChat = (body: string) => {
    if (!body.trim()) return;
    socket.emit("chat:send", data.id, body, "text");
  };

  const enqueue = useCallback(
    (song: Song, suggest: boolean) => {
      socket.emit(
        "queue:add",
        data.id,
        {
          id: song.id,
          title: song.title,
          artist: song.artist,
          album: song.album,
          durationSec: song.durationSec,
          artworkUrl: song.artworkUrl,
          previewUrl: song.previewUrl,
        },
        suggest,
      );
    },
    [socket, data.id],
  );

  const removeQueueRow = (rowId: string) => socket.emit("queue:remove", data.id, rowId);
  const approveQueueRow = (rowId: string) => socket.emit("queue:approve", data.id, rowId);

  const hostToggle = () => socket.emit("playback:toggle", data.id, !playback.isPlaying);
  const hostSeek = (positionSec: number) =>
    socket.emit("playback:seek", data.id, Math.max(0, positionSec) * 1000);
  const hostSkip = () => socket.emit("playback:next", data.id);
  const hostSeekRelative = (deltaSec: number) => {
    const target = Math.max(0, progressSec + deltaSec);
    socket.emit("playback:seek", data.id, target * 1000);
  };
  const hostToggleLoop = () => socket.emit("playback:loop", data.id, !playback.loop);

  const leaveHttp = async () => {
    if (isHost) return;
    setMembership("leaving");
    try {
      await api(`/api/rooms/${encodeURIComponent(data.slug)}/join`, { method: "DELETE" });
      push({ title: `Left ${data.name}` });
      router.push("/rooms");
    } catch (e) {
      push({ title: "Couldn't leave the room", detail: (e as ApiError).code, kind: "error" });
      setMembership("idle");
    }
  };

  const deleteRoom = async () => {
    if (!isHost) return;
    try {
      await api(`/api/rooms/${encodeURIComponent(data.slug)}`, { method: "DELETE" });
      push({ title: "Room deleted" });
      router.push("/rooms");
    } catch (e) {
      push({ title: "Couldn't delete", detail: (e as ApiError).code, kind: "error" });
      throw e;
    }
  };

  const activeTrack = playback.track;
  const song = current();
  // Prefer the room's shared track when it exists; otherwise show whatever
  // the local player has (usually nothing until the host starts something).
  const displaySong: Song | null = activeTrack
    ? trackToSong(activeTrack)
    : song?.streamUrl
      ? song
      : null;

  return (
    <div className="pb-4">
      {/* Header strip — compact original layout, back-arrow / title-with-meta
          on the left, actions on the right. `pt-2` (mobile) breathes it away
          from the fixed top bar so the "Live" chip doesn't sit under it. */}
      <div className="flex items-start sm:items-center justify-between gap-3 sm:gap-4 mb-5 pt-2 sm:pt-0">
        <div className="flex items-center gap-2 sm:gap-3 min-w-0 flex-1">
          <Link
            href="/rooms"
            className="h-9 w-9 grid place-items-center rounded-lg text-pearl-300 hover:text-pearl-50 hover:bg-white/[0.05] transition-colors shrink-0"
            aria-label="Back to rooms"
          >
            <ArrowLeft size={16} />
          </Link>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 min-w-0">
              {playback.isPlaying && (
                <span
                  className="chip chip-live shrink-0"
                  role="status"
                  aria-label="Room is broadcasting live"
                >
                  <span
                    className="h-1.5 w-1.5 rounded-full bg-mint-500 animate-pulse"
                    aria-hidden
                  />
                  Live
                </span>
              )}
              <div className="text-[15px] sm:text-[16px] text-pearl-50 font-medium tracking-tight truncate">
                {data.name}
              </div>
              <ConnectionBadge connected={connected} error={socketError} />
            </div>
            <div className="text-[11.5px] text-pearl-400 truncate flex items-center gap-1.5 mt-0.5">
              <Radio size={11} className="shrink-0" /> {data.genre}
              <span className="text-pearl-500">·</span>
              {data.visibility}
              <span className="text-pearl-500">·</span>
              <Users size={11} className="shrink-0" /> {members.length}{" "}
              {members.length === 1 ? "member" : "members"}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <HeaderActions
            isHost={isHost}
            iAmMember={iAmMember}
            user={user}
            membership={membership}
            slug={data.slug}
            onInvite={() => setInviteOpen(true)}
            onDelete={() => setDeleteOpen(true)}
            onLeave={leaveHttp}
          />
        </div>
      </div>

      <div className="grid grid-cols-12 gap-4">
        {/* LEFT — Members + Chat.
            Mobile order: Player (1) → Queue (2) → Members+Chat (3).
            Rationale: after the player, the most frequent next action is
            adding to the queue or seeing what's next — chat is where
            people go once the music is set up. Putting chat between
            player and queue made every "add a song" flow scroll past a
            long conversation, which nobody wanted. */}
        <aside className="col-span-12 lg:col-span-3 order-4 lg:order-1 flex flex-col gap-4">
          {/* No Invite button here any more — the header carries one, and
              two identical buttons on one screen made people wonder which
              was which. */}
          <div className={cn(mobileTab !== "people" && "hidden", "lg:block")}>
            <MembersPanel members={members} ownerId={data.ownerId} />
          </div>
          <div className={cn(mobileTab !== "chat" && "hidden", "lg:block")}>
            <ChatPanel chat={chat} onSend={sendChat} disabled={!connected} />
          </div>
        </aside>

        {/* Phone-only switcher. Stacked, the page ran player → queue →
            search → members → chat, and chat sat several screens down.
            Now one panel shows at a time under the player. */}
        <div
          role="tablist"
          aria-label="Room sections"
          className="col-span-12 order-2 lg:hidden grid grid-cols-3 gap-1 rounded-xl bg-white/[0.03] border border-white/[0.06] p-1"
        >
          {(
            [
              ["queue", "Queue", queue.length],
              ["chat", "Chat", 0],
              ["people", "People", members.length],
            ] as const
          ).map(([key, label, n]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={mobileTab === key}
              onClick={() => setMobileTab(key)}
              className={cn(
                "h-9 rounded-lg text-[12.5px] font-medium transition-colors",
                mobileTab === key
                  ? "bg-iris-500/20 text-pearl-50"
                  : "text-pearl-400 hover:text-pearl-100",
              )}
            >
              {label}
              {n > 0 && <span className="ml-1 text-pearl-500 tabular-nums">{n}</span>}
            </button>
          ))}
        </div>

        {/* CENTER — Player */}
        <section className="col-span-12 lg:col-span-6 order-1 lg:order-2 flex flex-col gap-4">
          <PlayerPanel
            song={displaySong}
            playback={playback}
            isHost={isHost}
            localProgressSec={progressSec}
            localIsPlaying={localIsPlaying}
            localIsLoading={localIsLoading}
            volume={volume}
            onToggle={hostToggle}
            onSeek={hostSeek}
            onSkip={hostSkip}
            onSeekRelative={hostSeekRelative}
            onToggleLoop={hostToggleLoop}
            onVolume={setVolume}
          />
        </section>

        {/* RIGHT — Queue + Add song. Sits just below the player on mobile. */}
        <aside
          className={cn(
            "col-span-12 lg:col-span-3 order-3 lg:order-3 flex-col gap-4",
            mobileTab === "queue" ? "flex" : "hidden lg:flex",
          )}
        >
          <QueuePanel
            queue={queue}
            currentUserId={user?.id}
            isHost={isHost}
            onRemove={removeQueueRow}
            onApprove={approveQueueRow}
          />
          <SearchPanel
            onAdd={(s) => enqueue(s, /* suggest */ !isHost)}
            hint={isHost ? "Adds go straight into the queue." : "You'll suggest a song for the host to approve."}
          />
        </aside>
      </div>

      {data.description && (
        <div className="mt-5 card rounded-2xl p-4 text-[13px] text-pearl-300">
          <div className="text-[10.5px] uppercase tracking-[0.14em] text-pearl-500 mb-1">About</div>
          {data.description}
        </div>
      )}

      <InviteDialog
        open={inviteOpen}
        onOpenChange={setInviteOpen}
        roomName={data.name}
        roomSlug={data.slug}
        inviteCode={data.inviteCode}
        visibility={data.visibility}
      />
      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={`Delete "${data.name}"?`}
        description="Everyone in the room will be kicked and the queue clears. This can't be undone."
        confirmLabel="Delete room"
        onConfirm={deleteRoom}
      />
    </div>
  );
}

/* ═══════ Sub-panels ═══════════════════════════════════════════════ */

function HeaderActions({
  isHost,
  iAmMember,
  user,
  membership,
  slug,
  onInvite,
  onDelete,
  onLeave,
}: {
  isHost: boolean;
  iAmMember: boolean;
  user: { id: string } | null;
  membership: "idle" | "leaving";
  slug: string;
  onInvite: () => void;
  onDelete: () => void;
  onLeave: () => void;
}) {
  return (
    <>
      <button
        onClick={onInvite}
        className="btn btn-ghost text-[12px] px-3 py-1.5"
        title="Invite friends"
      >
        <UserPlus size={13} />
        Invite
      </button>
      {isHost ? (
        <button
          onClick={onDelete}
          className="btn btn-ghost text-[12px] px-3 py-1.5 text-blush-300 hover:text-blush-200"
          title="Delete room"
        >
          <Trash2 size={13} />
          Delete
        </button>
      ) : iAmMember ? (
        <button
          onClick={onLeave}
          disabled={membership === "leaving"}
          className="btn btn-ghost text-[12px] px-3 py-1.5 disabled:opacity-60"
        >
          {membership === "leaving" ? (
            <Loader2 size={13} className="animate-spin" />
          ) : (
            <LogOut size={13} />
          )}
          Leave
        </button>
      ) : (
        !user && (
          <Link
            href={`/sign-in?next=${encodeURIComponent(`/rooms/${slug}`)}`}
            className="btn btn-primary text-[12px] px-3 py-1.5"
          >
            Sign in to join
          </Link>
        )
      )}
    </>
  );
}

function ConnectionBadge({ connected, error }: { connected: boolean; error: string | null }) {
  // Live region so screen-reader users hear a state change ("offline",
  // "synced") without having to hunt for the badge. Polite = never
  // interrupts speech in progress.
  if (connected) {
    return (
      <span
        role="status"
        aria-live="polite"
        aria-label="Real-time sync connected"
        className="hidden sm:inline-flex chip text-[11px] bg-mint-500/10 border-mint-500/30 text-mint-300"
        title="Real-time sync connected"
      >
        <Wifi size={10} aria-hidden /> synced
      </span>
    );
  }
  return (
    <span
      role="status"
      aria-live="polite"
      aria-label={error ? `Real-time sync offline. ${error}` : "Connecting to real-time sync"}
      className="hidden sm:inline-flex chip text-[11px] bg-white/[0.04] border-white/[0.06] text-pearl-400"
      title={error ?? "Connecting…"}
    >
      <WifiOff size={10} aria-hidden /> {error ? "offline" : "connecting…"}
    </span>
  );
}

function MembersPanel({
  members,
  ownerId,
}: {
  members: PublicMember[];
  ownerId: string;
}) {
  return (
    <div className="card rounded-2xl p-4">
      <div className="mb-3 text-[10.5px] uppercase tracking-[0.14em] text-pearl-400">
        Members · {members.length}
      </div>
      <div className="flex flex-col gap-1.5">
        {members.map((m) => (
          <div key={m.userId} className="flex items-center gap-2.5 rounded-lg px-2 py-1.5 hover:bg-white/[0.03]">
            <Avatar name={m.name} size={28} ring={m.userId === ownerId ? "iris" : undefined} />
            <div className="min-w-0 flex-1">
              <div className="text-[13px] text-pearl-50 truncate flex items-center gap-1.5">
                {m.name}
                {m.userId === ownerId && <Crown size={11} className="text-iris-300" />}
              </div>
              <div className="text-[11px] text-pearl-500 truncate">@{m.handle}</div>
            </div>
          </div>
        ))}
        {members.length === 0 && (
          <div className="text-[12px] text-pearl-500 text-center py-4">No one here yet.</div>
        )}
      </div>
    </div>
  );
}

function ChatPanel({
  chat,
  onSend,
  disabled,
}: {
  chat: ChatEvent[];
  onSend: (body: string) => void;
  disabled: boolean;
}) {
  const [draft, setDraft] = useState("");
  const boxRef = useRef<HTMLDivElement | null>(null);
  // Scroll on any change to the chat array, not just its length. A snapshot
  // that arrives after a socket reconnect can replace the visible messages
  // without changing the count, and the old length-only dep silently missed it.
  useEffect(() => {
    if (boxRef.current) boxRef.current.scrollTop = boxRef.current.scrollHeight;
  }, [chat]);

  const submit = () => {
    const t = draft.trim();
    if (!t) return;
    onSend(t);
    setDraft("");
  };

  return (
    <div className="card rounded-2xl p-4 flex flex-col min-h-[220px] sm:min-h-[280px] lg:min-h-[340px]">
      <div className="flex items-center justify-between mb-2">
        <div className="text-[10.5px] uppercase tracking-[0.14em] text-pearl-400">Chat</div>
        {disabled && (
          <span
            className="text-[11px] text-pearl-500 inline-flex items-center gap-1"
            title="Real-time connection isn't ready. Messages will send once we reconnect."
          >
            <WifiOff size={10} /> offline
          </span>
        )}
      </div>
      <div
        ref={boxRef}
        // `role="log"` + polite live region so new messages are read
        // aloud one at a time as they arrive. `aria-relevant="additions"`
        // scopes it to appended nodes; the auto-scroll below is purely
        // visual — screen readers already receive the additions.
        role="log"
        aria-live="polite"
        aria-relevant="additions"
        aria-label="Room chat messages"
        className="flex-1 min-h-[120px] max-h-[280px] lg:max-h-[420px] overflow-y-auto flex flex-col gap-1.5 pr-1"
      >
        {chat.length === 0 && (
          <div className="text-[12px] text-pearl-500 text-center py-6 px-2">
            {disabled
              ? "Waiting for the chat connection…"
              : "Say hi — the room's quiet."}
          </div>
        )}
        {chat.map((m) =>
          m.kind === "system" ? (
            <div key={m.id} className="text-[11.5px] text-pearl-500 italic text-center py-0.5 break-words">
              {m.body}
            </div>
          ) : (
            <div key={m.id} className="text-[12.5px] leading-snug break-words">
              <span className="text-iris-300 mr-1.5">{m.name ?? "guest"}</span>
              <span className="text-pearl-200">{m.body}</span>
            </div>
          ),
        )}
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        className="mt-2 flex items-center gap-2 border-t border-white/[0.05] pt-2 min-w-0"
      >
        <input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          disabled={disabled}
          placeholder={disabled ? "Connecting…" : "Send a message…"}
          maxLength={1000}
          className="flex-1 min-w-0 bg-transparent outline-none text-[13px] text-pearl-50 placeholder:text-pearl-500 disabled:opacity-50"
        />
        <button
          type="submit"
          disabled={disabled || !draft.trim()}
          className="h-8 w-8 grid place-items-center rounded-full text-pearl-300 hover:text-pearl-50 hover:bg-white/[0.05] disabled:opacity-40 disabled:cursor-not-allowed shrink-0"
          aria-label="Send"
        >
          <Send size={13} />
        </button>
      </form>
    </div>
  );
}

function PlayerPanel({
  song,
  playback,
  isHost,
  localProgressSec,
  localIsPlaying,
  localIsLoading,
  volume,
  onToggle,
  onSeek,
  onSkip,
  onSeekRelative,
  onToggleLoop,
  onVolume,
}: {
  song: Song | null;
  playback: PlaybackState;
  isHost: boolean;
  localProgressSec: number;
  localIsPlaying: boolean;
  localIsLoading: boolean;
  volume: number;
  onToggle: () => void;
  onSeek: (positionSec: number) => void;
  onSkip: () => void;
  onSeekRelative: (deltaSec: number) => void;
  onToggleLoop: () => void;
  onVolume: (v: number) => void;
}) {
  return (
    <div className="relative card-elevated rounded-3xl overflow-hidden">
      {/* Ambient mesh — the original iris beam at 50% x-axis read as a bright
          vertical stripe on mobile ("splits the screen in two"). Broadened
          the gradient radius, dropped the opacity, and softened the falloff
          so the same color still colours the card without a hard beam. */}
      <div
        className="absolute inset-0 opacity-60 pointer-events-none"
        style={{
          background: `radial-gradient(120% 80% at 50% 0%, rgba(124,92,255,0.18), transparent 70%), radial-gradient(140% 90% at 50% 100%, rgba(236,72,153,0.08), transparent 70%)`,
        }}
      />
      <div className="relative p-4 sm:p-6 flex flex-col items-center gap-4 sm:gap-5 min-w-0 w-full">
        {song ? (
          <>
            <div className="w-[160px] h-[160px] sm:w-[200px] sm:h-[200px] md:w-[220px] md:h-[220px]">
              <CoverArt
                seed={song.album + song.artist}
                title={song.title}
                size={220}
                rounded="rounded-2xl"
                artworkUrl={song.artworkUrl}
                className="shadow-accent !w-full !h-full"
              />
            </div>
            <div className="text-center max-w-full sm:max-w-md min-w-0 w-full px-2">
              <div className="text-[10.5px] uppercase tracking-[0.16em] text-pearl-400 flex items-center justify-center gap-1.5">
                Now playing
              </div>
              {/* `break-words` handles single-word titles that would otherwise
                  overflow — long song titles on Persian/Latin catalogues are
                  common enough that we can't rely on truncation. */}
              <div className="font-display font-semibold text-[22px] sm:text-[28px] md:text-[32px] leading-tight text-pearl-50 tracking-tight mt-1 break-words">
                {song.title}
              </div>
              <div className="mt-1 text-[13px] sm:text-[13.5px] text-pearl-300 break-words">
                {song.artist}
                {song.album ? (
                  <>
                    {" "}
                    <span className="text-pearl-500">·</span> {song.album}
                  </>
                ) : null}
              </div>
            </div>

            <div className="w-full">
              <Slider.Root
                className="relative flex items-center select-none touch-none w-full h-4 group"
                value={[localProgressSec]}
                min={0}
                max={song.durationSec}
                step={1}
                onValueChange={(v) => isHost && onSeek(v[0])}
                disabled={!isHost}
              >
                <Slider.Track className="bg-white/[0.06] relative grow rounded-full h-[4px]">
                  <Slider.Range className="absolute h-full rounded-full progress-fill" />
                </Slider.Track>
                <Slider.Thumb
                  className="block h-3.5 w-3.5 rounded-full bg-pearl-50 shadow-[0_0_0_4px_rgba(124,92,255,0.25)] focus:outline-none disabled:cursor-not-allowed"
                  aria-label="Seek"
                />
              </Slider.Root>
              <div className="mt-1.5 flex items-center justify-between text-[11px] font-mono text-pearl-400 tabular-nums">
                <span>{formatTime(localProgressSec)}</span>
                <span>–{formatTime(Math.max(0, song.durationSec - localProgressSec))}</span>
              </div>
            </div>

            {/* Symmetric 2-1-2 control cluster:
                  [loop] [-10s]  ▶  [+10s] [next]
                The loop button sits on the LEFT edge (paired with -10s) and
                the skip-next button on the RIGHT edge (paired with +10s), so
                the play button stays visually centred and the row reads as
                mirrored around it. Wraps only if the viewport is really tiny. */}
            <div className="flex flex-wrap items-center justify-center gap-1.5 sm:gap-2 w-full">
              <button
                onClick={onToggleLoop}
                disabled={!isHost}
                aria-label={playback.loop ? "Repeat off" : "Repeat this song"}
                title={
                  isHost
                    ? playback.loop
                      ? "Looping — click to stop"
                      : "Loop this song"
                    : "Only the host can toggle loop"
                }
                className={cn(
                  "h-10 w-10 grid place-items-center rounded-full transition-colors disabled:opacity-40 disabled:cursor-not-allowed",
                  playback.loop
                    ? "text-iris-300 bg-iris-500/12"
                    : "text-pearl-200 hover:text-pearl-50 hover:bg-white/[0.05]",
                )}
              >
                <Repeat1 size={16} />
              </button>
              <button
                onClick={() => onSeekRelative(-10)}
                disabled={!isHost}
                aria-label="Back 10 seconds"
                title={isHost ? "Back 10s" : "Only the host can seek"}
                className="h-10 w-10 grid place-items-center rounded-full text-pearl-200 hover:text-pearl-50 hover:bg-white/[0.05] disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <Rewind size={16} />
              </button>
              <div className="relative mx-1 text-accent-hover">
                <LoadingRing show={localIsLoading} inset={-6} />
                <button
                  onClick={onToggle}
                  disabled={!isHost}
                  aria-label={playback.isPlaying ? "Pause" : "Play"}
                  title={isHost ? undefined : "Only the host can control playback"}
                  className="relative h-14 w-14 rounded-full grid place-items-center bg-gradient-to-b from-pearl-50 to-pearl-100 text-ink-950 shadow-accent hover:scale-[1.04] active:scale-95 transition-transform disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {playback.isPlaying ? (
                    <Pause size={22} fill="currentColor" />
                  ) : (
                    <Play size={22} fill="currentColor" className="translate-x-[1px]" />
                  )}
                </button>
              </div>
              <button
                onClick={() => onSeekRelative(10)}
                disabled={!isHost}
                aria-label="Forward 10 seconds"
                title={isHost ? "Forward 10s" : "Only the host can seek"}
                className="h-10 w-10 grid place-items-center rounded-full text-pearl-200 hover:text-pearl-50 hover:bg-white/[0.05] disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <FastForward size={16} />
              </button>
              <button
                onClick={onSkip}
                disabled={!isHost}
                aria-label="Skip to next"
                title={isHost ? "Skip to next track" : "Only the host can skip"}
                className="h-10 w-10 grid place-items-center rounded-full text-pearl-200 hover:text-pearl-50 hover:bg-white/[0.05] disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <SkipForward size={18} />
              </button>
            </div>

            <div className="w-full flex items-center gap-3 pt-3 mt-1 border-t border-white/[0.05]">
              <Volume2 size={14} className="text-pearl-400" />
              <Slider.Root
                className="relative flex items-center select-none touch-none flex-1 h-4"
                value={[volume]}
                min={0}
                max={1}
                step={0.02}
                onValueChange={(v) => onVolume(v[0])}
              >
                <Slider.Track className="bg-white/[0.06] relative grow rounded-full h-[3px]">
                  <Slider.Range className="absolute h-full rounded-full bg-white/70" />
                </Slider.Track>
                <Slider.Thumb className="block h-2.5 w-2.5 rounded-full bg-pearl-50 focus:outline-none" aria-label="Volume" />
              </Slider.Root>
            </div>
            {!isHost && (
              <div className="text-[11px] text-pearl-500 italic">
                Following the host&apos;s playback — your volume is local.
              </div>
            )}
          </>
        ) : (
          <div className="min-h-[170px] sm:min-h-[280px] flex flex-col items-center justify-center text-center gap-2 text-pearl-400">
            <div className="h-14 w-14 rounded-2xl grid place-items-center bg-iris-500/12 border border-iris-500/25">
              <Music size={22} className="text-iris-300" />
            </div>
            <div className="text-pearl-100 text-[15px] font-medium">Nothing playing yet</div>
            <div className="text-[12.5px] max-w-xs">
              {isHost
                ? "Add a song and it'll start playing for everyone."
                : // Members can suggest songs, so the empty state invites
                  // that instead of telling them to wait for the host.
                  "Suggest a song with “Add a song” — the host picks what plays."}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function QueuePanel({
  queue,
  currentUserId,
  isHost,
  onRemove,
  onApprove,
}: {
  queue: QueueEntry[];
  currentUserId?: string;
  isHost: boolean;
  onRemove: (id: string) => void;
  onApprove: (id: string) => void;
}) {
  const approved = queue.filter((q) => q.approved);
  const suggestions = queue.filter((q) => !q.approved);

  return (
    <div className="card rounded-2xl p-4">
      <div className="flex items-center gap-2 text-[10.5px] uppercase tracking-[0.14em] text-pearl-400 mb-3">
        Up next · {approved.length}
      </div>
      {approved.length === 0 && suggestions.length === 0 ? (
        <div className="text-[12px] text-pearl-500 text-center py-4">
          The queue is empty. Add songs from search below.
        </div>
      ) : (
        <div className="flex flex-col gap-1">
          {approved.map((q, i) => (
            <QueueRow
              key={q.id}
              q={q}
              index={i + 1}
              canRemove={isHost || q.addedByUserId === currentUserId}
              onRemove={onRemove}
            />
          ))}
          {suggestions.length > 0 && (
            <div className="mt-3 pt-2 border-t border-white/[0.05]">
              <div className="text-[10.5px] uppercase tracking-[0.14em] text-pearl-500 mb-1.5 px-1">
                Suggested · {suggestions.length}
              </div>
              {suggestions.map((q) => (
                <div key={q.id} className="flex items-center gap-2.5 rounded-lg px-2 py-1.5 hover:bg-white/[0.03]">
                  <CoverArt
                    seed={q.track.album + q.track.artist}
                    title={q.track.title}
                    size={32}
                    rounded="rounded-md"
                    artworkUrl={q.track.artworkUrl}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="text-[12.5px] text-pearl-50 truncate">{q.track.title}</div>
                    <div className="text-[11px] text-pearl-400 truncate">{q.track.artist}</div>
                  </div>
                  {isHost && (
                    <button
                      onClick={() => onApprove(q.id)}
                      className="text-[11px] text-iris-300 hover:text-iris-200 px-2"
                      title="Approve"
                    >
                      Approve
                    </button>
                  )}
                  {(isHost || q.addedByUserId === currentUserId) && (
                    <button
                      onClick={() => onRemove(q.id)}
                      className="h-6 w-6 grid place-items-center text-pearl-500 hover:text-blush-300"
                      aria-label="Remove"
                    >
                      <Trash2 size={11} />
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function QueueRow({
  q,
  index,
  canRemove,
  onRemove,
}: {
  q: QueueEntry;
  index: number;
  canRemove: boolean;
  onRemove: (id: string) => void;
}) {
  return (
    <div className="flex items-center gap-2.5 rounded-lg px-2 py-1.5 hover:bg-white/[0.03] group">
      <span className="text-[10.5px] font-mono text-pearl-500 w-4 tabular-nums">{index}</span>
      <CoverArt
        seed={q.track.album + q.track.artist}
        title={q.track.title}
        size={36}
        rounded="rounded-md"
        artworkUrl={q.track.artworkUrl}
      />
      <div className="min-w-0 flex-1">
        <div className="text-[12.5px] text-pearl-50 truncate">{q.track.title}</div>
        <div className="text-[11px] text-pearl-400 truncate">{q.track.artist}</div>
      </div>
      {canRemove && (
        <button
          onClick={() => onRemove(q.id)}
          className="h-6 w-6 grid place-items-center text-pearl-500 hover:text-blush-300 opacity-0 group-hover:opacity-100 transition-opacity"
          aria-label="Remove from queue"
        >
          <Trash2 size={11} />
        </button>
      )}
    </div>
  );
}

function SearchPanel({ onAdd, hint }: { onAdd: (s: Song) => void; hint: string }) {
  const [q, setQ] = useState("");
  const [debouncedQ, setDebouncedQ] = useState("");
  const [results, setResults] = useState<Song[] | null>(null);
  const [loading, setLoading] = useState(false);
  const loadTrack = usePlayer((s) => s.loadTrack);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedQ(q.trim()), 300);
    return () => clearTimeout(t);
  }, [q]);

  useEffect(() => {
    if (!debouncedQ) {
      setResults(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    fetch(`/api/songs?q=${encodeURIComponent(debouncedQ)}`, { cache: "no-store" })
      .then((r) => r.json())
      .then((d: { songs: Song[] }) => {
        if (!cancelled) setResults(d.songs.slice(0, 6));
      })
      .catch(() => !cancelled && setResults([]))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [debouncedQ]);

  return (
    <div className="card rounded-2xl p-4">
      <div className="flex items-center gap-2 text-[10.5px] uppercase tracking-[0.14em] text-pearl-400 mb-3">
        <SearchIcon size={12} /> Add a song
      </div>
      <input
        value={q}
        onChange={(e) => setQ(e.target.value)}
        placeholder="Title or artist…"
        className="w-full bg-white/[0.03] border border-white/[0.07] rounded-lg px-3 py-2 text-[13px] text-pearl-50 placeholder:text-pearl-500 outline-none focus:border-iris-500/40"
      />
      <div className="mt-1 text-[10.5px] text-pearl-500 italic px-0.5">{hint}</div>
      <div className="mt-3 flex flex-col gap-1">
        {loading && <div className="text-[12px] text-pearl-500 text-center py-3">Searching…</div>}
        {!loading && results && results.length === 0 && debouncedQ && (
          <div className="text-[12px] text-pearl-500 text-center py-3">No results.</div>
        )}
        {results?.map((s) => (
          <div key={s.id} className="flex items-center gap-2.5 rounded-lg px-2 py-1.5 hover:bg-white/[0.04]">
            <CoverArt seed={s.album + s.artist} title={s.title} size={36} rounded="rounded-md" artworkUrl={s.artworkUrl} />
            <div className="min-w-0 flex-1">
              <div className="text-[12.5px] text-pearl-50 truncate">{s.title}</div>
              <div className="text-[11px] text-pearl-400 truncate">{s.artist}</div>
            </div>
            <button
              onClick={() => {
                loadTrack(s);
                onAdd(s);
              }}
              className="h-7 w-7 grid place-items-center rounded-lg text-pearl-300 hover:text-pearl-50 hover:bg-white/[0.05]"
              aria-label="Add to queue"
              title="Add to queue"
            >
              <Plus size={14} />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
