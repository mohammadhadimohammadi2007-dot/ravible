"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  Ban,
  Check,
  Copy as CopyIcon,
  CornerUpLeft,
  EyeOff,
  Forward as ForwardIcon,
  ListPlus,
  MessageCircle,
  MoreHorizontal,
  Music,
  Pencil,
  Pin,
  PinOff,
  Play,
  Plus,
  Search as SearchIcon,
  Send,
  Sparkles,
  Trash2,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Avatar } from "@/components/avatar";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { EmojiStickerPicker } from "@/components/emoji-sticker-picker";
import { useSession } from "@/components/session-provider";
import { api, type ApiError } from "@/lib/api-client";
import { usePlayer, useToasts, useUI } from "@/lib/store";
import type { Song } from "@/lib/mock-data";
import { cn, firstName } from "@/lib/utils";

/**
 * ─── Rich-message sentinels ──────────────────────────────────────────
 *
 * The DM schema stores plain text bodies. Anything richer than that —
 * shared tracks, images, whatever — is encoded into the body itself
 * with a short sentinel the client parses back out. Backends stays
 * schema-clean, and old clients that never learn the sentinels just
 * see the raw string instead of crashing.
 *
 *   :track:<encoded-title>|<encoded-artist>          — a music share
 *   :image:<data-url>:                                — a base64 image
 *
 * Encoding uses `encodeURIComponent` so bar / pipe / newline / colon
 * inside a title survive round-tripping.
 */

const TRACK_PREFIX = ":track:";
const IMAGE_PREFIX = ":image:";
const REPLY_PREFIX = ":reply:";

type TrackShare = { title: string; artist: string };

function parseTrackBody(body: string): TrackShare | null {
  const t = body.trim();
  if (!t.startsWith(TRACK_PREFIX)) return null;
  const rest = t.slice(TRACK_PREFIX.length);
  const pipe = rest.indexOf("|");
  if (pipe < 0) return null;
  try {
    return {
      title: decodeURIComponent(rest.slice(0, pipe)).trim(),
      artist: decodeURIComponent(rest.slice(pipe + 1)).trim(),
    };
  } catch {
    return null;
  }
}

function encodeTrackShare(title: string, artist: string): string {
  return `${TRACK_PREFIX}${encodeURIComponent(title)}|${encodeURIComponent(artist)}`;
}

/**
 * One-line human label for a message body — the composer banner and the
 * inbox preview both need it. Track/image sentinels collapse to a
 * friendly form; a plain-text body has its whitespace flattened so long
 * newlines-heavy messages do not blow out the strip they render in.
 */
function previewLabel(body: string): string {
  const reply = body.match(/^:reply:[A-Za-z0-9_-]+\n([\s\S]*)$/);
  const inner = reply ? reply[1] : body;
  const track = parseTrackBody(inner);
  if (track) return `♪ ${track.title} — ${track.artist}`;
  const image = parseImageBody(inner);
  if (image) return "📷 Photo";
  return inner.replace(/\s+/g, " ").trim() || "Message";
}

function parseReplyBody(body: string): { replyToId: string; body: string } | null {
  // Reply sentinel format: `:reply:<id>\n<actual body>`. The id is
  // clipped to alnum + `-`/`_` (Drizzle's createId output) so a body
  // that starts with a colon does not accidentally look like a reply.
  const m = body.match(/^:reply:([A-Za-z0-9_-]+)\n([\s\S]*)$/);
  if (!m) return null;
  return { replyToId: m[1], body: m[2] };
}

function encodeReplyBody(replyToId: string, body: string): string {
  return `${REPLY_PREFIX}${replyToId}\n${body}`;
}

function parseImageBody(body: string): { src: string } | null {
  const t = body.trim();
  if (!t.startsWith(IMAGE_PREFIX) || !t.endsWith(":")) return null;
  const src = t.slice(IMAGE_PREFIX.length, -1);
  // Server-hosted uploads are served under `/api/dm/upload/<hash>`.
  // `data:` and `http[s]:` URIs are still accepted so an old client
  // that inlined base64 (before the disk-backed endpoint landed)
  // renders instead of showing raw sentinel text.
  if (
    !src.startsWith("/api/dm/upload/") &&
    !src.startsWith("data:image/") &&
    !src.startsWith("http")
  )
    return null;
  return { src };
}
import { getSocket } from "@/lib/socket/client";
import type { DMMessage, PresenceUpdate } from "@/lib/socket/events";
import { SignInGate } from "@/components/sign-in-gate";

/**
 * People — a three-column workspace.
 *
 *   sidebar (from AppShell)  |  people list  |  conversation
 *
 * The conversation column is the primary surface: full available height,
 * proper chat layout, composer pinned to the bottom. The people column is
 * the secondary "who's around" list with search + relationship tabs. When
 * no thread is open the conversation column shows a proper empty state
 * with a discover-people CTA rather than a placeholder inbox illustration.
 *
 * Mobile falls back to a single-view pattern: the people list is the
 * default; opening a thread pushes the conversation on top with a back
 * button, and the people column is fully hidden until the user comes
 * back. This is the pattern every messaging app uses because two
 * simultaneous columns on a phone are unreadable.
 */

type PersonCard = {
  id: string;
  handle: string;
  name: string;
  avatarData: string | null;
  followersCount: number;
  isFollowing: boolean;
  isFollower: boolean;
  isFriend: boolean;
};

type PeopleResponse = {
  tab: string;
  query: string;
  people: PersonCard[];
  counts: { following: number; followers: number; friends: number };
};

type ThreadMessage = {
  id: string;
  fromUserId: string;
  toUserId: string;
  body: string;
  createdAt: number;
  readAt: number | null;
  editedAt: number | null;
  pinnedAt: number | null;
};

type ThreadResponse = {
  peer: { id: string; handle: string; name: string; avatarData: string | null };
  messages: ThreadMessage[];
};

// A row in the DM inbox — one per person the caller has messaged with.
// `lastMessage.mine` distinguishes "You: …" from an inbound preview.
type InboxThread = {
  peer: { id: string; handle: string; name: string; avatarData: string | null };
  lastMessage: { body: string; createdAt: number; mine: boolean };
  unread: number;
};
type ThreadsResponse = { threads: InboxThread[] };

type BlockedUser = {
  id: string;
  handle: string;
  name: string;
  avatarData: string | null;
  blockedAt: number;
};
type BlocksResponse = { blocks: BlockedUser[] };

export default function PeoplePage() {
  const { user, loading: sessionLoading } = useSession();
  const push = useToasts((s) => s.push);
  // Track the right-side now-playing panel so the workspace stops short
  // of it when it's open — same 16 px margin that separates the workspace
  // from the viewport edge otherwise.
  const panelOpen = useUI((s) => s.panelOpen);
  // Whether the AppShell's mini-player is on screen. Same criterion the
  // shell itself uses so our workspace tracks its actual footprint —
  // when nothing is loaded the shell drops the bottom reservation, and
  // we should drop the matching 108-px lift too.
  const playerVisible = usePlayer((s) => {
    const t = s.tracks[s.currentId];
    return !!(t?.streamUrl || t?.previewUrl);
  });
  const [q, setQ] = useState("");
  const [debounced, setDebounced] = useState("");
  // Two independent data sources feed the People column: an inbox of
  // DM threads (default view) and a discover-tab search result set (used
  // when the caller types anything into the search box). The column
  // switches between them purely on `debounced.length > 0` — no tab UI.
  const [data, setData] = useState<PeopleResponse | null>(null);
  const [threads, setThreads] = useState<InboxThread[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [openChatWith, setOpenChatWith] = useState<PersonCard | null>(null);
  const [presence, setPresence] = useState<Record<string, boolean>>({});
  // View mode for the People column. Search mode is derived from `q`;
  // "blocks" is a side-view opened from the ⋯ menu next to "Your chats".
  const [showBlocks, setShowBlocks] = useState(false);
  const [blocks, setBlocks] = useState<BlockedUser[] | null>(null);
  // Confirm-before-block state — the person the caller intends to block,
  // whose Ban button was clicked in the conversation header.
  const [confirmingBlock, setConfirmingBlock] = useState<PersonCard | null>(null);
  // Deep-link auto-open: `/people?to=<handle>` (e.g. a "message" tap in the
  // notifications center) should land straight in that conversation. We only
  // honour it once per mount so returning to the inbox doesn't re-snap open.
  const autoOpenedRef = useRef(false);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 240);
    return () => clearTimeout(t);
  }, [q]);

  const refreshThreads = useCallback(async () => {
    if (sessionLoading || !user) return;
    try {
      const body = await api<ThreadsResponse>(`/api/dm/threads`);
      setThreads(body.threads);
    } catch {
      setThreads([]);
    }
  }, [user, sessionLoading]);

  const refreshBlocks = useCallback(async () => {
    if (sessionLoading || !user) return;
    try {
      const body = await api<BlocksResponse>(`/api/people/blocks`);
      setBlocks(body.blocks);
    } catch {
      setBlocks([]);
    }
  }, [user, sessionLoading]);

  // A single socket per browser tab, kept alive by socket.io's reconnect
  // logic. We listen to `presence:update` for the online dot and to
  // `dm:message` so the inbox re-fetches whenever a new DM lands (either
  // as sender or recipient) — the preview and unread count stay live
  // without a manual refresh.
  useEffect(() => {
    if (!user) return;
    const socket = getSocket();
    if (!socket.connected) socket.connect();
    const onPresence = (p: PresenceUpdate) => {
      setPresence((prev) => ({ ...prev, [p.userId]: p.online }));
    };
    const onDM = (m: DMMessage) => {
      // Only messages we're party to matter here; the socket already
      // routes personal-room events, but check defensively.
      if (m.fromUserId === user.id || m.toUserId === user.id) {
        refreshThreads();
      }
    };
    socket.on("presence:update", onPresence);
    socket.on("dm:message", onDM);
    return () => {
      socket.off("presence:update", onPresence);
      socket.off("dm:message", onDM);
    };
  }, [user, refreshThreads]);

  const refreshSearch = useCallback(
    async (needle: string) => {
      if (sessionLoading || !user) return;
      setLoading(true);
      try {
        const url = `/api/people?tab=discover&q=${encodeURIComponent(needle)}`;
        const body = await api<PeopleResponse>(url);
        setData(body);
      } catch {
        setData(null);
      } finally {
        setLoading(false);
      }
    },
    [user, sessionLoading],
  );

  useEffect(() => {
    if (debounced) {
      refreshSearch(debounced);
    } else {
      setData(null);
      refreshThreads();
    }
  }, [debounced, refreshSearch, refreshThreads]);

  // Load the blocks list lazily — only the first time the side view is
  // opened. Subsequent unblocks re-fetch via `refreshBlocks`.
  useEffect(() => {
    if (showBlocks && blocks === null) refreshBlocks();
  }, [showBlocks, blocks, refreshBlocks]);

  // Honour `?to=<handle>` once the inbox has loaded. Reading the peer id from
  // the loaded threads gives the conversation the real id it needs for live
  // socket matching; if we've never messaged them, fall back to a minimal
  // card (the thread fetch keys off the handle regardless).
  useEffect(() => {
    if (autoOpenedRef.current || !user || threads === null) return;
    const to =
      typeof window !== "undefined"
        ? new URLSearchParams(window.location.search).get("to")
        : null;
    if (!to) return;
    autoOpenedRef.current = true;
    const match = threads.find((t) => t.peer.handle === to);
    setOpenChatWith(
      match
        ? {
            id: match.peer.id,
            handle: match.peer.handle,
            name: match.peer.name,
            avatarData: match.peer.avatarData,
            followersCount: 0,
            isFollowing: false,
            isFollower: false,
            isFriend: false,
          }
        : {
            id: "",
            handle: to,
            name: `@${to}`,
            avatarData: null,
            followersCount: 0,
            isFollowing: false,
            isFollower: false,
            isFriend: false,
          },
    );
  }, [user, threads]);

  const toggleFollow = useCallback(
    async (target: PersonCard) => {
      if (!user) return;
      const nowFollowing = !target.isFollowing;
      setData((prev) =>
        prev
          ? {
              ...prev,
              people: prev.people.map((p) =>
                p.id === target.id
                  ? {
                      ...p,
                      isFollowing: nowFollowing,
                      isFriend: nowFollowing && p.isFollower,
                      followersCount: Math.max(
                        0,
                        p.followersCount + (nowFollowing ? 1 : -1),
                      ),
                    }
                  : p,
              ),
              counts: {
                ...prev.counts,
                following: prev.counts.following + (nowFollowing ? 1 : -1),
                friends:
                  prev.counts.friends +
                  (nowFollowing && target.isFollower
                    ? 1
                    : !nowFollowing && target.isFollower
                      ? -1
                      : 0),
              },
            }
          : prev,
      );
      try {
        await api(`/api/people/${encodeURIComponent(target.handle)}/follow`, {
          method: nowFollowing ? "POST" : "DELETE",
        });
      } catch (e) {
        setData((prev) =>
          prev
            ? { ...prev, people: prev.people.map((p) => (p.id === target.id ? target : p)) }
            : prev,
        );
        const err = e as ApiError;
        push({ title: "Couldn't update follow", detail: err.detail ?? err.code, kind: "error" });
      }
    },
    [user, push],
  );

  // The Ban button in the conversation header no longer blocks
  // immediately — it stages the target so the ConfirmDialog can show a
  // clear "this will delete the thread" warning. The commit path is
  // `commitBlock` below.
  const requestBlock = useCallback((target: PersonCard) => {
    setConfirmingBlock(target);
  }, []);

  const commitBlock = useCallback(
    async (target: PersonCard) => {
      if (!user) return;
      try {
        await api(`/api/people/${encodeURIComponent(target.handle)}/block`, {
          method: "POST",
        });
        push({
          title: `Blocked @${target.handle}`,
          detail: "Chat deleted. They can't message or find you.",
        });
        setOpenChatWith((cur) => (cur?.id === target.id ? null : cur));
        // Refresh whichever list is on screen — the blocked person is
        // now gone from search results and from the inbox.
        if (debounced) refreshSearch(debounced);
        else refreshThreads();
        if (showBlocks) refreshBlocks();
      } catch (e) {
        const err = e as ApiError;
        push({ title: "Couldn't block", detail: err.detail ?? err.code, kind: "error" });
      }
    },
    [user, push, refreshSearch, refreshThreads, refreshBlocks, debounced, showBlocks],
  );

  const unblock = useCallback(
    async (target: BlockedUser) => {
      if (!user) return;
      try {
        await api(`/api/people/${encodeURIComponent(target.handle)}/block`, {
          method: "DELETE",
        });
        push({
          title: `Unblocked @${target.handle}`,
          detail: "They can find and message you again.",
        });
        refreshBlocks();
      } catch (e) {
        const err = e as ApiError;
        push({ title: "Couldn't unblock", detail: err.detail ?? err.code, kind: "error" });
      }
    },
    [user, push, refreshBlocks],
  );

  if (!user && !sessionLoading) {
    return <SignedOutState />;
  }

  const activeId = openChatWith?.id ?? null;
  // Mobile switches to a single-view pattern: the conversation covers the
  // people list until dismissed with the back button in its header.
  const mobileShowingConversation = !!openChatWith;

  return (
    <div
      className={cn(
        // ── Mobile: natural in-flow layout inside AppShell's padded main.
        // Height reservation matches shell's own pt / pb so the container
        // fits inside the mini-player and the mobile top strip. `dvh`
        // beats `vh` on iOS Safari where the URL bar collapses mid-scroll
        // and `vh` overshoots by ~100 px.
        //   Mobile with player   : top 72 + mini-player+air ~92 = ~10.25 rem
        //   Mobile without player: top 72 + tab bar ~62       = ~8.4  rem
        // The old reservation of 17 rem baked in the full shell pb-[180px]
        // for spacing, which left a ~130 px dead strip between the chat
        // card and the mini-player. Shrinking it to the actual chrome
        // heights lets the card slide up to ~8 px above the mini-player
        // (or to the tab bar when nothing is playing), the way the user
        // asked. Height is set inline (rather than via a Tailwind class)
        // so it re-applies immediately when `playerVisible` flips — a
        // conditional arbitrary-value class was compiling but the client
        // build sometimes served a stale one after client-side nav.
        "flex flex-col gap-4",
        // ── Desktop: the workspace escapes the shell's max-w-[1400px]
        // wrapper and pins itself to the viewport so the conversation
        // finally fills the room the eye expects. Coordinates match the
        // sidebar (fixed left-4 top-4 w-[232px] → right edge at 248 px)
        // and the mini-player (lg:bottom-3, ~64 px tall):
        //   left:   248 (sidebar right) + 80 (breathing room)
        //   right:  16 px, or 408 px (392 panel + 16 gap) when the
        //           now-playing panel is open at xl.
        //   top:    16 px, aligning with the sidebar's top edge.
        //   bottom: 108 px when the mini-player is on screen — that is
        //           the mini-player's ~64 px tall card plus ~32 px of
        //           clear air on top so the composer never reads as
        //           glued to the player. Drops to 16 px when there is
        //           no player, matching the sidebar's bottom margin so
        //           the workspace uses the full remaining height.
        "lg:fixed lg:z-20 lg:top-4 lg:left-[328px] lg:right-4",
        playerVisible ? "lg:bottom-[108px]" : "lg:bottom-4",
        "lg:h-auto lg:grid lg:grid-cols-[minmax(300px,340px)_minmax(0,1fr)] lg:gap-4",
        panelOpen && "xl:!right-[408px]",
        // ── Phone, conversation open: take the whole screen, over the top
        // strip and the tab bar, like every messaging app. Boxed in between
        // them the message list was ~250 px tall. The header's back arrow
        // returns to the list, which brings the app chrome back.
        // `!h-` beats the inline height reservation above.
        mobileShowingConversation &&
          "max-lg:fixed max-lg:inset-0 max-lg:z-[45] max-lg:!h-[100dvh] max-lg:bg-ink-950 max-lg:px-2 max-lg:pt-[max(0.5rem,env(safe-area-inset-top))] max-lg:pb-[max(0.5rem,env(safe-area-inset-bottom))]",
      )}
      style={{
        // Mobile height reservation — inline so the class doesn't need
        // to change to update the value. `lg:h-auto` in the className
        // clears this on desktop, where fixed positioning owns height.
        height: playerVisible
          ? "calc(100dvh - 10.5rem)"
          : "calc(100dvh - 8.5rem)",
      }}
    >
      {/* ── People column ─────────────────────────────────────────── */}
      <section
        className={cn(
          // `flex-1` so the visible column actually fills the mobile
          // container's reserved height. Without it, the section only
          // took the natural height of its content (or, more often,
          // collapsed to the header + a short list) and the chat card
          // stopped ~200 px short of the mini-player with a large empty
          // strip. On desktop the parent grid gives the column its
          // width, and this flex-1 does nothing there.
          "min-w-0 min-h-0 flex flex-col flex-1",
          mobileShowingConversation && "hidden lg:flex",
        )}
        aria-label="People list"
      >
        <PeopleColumn
          q={q}
          setQ={setQ}
          debounced={debounced}
          data={data}
          threads={threads}
          loading={loading}
          presence={presence}
          activeId={activeId}
          onOpenChat={setOpenChatWith}
          onToggleFollow={toggleFollow}
          showBlocks={showBlocks}
          onOpenBlocks={() => setShowBlocks(true)}
          onCloseBlocks={() => setShowBlocks(false)}
          blocks={blocks}
          onUnblock={unblock}
        />
      </section>

      {/* ── Conversation column ───────────────────────────────────── */}
      <section
        className={cn(
          "min-w-0 min-h-0 flex flex-col flex-1",
          !mobileShowingConversation && "hidden lg:flex",
        )}
        aria-label="Conversation"
      >
        <ConversationView
          person={openChatWith}
          online={openChatWith ? presence[openChatWith.id] ?? false : false}
          onBack={() => setOpenChatWith(null)}
          onBlock={requestBlock}
          onDiscover={() => {
            // The empty-conversation CTA nudges the caller into search
            // mode by focusing the input; the People column's default
            // view is now the inbox, so there is no tab to switch to.
            setQ("");
          }}
        />
      </section>

      {/* Confirm-before-block. Rendered at the workspace root so the
          modal sits above both columns and the mini-player. */}
      <ConfirmDialog
        open={!!confirmingBlock}
        onOpenChange={(v) => !v && setConfirmingBlock(null)}
        title={
          confirmingBlock
            ? `Block ${confirmingBlock.name}?`
            : "Block user?"
        }
        description={
          confirmingBlock
            ? `@${confirmingBlock.handle} will no longer be able to find you, follow you, or send you messages. Your entire chat history with them will be deleted.`
            : undefined
        }
        confirmLabel="Block"
        tone="danger"
        onConfirm={async () => {
          if (confirmingBlock) await commitBlock(confirmingBlock);
        }}
      />
    </div>
  );
}

/* ─────────────────────────── People column ────────────────────────── */

function PeopleColumn({
  q,
  setQ,
  debounced,
  data,
  threads,
  loading,
  presence,
  activeId,
  onOpenChat,
  onToggleFollow,
  showBlocks,
  onOpenBlocks,
  onCloseBlocks,
  blocks,
  onUnblock,
}: {
  q: string;
  setQ: (v: string) => void;
  debounced: string;
  data: PeopleResponse | null;
  threads: InboxThread[] | null;
  loading: boolean;
  presence: Record<string, boolean>;
  activeId: string | null;
  onOpenChat: (p: PersonCard) => void;
  onToggleFollow: (p: PersonCard) => void;
  showBlocks: boolean;
  onOpenBlocks: () => void;
  onCloseBlocks: () => void;
  blocks: BlockedUser[] | null;
  onUnblock: (b: BlockedUser) => void;
}) {
  // The Blocked side view swaps out the whole card rather than layering
  // on top — the People column is narrow and stacking things there gets
  // busy. A dedicated header with a back arrow keeps the flow obvious.
  if (showBlocks) {
    return <BlockedListView blocks={blocks} onBack={onCloseBlocks} onUnblock={onUnblock} />;
  }

  const searching = debounced.length > 0;
  return (
    <div className="card rounded-2xl flex flex-col flex-1 min-h-0 overflow-hidden">
      {/* Header + search stick to the top; only the list scrolls. Tabs
          are gone — the column's default job is now the DM inbox, and
          the search box handles discovery. */}
      <div className="p-4 pb-3 border-b border-white/[0.05] shrink-0">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="text-[11px] uppercase tracking-[0.18em] text-iris-300">
              {searching ? "Search" : "Messages"}
            </div>
            <h1 className="mt-0.5 font-display font-semibold text-pearl-50 tracking-tight text-[22px] leading-tight">
              {searching ? "Find your crew." : "Your chats."}
            </h1>
          </div>
          {!searching && (
            <DropdownMenu.Root>
              <DropdownMenu.Trigger asChild>
                <button
                  aria-label="More options"
                  className="shrink-0 mt-1 h-8 w-8 grid place-items-center rounded-full text-pearl-400 hover:text-pearl-100 hover:bg-white/[0.06] transition-colors data-[state=open]:bg-white/[0.06] data-[state=open]:text-pearl-100"
                >
                  <MoreHorizontal size={16} />
                </button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content
                  align="end"
                  sideOffset={6}
                  className="z-50 min-w-[180px] card-elevated rounded-xl shadow-lg overflow-hidden p-1"
                >
                  <DropdownMenu.Item
                    onSelect={onOpenBlocks}
                    className="flex items-center gap-2.5 px-2.5 py-2 rounded-md text-[12.5px] text-pearl-100 cursor-pointer outline-none data-[highlighted]:bg-white/[0.06]"
                  >
                    <Ban size={13} className="text-pearl-400" />
                    Blocked users
                  </DropdownMenu.Item>
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          )}
        </div>

        <div className="mt-3 rounded-xl bg-white/[0.03] border border-white/[0.07] px-3 py-2 flex items-center gap-2 focus-within:border-iris-500/40 focus-within:bg-white/[0.05] transition-colors">
          <SearchIcon size={14} className="text-pearl-400 shrink-0" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search name or @handle…"
            className="flex-1 bg-transparent outline-none text-[13px] text-pearl-50 placeholder:text-pearl-500 min-w-0"
          />
          {q && (
            <button
              onClick={() => setQ("")}
              aria-label="Clear"
              className="h-6 w-6 grid place-items-center rounded-full text-pearl-400 hover:text-pearl-100 hover:bg-white/[0.06]"
            >
              <X size={12} />
            </button>
          )}
        </div>
      </div>

      {/* List — the only scrollable region in this column. */}
      <div className="flex-1 min-h-0 overflow-y-auto p-2">
        {searching ? (
          loading && !data ? (
            <ListSkeleton />
          ) : !data || data.people.length === 0 ? (
            <SearchEmpty query={debounced} />
          ) : (
            <ul className="space-y-1">
              {data.people.map((p) => (
                <li key={p.id}>
                  <PersonRow
                    person={p}
                    online={presence[p.id] ?? false}
                    active={p.id === activeId}
                    onOpenChat={() => onOpenChat(p)}
                    onToggleFollow={() => onToggleFollow(p)}
                  />
                </li>
              ))}
            </ul>
          )
        ) : threads === null ? (
          <ListSkeleton />
        ) : threads.length === 0 ? (
          <InboxEmpty />
        ) : (
          <ul className="space-y-1">
            {threads.map((t) => (
              <li key={t.peer.id}>
                <ThreadRow
                  thread={t}
                  online={presence[t.peer.id] ?? false}
                  active={t.peer.id === activeId}
                  onOpen={() =>
                    onOpenChat({
                      // The row-click needs a PersonCard, but the inbox
                      // response only carries peer identity. Follow /
                      // relationship state isn't shown for thread rows,
                      // so filling defaults here is safe — the moment
                      // the conversation opens, it fetches from the
                      // socket / API for anything else.
                      id: t.peer.id,
                      handle: t.peer.handle,
                      name: t.peer.name,
                      avatarData: t.peer.avatarData,
                      followersCount: 0,
                      isFollowing: false,
                      isFollower: false,
                      isFriend: false,
                    })
                  }
                />
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function PersonRow({
  person,
  online,
  active,
  onOpenChat,
  onToggleFollow,
}: {
  person: PersonCard;
  online: boolean;
  active: boolean;
  onOpenChat: () => void;
  onToggleFollow: () => void;
}) {
  const relationship = person.isFriend
    ? "Friend"
    : person.isFollower
      ? "Follows you"
      : person.isFollowing
        ? "Following"
        : null;
  return (
    <div
      className={cn(
        // The whole row is the message affordance: clicking anywhere but
        // the follow chip opens the thread. The follow chip stops
        // propagation and stays a distinct secondary action.
        "group relative rounded-xl border transition-colors cursor-pointer",
        "flex items-center gap-3 p-2.5",
        active
          ? "bg-iris-500/[0.09] border-iris-500/30"
          : "bg-transparent border-transparent hover:bg-white/[0.04] hover:border-white/[0.06]",
      )}
      onClick={onOpenChat}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpenChat();
        }
      }}
    >
      <div className="relative shrink-0">
        <Avatar name={person.name} src={person.avatarData ?? undefined} size={40} />
        {online && (
          <span
            className="absolute bottom-0 right-0 h-2.5 w-2.5 rounded-full bg-mint-400 ring-2 ring-ink-900"
            title="Online now"
          />
        )}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5">
          <div className="text-[13px] text-pearl-50 truncate">{person.name}</div>
          {relationship && (
            <span
              className={cn(
                "text-[9.5px] uppercase tracking-[0.1em] px-1.5 py-[1px] rounded-full shrink-0",
                person.isFriend
                  ? "bg-mint-500/10 text-mint-300 border border-mint-500/20"
                  : person.isFollower
                    ? "bg-iris-500/10 text-iris-200 border border-iris-500/20"
                    : "bg-white/[0.04] text-pearl-400 border border-white/[0.06]",
              )}
            >
              {relationship}
            </span>
          )}
        </div>
        <div className="text-[11.5px] text-pearl-400 truncate">@{person.handle}</div>
      </div>
      <button
        onClick={(e) => {
          e.stopPropagation();
          onToggleFollow();
        }}
        aria-label={person.isFollowing ? `Unfollow ${person.name}` : `Follow ${person.name}`}
        className={cn(
          "shrink-0 text-[11px] h-7 px-2.5 rounded-full inline-flex items-center gap-1 border transition-colors",
          person.isFollowing
            ? "bg-white/[0.03] border-white/[0.1] text-pearl-300 hover:bg-blush-500/12 hover:border-blush-500/30 hover:text-blush-300"
            : "bg-iris-500/15 border-iris-500/30 text-iris-200 hover:bg-iris-500/25",
        )}
      >
        {person.isFollowing ? <Check size={11} /> : <UserPlus size={11} />}
        <span className="hidden xl:inline">
          {person.isFollowing ? "Following" : person.isFollower ? "Follow back" : "Follow"}
        </span>
      </button>
    </div>
  );
}

function SearchEmpty({ query }: { query: string }) {
  return (
    <div className="px-4 py-10 text-center">
      <div className="text-[13.5px] text-pearl-100">
        No one matches “{query}”.
      </div>
      <div className="mt-1.5 text-[11.5px] text-pearl-400">
        Try a shorter or different query.
      </div>
    </div>
  );
}

function InboxEmpty() {
  return (
    <div className="px-4 py-14 text-center">
      <div className="mx-auto h-12 w-12 rounded-2xl grid place-items-center bg-white/[0.04] border border-white/[0.06]">
        <MessageCircle size={18} className="text-pearl-300" />
      </div>
      <div className="mt-3 text-[13.5px] text-pearl-100 font-medium">
        No conversations yet.
      </div>
      <div className="mt-1 text-[11.5px] text-pearl-400 max-w-[220px] mx-auto">
        Search for someone by name or @handle to start a message.
      </div>
    </div>
  );
}

function BlockedListView({
  blocks,
  onBack,
  onUnblock,
}: {
  blocks: BlockedUser[] | null;
  onBack: () => void;
  onUnblock: (b: BlockedUser) => void;
}) {
  return (
    <div className="card rounded-2xl flex flex-col flex-1 min-h-0 overflow-hidden">
      <div className="px-3 py-3 border-b border-white/[0.05] shrink-0 flex items-center gap-2">
        <button
          onClick={onBack}
          aria-label="Back to messages"
          className="h-8 w-8 grid place-items-center rounded-full text-pearl-300 hover:text-pearl-50 hover:bg-white/[0.05]"
        >
          <ArrowLeft size={16} />
        </button>
        <div className="min-w-0">
          <div className="text-[11px] uppercase tracking-[0.18em] text-blush-300">
            Blocked
          </div>
          <div className="text-[14.5px] text-pearl-50 font-medium leading-tight mt-0.5">
            People you&apos;ve blocked
          </div>
        </div>
      </div>
      <div className="flex-1 min-h-0 overflow-y-auto p-2">
        {blocks === null ? (
          <ListSkeleton />
        ) : blocks.length === 0 ? (
          <div className="px-4 py-14 text-center">
            <div className="mx-auto h-12 w-12 rounded-2xl grid place-items-center bg-white/[0.04] border border-white/[0.06]">
              <Ban size={18} className="text-pearl-300" />
            </div>
            <div className="mt-3 text-[13.5px] text-pearl-100 font-medium">
              No one blocked.
            </div>
            <div className="mt-1 text-[11.5px] text-pearl-400 max-w-[220px] mx-auto">
              Blocked people show up here so you can unblock them.
            </div>
          </div>
        ) : (
          <ul className="space-y-1">
            {blocks.map((b) => (
              <li key={b.id}>
                <BlockedRow blocked={b} onUnblock={() => onUnblock(b)} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function BlockedRow({
  blocked,
  onUnblock,
}: {
  blocked: BlockedUser;
  onUnblock: () => void;
}) {
  return (
    <div className="rounded-xl border border-transparent hover:bg-white/[0.03] hover:border-white/[0.06] p-2.5 flex items-center gap-3 transition-colors">
      <Avatar name={blocked.name} src={blocked.avatarData ?? undefined} size={40} />
      <div className="min-w-0 flex-1">
        <div className="text-[13px] text-pearl-100 truncate">{blocked.name}</div>
        <div className="text-[11.5px] text-pearl-500 truncate">
          @{blocked.handle}
          <span className="text-pearl-500"> · </span>
          Blocked {formatRelative(blocked.blockedAt)}
        </div>
      </div>
      <button
        onClick={onUnblock}
        className="shrink-0 text-[11px] h-7 px-3 rounded-full inline-flex items-center gap-1 border border-white/[0.1] bg-white/[0.03] text-pearl-200 hover:bg-mint-500/12 hover:border-mint-500/30 hover:text-mint-300 transition-colors"
      >
        Unblock
      </button>
    </div>
  );
}

function ThreadRow({
  thread,
  online,
  active,
  onOpen,
}: {
  thread: InboxThread;
  online: boolean;
  active: boolean;
  onOpen: () => void;
}) {
  // Inbox previews collapse rich-message sentinels to a friendly label
  // so the list never surfaces raw `:track:...` / `:image:...` syntax.
  const track = parseTrackBody(thread.lastMessage.body);
  const image = parseImageBody(thread.lastMessage.body);
  const displayBody = track
    ? `♪ ${track.title} — ${track.artist}`
    : image
      ? "📷 Photo"
      : thread.lastMessage.body;
  return (
    <div
      className={cn(
        "group relative rounded-xl border transition-colors cursor-pointer",
        "flex items-center gap-3 p-2.5",
        active
          ? "bg-iris-500/[0.09] border-iris-500/30"
          : "bg-transparent border-transparent hover:bg-white/[0.04] hover:border-white/[0.06]",
      )}
      onClick={onOpen}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen();
        }
      }}
    >
      <div className="relative shrink-0">
        <Avatar name={thread.peer.name} src={thread.peer.avatarData ?? undefined} size={40} />
        {online && (
          <span
            className="absolute bottom-0 right-0 h-2.5 w-2.5 rounded-full bg-mint-400 ring-2 ring-ink-900"
            title="Online now"
          />
        )}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <div
            className={cn(
              "text-[13px] truncate flex-1",
              thread.unread > 0 ? "text-pearl-50 font-semibold" : "text-pearl-100",
            )}
          >
            {thread.peer.name}
          </div>
          <div className="text-[10.5px] text-pearl-500 tabular-nums shrink-0">
            {formatRelative(thread.lastMessage.createdAt)}
          </div>
        </div>
        <div className="flex items-center gap-2 mt-0.5">
          {/* "You:" and the body are separate boxes so the body can take its
              own direction. As one LTR string, a Persian preview was clipped
              from its right edge — the start of the sentence — and the reader
              saw the tail end instead. dir="auto" clips it at the real end. */}
          <div
            className={cn(
              "text-[11.5px] flex-1 min-w-0 flex items-baseline gap-1",
              thread.unread > 0 ? "text-pearl-200" : "text-pearl-400",
            )}
          >
            {thread.lastMessage.mine && <span className="shrink-0">You:</span>}
            <span dir="auto" className="truncate min-w-0 flex-1 text-left">
              {displayBody}
            </span>
          </div>
          {thread.unread > 0 && (
            <span className="shrink-0 min-w-[18px] h-[18px] px-1.5 rounded-full bg-iris-500 text-pearl-50 text-[10px] font-semibold grid place-items-center tabular-nums">
              {thread.unread > 99 ? "99+" : thread.unread}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

function ListSkeleton() {
  return (
    <ul className="space-y-1">
      {Array.from({ length: 8 }).map((_, i) => (
        <li
          key={i}
          className="h-[60px] rounded-xl bg-white/[0.02] animate-pulse"
        />
      ))}
    </ul>
  );
}

/* ─────────────────────────── Conversation view ────────────────────── */

function ConversationView({
  person,
  online,
  onBack,
  onBlock,
  onDiscover,
}: {
  person: PersonCard | null;
  online: boolean;
  onBack: () => void;
  onBlock: (p: PersonCard) => void;
  onDiscover: () => void;
}) {
  const { user } = useSession();
  const push = useToasts((s) => s.push);
  const [draft, setDraft] = useState("");
  const [messages, setMessages] = useState<ThreadMessage[]>([]);
  const [sending, setSending] = useState(false);
  const [socketConnected, setSocketConnected] = useState(false);
  // Reply and edit both hijack the composer. `replyingTo` prefixes the
  // outgoing body with a `:reply:<id>` sentinel; `editing` swaps the
  // Send button for a `dm:edit` emit and pre-fills the draft.
  const [replyingTo, setReplyingTo] = useState<ThreadMessage | null>(null);
  const [editing, setEditing] = useState<{ id: string; body: string } | null>(null);
  // Delete-for-me hides a message from the current viewer only. Ids
  // live in localStorage keyed by the viewer's user id so a fresh
  // login on another device does not see the same hides. Delete-for-
  // everyone is the separate flow that wipes the row for both parties.
  const [hiddenIds, setHiddenIds] = useState<Set<string>>(new Set());
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const currentTrack = usePlayer((s) => s.tracks[s.currentId]);
  // Only offer the "share what you're playing" chip while the player
  // is actually running. A paused-or-stopped track is not what the
  // caller wants to broadcast into a friend's chat.
  const isPlaying = usePlayer((s) => s.isPlaying);
  // Full-screen viewer for an inline image. The bubbles set this from
  // their click handler and the overlay clears it on backdrop / Escape.
  const [lightbox, setLightbox] = useState<string | null>(null);
  useEffect(() => {
    if (!lightbox) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setLightbox(null);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [lightbox]);

  useEffect(() => {
    if (!user) return;
    const socket = getSocket();
    if (!socket.connected) socket.connect();
    setSocketConnected(socket.connected);
    const onConnect = () => setSocketConnected(true);
    const onDisconnect = () => setSocketConnected(false);
    socket.on("connect", onConnect);
    socket.on("disconnect", onDisconnect);
    return () => {
      socket.off("connect", onConnect);
      socket.off("disconnect", onDisconnect);
    };
  }, [user]);

  // Reset composer-hijack state whenever the peer changes so a reply
  // draft or half-typed edit does not bleed into a fresh thread.
  useEffect(() => {
    setReplyingTo(null);
    setEditing(null);
  }, [person]);

  // Hydrate delete-for-me state per (viewer × peer). Storing per-peer
  // keeps the JSON small and the filter check O(1) at render time.
  useEffect(() => {
    if (!user || !person) {
      setHiddenIds(new Set());
      return;
    }
    try {
      const key = `dm-hidden:${user.id}:${person.id}`;
      const raw = localStorage.getItem(key);
      if (raw) {
        const arr = JSON.parse(raw) as string[];
        setHiddenIds(new Set(arr));
      } else {
        setHiddenIds(new Set());
      }
    } catch {
      setHiddenIds(new Set());
    }
  }, [user, person]);

  const hideForMe = useCallback(
    (id: string) => {
      if (!user || !person) return;
      setHiddenIds((prev) => {
        const next = new Set(prev);
        next.add(id);
        try {
          const key = `dm-hidden:${user.id}:${person.id}`;
          localStorage.setItem(key, JSON.stringify([...next]));
        } catch {
          /* storage full / disabled */
        }
        return next;
      });
    },
    [user, person],
  );

  // Load thread history whenever the peer changes, then keep it fresh
  // via socket `dm:message` events for the same peer.
  useEffect(() => {
    if (!person || !user) {
      setMessages([]);
      return;
    }
    let cancelled = false;
    api<ThreadResponse>(`/api/dm/${encodeURIComponent(person.handle)}`)
      .then((body) => {
        if (cancelled) return;
        setMessages(body.messages);
      })
      .catch(() => {});
    const socket = getSocket();
    socket.emit("dm:read", person.handle);

    const onIncoming = (m: DMMessage) => {
      if (cancelled) return;
      const relevant =
        (m.fromUserId === person.id && m.toUserId === user.id) ||
        (m.fromUserId === user.id && m.toUserId === person.id);
      if (!relevant) return;
      setMessages((prev) =>
        prev.some((x) => x.id === m.id)
          ? prev
          : [
              ...prev,
              {
                id: m.id,
                fromUserId: m.fromUserId,
                toUserId: m.toUserId,
                body: m.body,
                createdAt: m.createdAt,
                readAt: m.readAt,
                editedAt: null,
                pinnedAt: null,
              },
            ],
      );
      if (m.toUserId === user.id) socket.emit("dm:read", person.handle);
    };
    socket.on("dm:message", onIncoming);
    // A delete broadcast from the server carries just the message id
    // (both parties get the same event). Strip the message locally
    // regardless of who initiated — the row is gone in the DB now.
    const onDelete = (p: { id: string }) => {
      if (cancelled) return;
      setMessages((prev) => prev.filter((m) => m.id !== p.id));
    };
    socket.on("dm:deleted", onDelete);
    // Edit broadcast: swap the body in place and stamp `editedAt` so
    // the "(edited)" indicator can render without a refetch.
    const onEdited = (p: { id: string; body: string; editedAt: number }) => {
      if (cancelled) return;
      setMessages((prev) =>
        prev.map((m) =>
          m.id === p.id ? { ...m, body: p.body, editedAt: p.editedAt } : m,
        ),
      );
    };
    socket.on("dm:edited", onEdited);
    // Pin broadcast: null pinnedAt means unpin.
    const onPinned = (p: { id: string; pinnedAt: number | null }) => {
      if (cancelled) return;
      setMessages((prev) =>
        prev.map((m) => (m.id === p.id ? { ...m, pinnedAt: p.pinnedAt } : m)),
      );
    };
    socket.on("dm:pinned", onPinned);
    return () => {
      cancelled = true;
      socket.off("dm:message", onIncoming);
      socket.off("dm:deleted", onDelete);
      socket.off("dm:edited", onEdited);
      socket.off("dm:pinned", onPinned);
    };
  }, [person, user]);

  // Only jump the log to the bottom when a NEW message arrives — not
  // when one is removed (delete-for-everyone used to trip this and
  // yanked the scroll off the message you'd just interacted with).
  // Switching to a new thread also snaps to the bottom so history
  // renders anchored at the latest turn.
  const prevLenRef = useRef(0);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const grew = messages.length > prevLenRef.current;
    prevLenRef.current = messages.length;
    if (grew) el.scrollTop = el.scrollHeight;
  }, [messages]);
  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
    prevLenRef.current = messages.length;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [person]);

  const send = useCallback(() => {
    const text = draft.trim();
    if (!text || !person || !user || sending) return;
    const socket = getSocket();
    if (!socket.connected) {
      socket.connect();
      push({
        title: "Reconnecting…",
        detail: "Give it a second and hit send again.",
      });
      return;
    }
    setSending(true);
    let resolved = false;
    const timeout = setTimeout(() => {
      if (resolved) return;
      resolved = true;
      setSending(false);
      push({
        title: editing ? "Edit stuck" : "Message stuck",
        detail: "No reply from the server — check your connection.",
      });
    }, 5000);
    // Three composer modes:
    //   editing    — emit `dm:edit`; body replaces the row in place
    //   replying   — prefix body with the reply sentinel then `dm:send`
    //   otherwise  — plain `dm:send`
    const editingId = editing?.id ?? null;
    const outboundBody = replyingTo
      ? encodeReplyBody(replyingTo.id, text)
      : text;
    const eventName = editingId ? "dm:edit" : "dm:send";
    const emit = editingId
      ? () =>
          socket.emit("dm:edit", editingId, text, (ok, error) => {
            if (resolved) return;
            resolved = true;
            clearTimeout(timeout);
            setSending(false);
            if (!ok) {
              push({
                title: "Couldn't edit",
                detail:
                  error === "forbidden"
                    ? "You can only edit your own messages."
                    : error ?? "Try again.",
              });
              return;
            }
            setDraft("");
            setEditing(null);
          })
      : () =>
          socket.emit("dm:send", person.handle, outboundBody, (ok, msg, error) => {
            if (resolved) return;
            resolved = true;
            clearTimeout(timeout);
            setSending(false);
            if (!ok) {
              push({
                title: "Couldn't send",
                detail:
                  error === "blocked"
                    ? "You've been blocked."
                    : error === "rate_limited"
                      ? "Slow down a bit."
                      : error ?? "Try again.",
              });
              return;
            }
            setDraft("");
            setReplyingTo(null);
            void msg;
          });
    void eventName;
    emit();
  }, [draft, person, user, sending, push, editing, replyingTo]);

  // Enter/exit reply mode. Enter drops any active edit — a caller
  // does not want two composer hijacks stacked on top of each other.
  const startReply = useCallback(
    (m: ThreadMessage) => {
      setEditing(null);
      setReplyingTo(m);
      composerRef.current?.focus();
    },
    [],
  );
  const cancelReply = useCallback(() => setReplyingTo(null), []);

  // Enter edit mode. Pre-fill the draft with the current body so the
  // caller sees exactly what they are about to rewrite.
  const startEdit = useCallback(
    (m: { id: string; body: string }) => {
      setReplyingTo(null);
      setEditing({ id: m.id, body: m.body });
      setDraft(m.body);
      requestAnimationFrame(() => {
        const el = composerRef.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      });
    },
    [],
  );
  const cancelEdit = useCallback(() => {
    setEditing(null);
    setDraft("");
  }, []);

  // Insert an emoji at the composer's current caret position. Adding
  // to the tail with `+=` felt fine in early testing but broke the
  // moment a caller had a half-typed message and wanted an emoji in
  // the middle of a word.
  const insertEmoji = useCallback((emoji: string) => {
    const el = composerRef.current;
    if (!el) {
      setDraft((cur) => cur + emoji);
      return;
    }
    const start = el.selectionStart ?? el.value.length;
    const end = el.selectionEnd ?? el.value.length;
    const before = el.value.slice(0, start);
    const after = el.value.slice(end);
    setDraft(before + emoji + after);
    // Restore focus + caret position after React commits the new value.
    requestAnimationFrame(() => {
      el.focus();
      const pos = start + emoji.length;
      el.setSelectionRange(pos, pos);
    });
  }, []);

  // Send a payload straight over the socket without staging in `draft`.
  // Used for tracks, images, and any future rich share type — the plain
  // text `send()` above still stages a draft because a message that
  // came from the composer is usually part of a longer conversation.
  const sendPayload = useCallback(
    (body: string, label: string) => {
      if (!person || !user || sending) return;
      const socket = getSocket();
      if (!socket.connected) {
        socket.connect();
        push({ title: "Reconnecting…", detail: `Try the ${label} again in a moment.` });
        return;
      }
      // Rich shares (track/image) are legitimate replies too — a caller
      // in reply mode who tapped Share Track expects it to land as the
      // response to the message they picked, not as a new topic.
      const outboundBody = replyingTo
        ? encodeReplyBody(replyingTo.id, body)
        : body;
      setSending(true);
      let resolved = false;
      const timeout = setTimeout(() => {
        if (resolved) return;
        resolved = true;
        setSending(false);
        push({ title: `${label} stuck`, detail: "No reply from the server." });
      }, 8000);
      socket.emit("dm:send", person.handle, outboundBody, (ok, _msg, error) => {
        if (resolved) return;
        resolved = true;
        clearTimeout(timeout);
        setSending(false);
        if (!ok) {
          push({
            title: `Couldn't send ${label.toLowerCase()}`,
            detail:
              error === "blocked"
                ? "You've been blocked."
                : error === "rate_limited"
                  ? "Slow down a bit."
                  : error ?? "Try again.",
          });
          return;
        }
        setReplyingTo(null);
      });
    },
    [person, user, sending, push, replyingTo],
  );

  const sendTrack = useCallback(() => {
    if (!currentTrack) return;
    sendPayload(encodeTrackShare(currentTrack.title, currentTrack.artist), "Track");
  }, [currentTrack, sendPayload]);

  // Image upload — the button is `<label htmlFor>`; the underlying
  // hidden `<input type="file">` fires this on change. The image is
  // resized client-side, POSTed to `/api/dm/upload` so the server
  // parks the bytes on disk (content-addressed), and only the short
  // reference URL travels through the DM row. Base64 in the row
  // would double the DB and, thanks to socket-server's 2 KB body
  // cap, would arrive truncated to garbage anyway.
  const sendImage = useCallback(
    async (file: File) => {
      try {
        const blob = await resizeImageToJpegBlob(file, 720, 0.75);
        if (blob.size > 1_000_000) {
          throw new Error("Photo is too large after compression.");
        }
        const form = new FormData();
        form.append("image", blob, "photo.jpg");
        // The shared `api()` helper always sets Content-Type: JSON on
        // requests with a body — great for JSON, wrong for multipart
        // where the browser must set its own boundary. Bypass it and
        // fetch the CSRF token from its own endpoint.
        const csrfRes = await fetch("/api/auth/csrf", {
          credentials: "same-origin",
        });
        const csrf = ((await csrfRes.json()) as { token: string }).token;
        const res = await fetch("/api/dm/upload", {
          method: "POST",
          body: form,
          credentials: "same-origin",
          headers: { "x-csrf-token": csrf },
        });
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as {
            detail?: string;
            error?: string;
          } | null;
          throw new Error(body?.detail ?? body?.error ?? "Upload failed.");
        }
        const uploaded = (await res.json()) as { url: string };
        sendPayload(`${IMAGE_PREFIX}${uploaded.url}:`, "Photo");
      } catch (e) {
        push({
          title: "Couldn't attach image",
          detail: (e as Error).message ?? "Try a smaller or different file.",
          kind: "error",
        });
      }
    },
    [sendPayload, push],
  );

  // Delete a message for both parties. The socket emits `dm:delete`;
  // the server verifies ownership, drops the row, and echoes back on
  // both users' personal rooms. Locally we optimistically strip the
  // message so the click feels instant — the echo just no-ops.
  const deleteMessage = useCallback(
    (messageId: string) => {
      if (!person || !user) return;
      const socket = getSocket();
      if (!socket.connected) {
        push({ title: "Reconnecting…", detail: "Try delete again in a moment." });
        socket.connect();
        return;
      }
      setMessages((prev) => prev.filter((m) => m.id !== messageId));
      socket.emit("dm:delete", messageId, (ok, error) => {
        if (!ok) {
          push({
            title: "Couldn't delete",
            detail: error ?? "Try again.",
            kind: "error",
          });
        }
      });
    },
    [person, user, push],
  );

  // Toggle pin on a message. The socket authority is the server —
  // client update rolls back on failure via the `dm:pinned` broadcast
  // that will never arrive.
  const togglePin = useCallback(
    (messageId: string, nextPinned: boolean) => {
      if (!person || !user) return;
      const socket = getSocket();
      if (!socket.connected) {
        push({ title: "Reconnecting…", detail: "Try pin again in a moment." });
        socket.connect();
        return;
      }
      const optimisticAt = nextPinned ? Date.now() : null;
      setMessages((prev) =>
        prev.map((m) =>
          m.id === messageId ? { ...m, pinnedAt: optimisticAt } : m,
        ),
      );
      socket.emit("dm:pin", messageId, nextPinned, (ok, error) => {
        if (!ok) {
          // Roll back — flip the local flag back to whatever the server
          // has by the time we hear about it. Simpler than a snapshot
          // undo and the row is authoritative anyway.
          push({
            title: nextPinned ? "Couldn't pin" : "Couldn't unpin",
            detail: error ?? "Try again.",
            kind: "error",
          });
          setMessages((prev) =>
            prev.map((m) =>
              m.id === messageId ? { ...m, pinnedAt: nextPinned ? null : Date.now() } : m,
            ),
          );
        }
      });
    },
    [person, user, push],
  );

  // Forward flow: caller picks a message → dialog opens with a
  // recipient list drawn from the DM inbox. Confirm sends the body to
  // the chosen peer via the same `dm:send` path a normal reply uses.
  const [forwarding, setForwarding] = useState<ThreadMessage | null>(null);

  // Group messages by day for a lightweight timeline separator. Chat apps
  // that skip this always feel like a wall of undifferentiated text once
  // there's more than a screenful of history.
  // Visible = every message minus the ones the viewer chose to hide.
  // Hidden ids are per-device (localStorage); the message stays in the
  // DB for the other party.
  const visibleMessages = useMemo(
    () => messages.filter((m) => !hiddenIds.has(m.id)),
    [messages, hiddenIds],
  );
  const groupedByDay = useMemo(
    () => groupByDay(visibleMessages),
    [visibleMessages],
  );
  // Fast lookup for the reply-quote render — a reply resolves its
  // parent by id from the messages already on screen.
  const messagesById = useMemo(() => {
    const m = new Map<string, ThreadMessage>();
    for (const msg of messages) m.set(msg.id, msg);
    return m;
  }, [messages]);

  if (!person) return <EmptyConversation onDiscover={onDiscover} />;

  return (
    <>
      {lightbox && <Lightbox src={lightbox} onClose={() => setLightbox(null)} />}
      {forwarding && (
        <ForwardDialog
          message={forwarding}
          onClose={() => setForwarding(null)}
        />
      )}
    <div className="card rounded-2xl flex flex-col flex-1 min-h-0 overflow-hidden">
      {/* Header */}
      <div className="flex items-center gap-3 px-4 py-3 border-b border-white/[0.05] shrink-0">
        <button
          onClick={onBack}
          aria-label="Back to people list"
          className="lg:hidden h-8 w-8 grid place-items-center rounded-full text-pearl-300 hover:text-pearl-50 hover:bg-white/[0.05]"
        >
          <ArrowLeft size={16} />
        </button>
        <Link
          href={`/profile/${encodeURIComponent(person.handle)}`}
          className="relative shrink-0 rounded-full ring-2 ring-transparent hover:ring-iris-500/40 transition"
        >
          <Avatar name={person.name} src={person.avatarData ?? undefined} size={40} />
          {online && (
            <span className="absolute bottom-0 right-0 h-2.5 w-2.5 rounded-full bg-mint-400 ring-2 ring-ink-900" />
          )}
        </Link>
        <div className="min-w-0 flex-1">
          <Link
            href={`/profile/${encodeURIComponent(person.handle)}`}
            className="block text-[14px] text-pearl-50 truncate hover:text-iris-300 transition-colors"
          >
            {person.name}
          </Link>
          <div className="text-[11.5px] text-pearl-500 truncate flex items-center gap-1.5">
            <span
              className={cn(
                "h-1.5 w-1.5 rounded-full",
                online ? "bg-mint-400" : "bg-pearl-600",
              )}
            />
            {online ? "Active now" : "Offline"}
            <span className="text-pearl-500">·</span>
            <span>@{person.handle}</span>
          </div>
        </div>
        <button
          onClick={() => onBlock(person)}
          title={`Block @${person.handle}`}
          // Labelled, not a bare ⊘ — an unexplained icon for the one
          // destructive action in the header. (It still confirms first.)
          className="h-8 px-2.5 inline-flex items-center gap-1.5 rounded-full text-[12px] text-pearl-400 hover:text-blush-300 hover:bg-white/[0.05] shrink-0"
        >
          <Ban size={13} />
          Block
        </button>
      </div>

      {/* Message log */}
      <div
        ref={scrollRef}
        role="log"
        aria-live="polite"
        aria-relevant="additions"
        aria-label={`Direct messages with ${person.name}`}
        className="flex-1 min-h-0 overflow-y-auto px-4 py-5 space-y-4"
      >
        {messages.length === 0 ? (
          <FirstMessageHint person={person} />
        ) : (
          groupedByDay.map((group) => (
            <div key={group.day} className="space-y-1.5">
              <div className="flex items-center gap-3 py-1">
                <div className="flex-1 h-px bg-white/[0.05]" />
                <div className="text-[11px] uppercase tracking-[0.14em] text-pearl-500">
                  {group.day}
                </div>
                <div className="flex-1 h-px bg-white/[0.05]" />
              </div>
              {group.messages.map((m, i) => {
                const mine = m.fromUserId === user?.id;
                const prev = group.messages[i - 1];
                const groupedWithPrev = prev && prev.fromUserId === m.fromUserId
                  && m.createdAt - prev.createdAt < 4 * 60 * 1000;
                // Resolve the parent of a reply from the same-thread
                // messages we already hold. `null` covers a parent that
                // was deleted or pre-dates the 200-message window.
                const parsedReply = parseReplyBody(m.body);
                const replyTo = parsedReply
                  ? messagesById.get(parsedReply.replyToId) ?? null
                  : null;
                return (
                  <MessageBubble
                    key={m.id}
                    id={m.id}
                    body={m.body}
                    mine={mine}
                    ts={m.createdAt}
                    seen={!!(mine && m.readAt)}
                    edited={!!m.editedAt}
                    pinned={!!m.pinnedAt}
                    grouped={!!groupedWithPrev}
                    replyTo={replyTo}
                    onDelete={deleteMessage}
                    onOpenImage={setLightbox}
                    onReply={() => startReply(m)}
                    onEdit={() => startEdit({ id: m.id, body: m.body })}
                    onPin={togglePin}
                    onForward={() => setForwarding(m)}
                    onHide={hideForMe}
                  />
                );
              })}
            </div>
          ))
        )}
      </div>

      {/* Composer */}
      <div className="px-3 pt-2 pb-3 border-t border-white/[0.05] shrink-0">
        {!socketConnected && (
          <div className="mb-2 text-[10.5px] text-center text-blush-300 bg-blush-500/10 border border-blush-500/25 rounded-full py-1 px-3">
            Offline · reconnecting to chat server…
          </div>
        )}
        {(replyingTo || editing) && (
          <div
            className={cn(
              "mb-2 rounded-xl border pl-3 pr-1.5 py-2 flex items-center gap-2 text-[12px]",
              editing
                ? "bg-white/[0.03] border-white/[0.08]"
                : "bg-iris-500/10 border-iris-500/30",
            )}
          >
            <div
              className={cn(
                "shrink-0 h-6 w-6 grid place-items-center rounded-full",
                editing ? "bg-white/[0.06] text-pearl-200" : "bg-iris-500/25 text-iris-200",
              )}
            >
              {editing ? <Pencil size={12} /> : <CornerUpLeft size={12} />}
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-[10.5px] uppercase tracking-[0.12em] text-pearl-500 leading-none">
                {editing ? "Editing message" : "Replying to"}
              </div>
              <div className="text-pearl-100 text-[12px] truncate leading-snug mt-0.5">
                {editing
                  ? "Send to save, or cancel to keep the original."
                  : previewLabel(replyingTo!.body)}
              </div>
            </div>
            <button
              type="button"
              onClick={editing ? cancelEdit : cancelReply}
              aria-label={editing ? "Cancel edit" : "Cancel reply"}
              className="shrink-0 h-7 w-7 grid place-items-center rounded-full text-pearl-400 hover:text-pearl-100 hover:bg-white/[0.06]"
            >
              <X size={14} />
            </button>
          </div>
        )}
        <div className="rounded-2xl bg-white/[0.03] border border-white/[0.07] focus-within:border-iris-500/40 focus-within:bg-white/[0.05] transition-colors">
          <textarea
            ref={composerRef}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                send();
              } else if (e.key === "Escape" && (editing || replyingTo)) {
                e.preventDefault();
                if (editing) cancelEdit();
                else cancelReply();
              }
            }}
            rows={1}
            placeholder={
              editing
                ? "Edit your message…"
                : replyingTo
                  ? `Reply to ${firstName(person.name)}…`
                  : `Message ${firstName(person.name)}…`
            }
            className="w-full resize-none bg-transparent outline-none text-[13.5px] text-pearl-50 placeholder:text-pearl-500 px-4 pt-3 pb-1.5 max-h-32"
          />
          <div className="flex items-center justify-between gap-2 px-2 pb-2">
            <div className="flex items-center gap-1.5 min-w-0">
              <EmojiStickerPicker onPickEmoji={insertEmoji} />
              <label
                title="Attach a photo"
                className="h-7 w-7 grid place-items-center rounded-full text-pearl-400 hover:text-pearl-100 hover:bg-white/[0.06] cursor-pointer transition-colors"
              >
                <Plus size={14} />
                <input
                  type="file"
                  accept="image/*"
                  className="sr-only"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = "";
                    if (f) sendImage(f);
                  }}
                />
              </label>
              {isPlaying && currentTrack && (
                <button
                  type="button"
                  onClick={sendTrack}
                  title={`Share ${currentTrack.title}`}
                  className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-full text-[11px] transition-colors text-iris-200 hover:bg-iris-500/12"
                >
                  <Music size={12} />
                  <span className="max-w-[160px] truncate">
                    {currentTrack.title}
                  </span>
                </button>
              )}
            </div>
            <button
              onClick={send}
              disabled={!draft.trim() || sending}
              className={cn(
                "h-8 px-3 rounded-full inline-flex items-center gap-1.5 text-[12px] transition-colors",
                draft.trim() && !sending
                  ? "bg-iris-500 text-pearl-50 hover:bg-iris-400"
                  : "bg-white/[0.06] text-pearl-500 cursor-not-allowed",
              )}
              aria-label={editing ? "Save edit" : "Send message"}
            >
              <Send size={13} />
              {sending ? "…" : editing ? "Save" : "Send"}
            </button>
          </div>
        </div>
      </div>
    </div>
    </>
  );
}

function MessageBubble({
  id,
  body,
  mine,
  ts,
  seen,
  edited,
  pinned,
  grouped,
  replyTo,
  onDelete,
  onOpenImage,
  onReply,
  onEdit,
  onPin,
  onForward,
  onHide,
}: {
  id: string;
  body: string;
  mine: boolean;
  ts: number;
  seen: boolean;
  edited: boolean;
  pinned: boolean;
  // Consecutive messages from the same sender within 4 minutes render
  // tight against the previous one; independent messages get vertical
  // breathing room. See ConversationView.groupedWithPrev.
  grouped: boolean;
  // When set, this message is a reply and the parent is rendered as a
  // small quote card stacked above the body. Null when either the
  // parent has been deleted or the reply pre-dates thread history.
  replyTo: ThreadMessage | null;
  onDelete: (id: string) => void;
  onOpenImage: (src: string) => void;
  onReply: (m: {
    id: string;
    body: string;
    fromUserId: string;
    fromMe: boolean;
  }) => void;
  onEdit: (m: { id: string; body: string }) => void;
  onPin: (id: string, nextPinned: boolean) => void;
  onForward: (id: string) => void;
  onHide: (id: string) => void;
}) {
  // Strip the reply sentinel before parsing rich-message shapes — a
  // reply to a track share is still a reply, not a track share itself.
  const reply = parseReplyBody(body);
  const inner = reply ? reply.body : body;
  const track = parseTrackBody(inner);
  const image = parseImageBody(inner);
  const editable = !track && !image;

  const meta = (
    <div
      className={cn(
        "mt-1 text-[10.5px] tabular-nums flex items-center gap-1.5 px-1",
        mine ? "text-iris-200/80 justify-end" : "text-pearl-500 justify-start",
      )}
    >
      {formatTs(ts)}
      {edited && <span>· edited</span>}
      {mine && seen && <span>· seen</span>}
    </div>
  );

  const actions = (
    <MessageActions
      body={body}
      mine={mine}
      editable={editable}
      pinned={pinned}
      onCopy={() => {
        const text = track
          ? `${track.title} — ${track.artist}`
          : image
            ? image.src
            : inner;
        void navigator.clipboard?.writeText(text);
      }}
      onReply={() =>
        onReply({ id, body: inner, fromUserId: mine ? "" : id, fromMe: mine })
      }
      onEdit={() => onEdit({ id, body: inner })}
      onPin={() => onPin(id, !pinned)}
      onForward={() => onForward(id)}
      onHide={() => onHide(id)}
      onDelete={() => onDelete(id)}
    />
  );

  const quote = replyTo && <ReplyQuote replyTo={replyTo} mine={mine} />;

  // Track and image break out of the plain text bubble chrome — they
  // have their own visual container inside a compact wrapper.
  if (track || image) {
    return (
      <div
        className={cn(
          "group relative flex flex-col",
          mine ? "items-end" : "items-start",
          grouped ? "mt-0.5" : "mt-2",
        )}
      >
        <div className={cn("relative", mine ? "self-end" : "self-start")}>
          {quote}
          {track && <TrackShareCard track={track} mine={mine} />}
          {image && <ImageAttachment src={image.src} onOpen={onOpenImage} />}
          {actions}
        </div>
        {meta}
      </div>
    );
  }

  return (
    <div
      className={cn(
        "group flex",
        mine ? "justify-end" : "justify-start",
        grouped ? "mt-0.5" : "mt-2",
      )}
    >
      <div
        className={cn(
          "relative max-w-[min(78%,520px)] px-3.5 py-2 text-[13.5px] leading-relaxed rounded-2xl",
          mine
            ? "bg-iris-500/25 border border-iris-500/30 text-pearl-50 rounded-br-md"
            : "bg-white/[0.045] border border-white/[0.06] text-pearl-100 rounded-bl-md",
        )}
      >
        {quote && <div className="mb-1.5">{quote}</div>}
        <div className="whitespace-pre-wrap break-words">{inner}</div>
        {actions}
        <div
          className={cn(
            "mt-1 text-[10.5px] tabular-nums flex items-center gap-1.5",
            mine ? "text-iris-200/80 justify-end" : "text-pearl-500 justify-start",
          )}
        >
          {formatTs(ts)}
          {edited && <span>· edited</span>}
          {pinned && (
            <span className="inline-flex items-center gap-0.5" title="Pinned">
              · <Pin size={9} className="inline" />
            </span>
          )}
          {mine && seen && <span>· seen</span>}
        </div>
      </div>
    </div>
  );
}

/**
 * Hover-shown ⋯ menu attached to a single message. Copy is always
 * available; Delete only shows on the sender's own messages and wipes
 * the row for both parties through the `dm:delete` socket event.
 */
function MessageActions({
  mine,
  editable,
  pinned,
  onCopy,
  onReply,
  onEdit,
  onPin,
  onForward,
  onHide,
  onDelete,
}: {
  body: string;
  mine: boolean;
  // Edit is text-only. Track shares, images, and stickers are
  // whole-shape messages — rewriting the sentinel would be confusing.
  editable: boolean;
  pinned: boolean;
  onCopy: () => void;
  onReply: () => void;
  onEdit: () => void;
  onPin: () => void;
  onForward: () => void;
  onHide: () => void;
  onDelete: () => void;
}) {
  return (
    <div
      className={cn(
        "absolute top-1/2 -translate-y-1/2 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity",
        mine ? "right-full mr-2" : "left-full ml-2",
      )}
    >
      <DropdownMenu.Root>
        <DropdownMenu.Trigger asChild>
          <button
            type="button"
            aria-label="Message options"
            className="h-7 w-7 grid place-items-center rounded-full bg-ink-900 border border-white/[0.08] text-pearl-400 hover:text-pearl-100 hover:bg-white/[0.06] shadow-md"
          >
            <MoreHorizontal size={13} />
          </button>
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            align={mine ? "start" : "end"}
            sideOffset={4}
            className="z-50 min-w-[190px] card-elevated rounded-xl shadow-lg overflow-hidden p-1"
          >
            <DropdownMenu.Item
              onSelect={onReply}
              className="flex items-center gap-2 px-2.5 py-2 rounded-md text-[12.5px] text-pearl-100 cursor-pointer outline-none data-[highlighted]:bg-white/[0.06]"
            >
              <CornerUpLeft size={13} className="text-pearl-400" />
              Reply
            </DropdownMenu.Item>
            <DropdownMenu.Item
              onSelect={onForward}
              className="flex items-center gap-2 px-2.5 py-2 rounded-md text-[12.5px] text-pearl-100 cursor-pointer outline-none data-[highlighted]:bg-white/[0.06]"
            >
              <ForwardIcon size={13} className="text-pearl-400" />
              Forward
            </DropdownMenu.Item>
            <DropdownMenu.Item
              onSelect={onPin}
              className="flex items-center gap-2 px-2.5 py-2 rounded-md text-[12.5px] text-pearl-100 cursor-pointer outline-none data-[highlighted]:bg-white/[0.06]"
            >
              {pinned ? (
                <PinOff size={13} className="text-pearl-400" />
              ) : (
                <Pin size={13} className="text-pearl-400" />
              )}
              {pinned ? "Unpin" : "Pin"}
            </DropdownMenu.Item>
            <DropdownMenu.Item
              onSelect={onCopy}
              className="flex items-center gap-2 px-2.5 py-2 rounded-md text-[12.5px] text-pearl-100 cursor-pointer outline-none data-[highlighted]:bg-white/[0.06]"
            >
              <CopyIcon size={13} className="text-pearl-400" />
              Copy
            </DropdownMenu.Item>
            {mine && editable && (
              <DropdownMenu.Item
                onSelect={onEdit}
                className="flex items-center gap-2 px-2.5 py-2 rounded-md text-[12.5px] text-pearl-100 cursor-pointer outline-none data-[highlighted]:bg-white/[0.06]"
              >
                <Pencil size={13} className="text-pearl-400" />
                Edit
              </DropdownMenu.Item>
            )}
            <DropdownMenu.Separator className="my-1 h-px bg-white/[0.06]" />
            <DropdownMenu.Item
              onSelect={onHide}
              className="flex items-center gap-2 px-2.5 py-2 rounded-md text-[12.5px] text-pearl-200 cursor-pointer outline-none data-[highlighted]:bg-white/[0.06]"
            >
              <EyeOff size={13} className="text-pearl-400" />
              Delete for me
            </DropdownMenu.Item>
            {mine && (
              <DropdownMenu.Item
                onSelect={onDelete}
                className="flex items-center gap-2 px-2.5 py-2 rounded-md text-[12.5px] text-blush-300 cursor-pointer outline-none data-[highlighted]:bg-blush-500/10"
              >
                <Trash2 size={13} />
                Delete for everyone
              </DropdownMenu.Item>
            )}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
      </DropdownMenu.Root>
    </div>
  );
}

/**
 * Clickable share card that plays or enqueues the shared track on click.
 * We resolve the actual audio through `/api/search` (title + artist) so
 * the recipient still gets a working stream even if the exact URL the
 * sender was hearing has since expired.
 */
/**
 * Small quote card stacked at the top of a reply. Shows just enough of
 * the parent — one line of collapsed body plus the sender label — so
 * the reader can tell what is being answered without scrolling back up.
 */
function ReplyQuote({
  replyTo,
  mine,
}: {
  replyTo: ThreadMessage;
  mine: boolean;
}) {
  // Collapse rich-message bodies to a friendly label rather than the raw
  // sentinel. A reply that says "Playing 'X'" beats one that says
  // ":track:X|Y".
  const innerReply = parseReplyBody(replyTo.body);
  const trueBody = innerReply ? innerReply.body : replyTo.body;
  const track = parseTrackBody(trueBody);
  const image = parseImageBody(trueBody);
  const label = track
    ? `♪ ${track.title} — ${track.artist}`
    : image
      ? "📷 Photo"
      : trueBody.replace(/\s+/g, " ").trim();
  return (
    <div
      className={cn(
        "rounded-lg border-l-2 pl-2.5 pr-2 py-1 mb-1 text-[11.5px] max-w-full",
        mine
          ? "border-iris-300/60 bg-iris-500/10 text-pearl-100"
          : "border-white/30 bg-white/[0.04] text-pearl-100",
      )}
    >
      <div className="text-[10.5px] uppercase tracking-[0.12em] text-pearl-500 leading-tight">
        Replying to
      </div>
      <div className="truncate leading-snug">{label || "Message"}</div>
    </div>
  );
}

function TrackShareCard({ track, mine }: { track: TrackShare; mine: boolean }) {
  const [busy, setBusy] = useState(false);
  const push = useToasts((s) => s.push);
  const playTrack = usePlayer((s) => s.playTrack);
  const loadTrack = usePlayer((s) => s.loadTrack);
  const addToQueue = usePlayer((s) => s.addToQueue);
  const current = usePlayer((s) => s.tracks[s.currentId]);
  const hasCurrent = !!(current && (current.streamUrl || current.previewUrl));

  const activate = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    try {
      const query = `${track.title} ${track.artist}`.trim();
      const body = await api<{ songs: Song[] }>(
        `/api/search?q=${encodeURIComponent(query)}`,
      );
      const song = (body.songs ?? []).find(
        (s) => s.streamUrl || s.previewUrl,
      );
      if (!song) {
        push({
          title: "Couldn't find the track",
          detail: "It might have been pulled from every source.",
          kind: "error",
        });
        return;
      }
      loadTrack(song);
      if (hasCurrent) {
        addToQueue(song.id);
        push({ title: "Added to queue", detail: song.title, kind: "queue" });
      } else {
        playTrack(song);
        push({ title: `Playing "${song.title}"`, kind: "song" });
      }
    } catch {
      push({
        title: "Couldn't resolve",
        detail: "Search failed. Try again in a moment.",
        kind: "error",
      });
    } finally {
      setBusy(false);
    }
  }, [busy, track, hasCurrent, loadTrack, playTrack, addToQueue, push]);

  return (
    <button
      type="button"
      onClick={activate}
      disabled={busy}
      className={cn(
        "text-left rounded-2xl border px-3 py-2.5 flex items-center gap-3 min-w-[240px] max-w-[320px] transition-colors",
        mine
          ? "bg-iris-500/25 border-iris-500/30 hover:bg-iris-500/30 rounded-br-md"
          : "bg-white/[0.045] border-white/[0.06] hover:bg-white/[0.08] rounded-bl-md",
      )}
    >
      <div
        className={cn(
          "h-10 w-10 shrink-0 rounded-lg grid place-items-center",
          mine ? "bg-iris-400/25 text-iris-100" : "bg-white/[0.08] text-pearl-100",
        )}
      >
        {hasCurrent ? <ListPlus size={16} /> : <Play size={16} fill="currentColor" />}
      </div>
      <div className="min-w-0 flex-1">
        <div className="text-[13px] text-pearl-50 truncate font-medium">
          {track.title}
        </div>
        <div className="text-[11.5px] text-pearl-400 truncate flex items-center gap-1">
          <Music size={10} className="shrink-0" />
          {track.artist}
        </div>
      </div>
      <span className="text-[11px] uppercase tracking-[0.14em] text-pearl-500 shrink-0">
        {busy ? "…" : hasCurrent ? "Queue" : "Play"}
      </span>
    </button>
  );
}

function ImageAttachment({
  src,
  onOpen,
}: {
  src: string;
  onOpen: (src: string) => void;
}) {
  // Aiming roughly for a chat-app photo bubble: wide enough to see
  // detail, capped so a portrait phone photo doesn't take over the
  // conversation. Click opens the lightbox for the full-size view.
  return (
    <button
      type="button"
      onClick={() => onOpen(src)}
      aria-label="Open image"
      className="rounded-2xl overflow-hidden border border-white/[0.06] max-w-[420px] block hover:border-white/[0.14] transition-colors cursor-zoom-in"
    >
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={src}
        alt="Attached"
        className="w-full h-auto max-h-[480px] object-cover block select-none"
        draggable={false}
      />
    </button>
  );
}

function Lightbox({ src, onClose }: { src: string; onClose: () => void }) {
  return (
    <div
      role="dialog"
      aria-label="Photo viewer"
      className="fixed inset-0 z-[60] bg-ink-950/85 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in-0"
      onClick={onClose}
    >
      <button
        type="button"
        onClick={onClose}
        aria-label="Close"
        className="absolute top-4 right-4 h-9 w-9 grid place-items-center rounded-full bg-white/[0.06] border border-white/[0.1] text-pearl-100 hover:bg-white/[0.12]"
      >
        <X size={16} />
      </button>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={src}
        alt="Full-size photo"
        onClick={(e) => e.stopPropagation()}
        className="max-w-[92vw] max-h-[88vh] object-contain rounded-xl shadow-2xl select-none"
        draggable={false}
      />
    </div>
  );
}

function FirstMessageHint({ person }: { person: PersonCard }) {
  return (
    <div className="h-full grid place-items-center text-center px-6">
      <div>
        <div className="mx-auto h-16 w-16 rounded-full overflow-hidden">
          <Avatar name={person.name} src={person.avatarData ?? undefined} size={64} />
        </div>
        <div className="mt-4 text-[15px] text-pearl-50 font-medium">
          Say hi to {firstName(person.name)}.
        </div>
        <div className="mt-1 text-[12px] text-pearl-400 max-w-[260px] mx-auto">
          This is the start of your conversation. Messages deliver in real time.
        </div>
      </div>
    </div>
  );
}

/**
 * Modal picker for forwarding a message. Populates from the DM inbox
 * (people the caller has talked with before) so the common case — send
 * this to a friend — is one tap. A search box widens the pool to any
 * user via /api/people.
 *
 * Forward strips a `:reply:` prefix off the body before re-sending —
 * the parent that reply pointed to is not in the recipient's thread,
 * so leaving the sentinel in would render as "Replying to Message"
 * with no real target.
 */
function ForwardDialog({
  message,
  onClose,
}: {
  message: ThreadMessage;
  onClose: () => void;
}) {
  const push = useToasts((s) => s.push);
  const [q, setQ] = useState("");
  const [debounced, setDebounced] = useState("");
  const [threads, setThreads] = useState<InboxThread[] | null>(null);
  const [searchResults, setSearchResults] = useState<PersonCard[] | null>(null);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => setDebounced(q.trim()), 220);
    return () => clearTimeout(t);
  }, [q]);

  useEffect(() => {
    let cancelled = false;
    api<{ threads: InboxThread[] }>("/api/dm/threads")
      .then((b) => {
        if (!cancelled) setThreads(b.threads);
      })
      .catch(() => {
        if (!cancelled) setThreads([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!debounced) {
      setSearchResults(null);
      return;
    }
    let cancelled = false;
    api<PeopleResponse>(
      `/api/people?tab=discover&q=${encodeURIComponent(debounced)}`,
    )
      .then((b) => {
        if (!cancelled) setSearchResults(b.people);
      })
      .catch(() => {
        if (!cancelled) setSearchResults([]);
      });
    return () => {
      cancelled = true;
    };
  }, [debounced]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !sending) onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [sending, onClose]);

  const forward = useCallback(
    (peer: { handle: string; name: string }) => {
      const socket = getSocket();
      if (!socket.connected) {
        socket.connect();
        push({ title: "Reconnecting…", detail: "Try forwarding in a moment." });
        return;
      }
      // Strip reply sentinel — see the comment on this component. The
      // rest of the body (including track / image sentinels) forwards
      // untouched so the recipient sees the same rich message.
      const reply = parseReplyBody(message.body);
      const outbound = reply ? reply.body : message.body;
      setSending(true);
      let resolved = false;
      const timeout = setTimeout(() => {
        if (resolved) return;
        resolved = true;
        setSending(false);
        push({ title: "Forward stuck", detail: "No reply from the server." });
      }, 8000);
      socket.emit("dm:send", peer.handle, outbound, (ok, _msg, error) => {
        if (resolved) return;
        resolved = true;
        clearTimeout(timeout);
        setSending(false);
        if (!ok) {
          push({
            title: "Couldn't forward",
            detail:
              error === "blocked"
                ? `${peer.name} has you blocked.`
                : error === "rate_limited"
                  ? "Slow down a bit."
                  : error ?? "Try again.",
            kind: "error",
          });
          return;
        }
        push({
          title: `Forwarded to ${firstName(peer.name)}`,
          kind: "success",
        });
        onClose();
      });
    },
    [message, push, onClose],
  );

  const list: {
    id: string;
    handle: string;
    name: string;
    avatarData: string | null;
    hint?: string;
  }[] = debounced
    ? (searchResults ?? []).map((p) => ({
        id: p.id,
        handle: p.handle,
        name: p.name,
        avatarData: p.avatarData,
        hint: `@${p.handle}`,
      }))
    : (threads ?? []).map((t) => ({
        id: t.peer.id,
        handle: t.peer.handle,
        name: t.peer.name,
        avatarData: t.peer.avatarData,
        hint: `@${t.peer.handle}`,
      }));

  const empty = debounced
    ? searchResults !== null && searchResults.length === 0
    : threads !== null && threads.length === 0;

  return (
    <div
      role="dialog"
      aria-label="Forward message"
      className="fixed inset-0 z-[70] bg-ink-950/70 backdrop-blur-sm flex items-center justify-center p-4 animate-in fade-in-0"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-md card-elevated rounded-2xl shadow-lg overflow-hidden flex flex-col max-h-[80vh]"
      >
        <div className="p-4 border-b border-white/[0.06] flex items-center gap-3">
          <div className="h-9 w-9 rounded-lg grid place-items-center bg-iris-500/15 text-iris-200 shrink-0">
            <ForwardIcon size={16} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[13px] text-pearl-50 font-medium leading-tight">
              Forward message
            </div>
            <div className="text-[11px] text-pearl-400 truncate mt-0.5">
              {previewLabel(message.body)}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="h-8 w-8 grid place-items-center rounded-full text-pearl-400 hover:text-pearl-100 hover:bg-white/[0.06]"
          >
            <X size={14} />
          </button>
        </div>

        <div className="p-3 border-b border-white/[0.06]">
          <div className="rounded-xl bg-white/[0.03] border border-white/[0.06] px-3 py-2 flex items-center gap-2 focus-within:border-iris-500/40">
            <SearchIcon size={13} className="text-pearl-400 shrink-0" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search name or @handle…"
              className="flex-1 bg-transparent outline-none text-[12.5px] text-pearl-50 placeholder:text-pearl-500"
              autoFocus
            />
            {q && (
              <button
                onClick={() => setQ("")}
                aria-label="Clear"
                className="h-6 w-6 grid place-items-center rounded-full text-pearl-400 hover:text-pearl-100 hover:bg-white/[0.06]"
              >
                <X size={11} />
              </button>
            )}
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto p-2">
          {list.length === 0 && !empty ? (
            <div className="py-10 text-center text-[12px] text-pearl-500">
              Loading…
            </div>
          ) : empty ? (
            <div className="py-10 text-center">
              <div className="text-[13px] text-pearl-100">
                {debounced ? `No one matches "${debounced}"` : "No conversations yet"}
              </div>
              <div className="mt-1 text-[11px] text-pearl-400">
                {debounced ? "Try a different query." : "Search for someone by handle."}
              </div>
            </div>
          ) : (
            <ul className="space-y-0.5">
              {list.map((p) => (
                <li key={p.id}>
                  <button
                    type="button"
                    onClick={() => forward(p)}
                    disabled={sending}
                    className="w-full rounded-xl border border-transparent hover:bg-white/[0.04] hover:border-white/[0.06] p-2.5 flex items-center gap-3 transition-colors disabled:opacity-50 text-left"
                  >
                    <Avatar name={p.name} src={p.avatarData ?? undefined} size={36} />
                    <div className="min-w-0 flex-1">
                      <div className="text-[12.5px] text-pearl-50 truncate">
                        {p.name}
                      </div>
                      <div className="text-[10.5px] text-pearl-500 truncate">
                        {p.hint}
                      </div>
                    </div>
                    <ForwardIcon size={13} className="text-pearl-500 shrink-0" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

function EmptyConversation({ onDiscover }: { onDiscover: () => void }) {
  return (
    <div className="card rounded-2xl flex-1 min-h-0 flex items-center justify-center p-8">
      <div className="text-center max-w-sm">
        <div className="mx-auto h-16 w-16 rounded-2xl grid place-items-center bg-iris-500/[0.08] border border-iris-500/20">
          <MessageCircle size={22} className="text-iris-300" />
        </div>
        <h2 className="mt-5 text-[20px] font-display font-semibold text-pearl-50 tracking-tight">
          Start a conversation
        </h2>
        <p className="mt-2 text-[13px] text-pearl-400 leading-relaxed">
          Pick someone from your people list and start listening together.
          You can share the track you&apos;re playing right from the composer.
        </p>
        <button
          onClick={onDiscover}
          className="mt-6 inline-flex items-center gap-2 h-9 px-4 rounded-full bg-iris-500/15 border border-iris-500/30 text-iris-200 hover:bg-iris-500/25 text-[12.5px] transition-colors"
        >
          <Sparkles size={13} />
          Discover people
        </button>
      </div>
    </div>
  );
}

/* ─────────────────────────── Signed-out state ─────────────────────── */

function SignedOutState() {
  return (
    <SignInGate
      icon={Users}
      title="Sign in to chat"
      body="Messages, friends and follows live on your account."
    />
  );
}

/* ─────────────────────────── Helpers ──────────────────────────────── */

/**
 * Client-side downscale so an attached photo does not send megabytes to
 * the upload endpoint. Reads the file, draws into an off-screen canvas
 * capped at `maxSide`, exports JPEG at `quality`, returns the resulting
 * Blob (ready for `FormData.append`). Chromium refuses to encode a
 * canvas that is 0×0, so the min bound of 1 guards against degenerate
 * inputs — a broken file the decoder fails silently on gives us a
 * 0-sized image otherwise.
 */
async function resizeImageToJpegBlob(
  file: File,
  maxSide: number,
  quality: number,
): Promise<Blob> {
  if (!file.type.startsWith("image/")) {
    throw new Error("Not an image.");
  }
  const bitmap = await createImageBitmap(file).catch(async () => {
    // Safari < 17 needs the URL.createObjectURL path.
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await new Promise<void>((res, rej) => {
        img.onload = () => res();
        img.onerror = () => rej(new Error("Decode failed."));
      });
      return img as unknown as ImageBitmap;
    } finally {
      URL.revokeObjectURL(url);
    }
  });
  const w = (bitmap as ImageBitmap).width ?? 0;
  const h = (bitmap as ImageBitmap).height ?? 0;
  if (!w || !h) throw new Error("Empty image.");
  const scale = Math.min(1, maxSide / Math.max(w, h));
  const outW = Math.max(1, Math.round(w * scale));
  const outH = Math.max(1, Math.round(h * scale));
  const canvas = document.createElement("canvas");
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas unavailable.");
  ctx.drawImage(bitmap as CanvasImageSource, 0, 0, outW, outH);
  return await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error("Encode failed."))),
      "image/jpeg",
      quality,
    );
  });
}

function formatTs(ms: number) {
  const d = new Date(ms);
  return `${d.getHours().toString().padStart(2, "0")}:${d.getMinutes().toString().padStart(2, "0")}`;
}

// Compact "5m", "2h", "3d", or a date for older messages. Used by the
// inbox row where a full timestamp would fight for room with the peer
// name and preview.
function formatRelative(ms: number): string {
  const diff = Date.now() - ms;
  const min = Math.round(diff / 60000);
  if (min < 1) return "now";
  if (min < 60) return `${min}m`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${hr}h`;
  const day = Math.round(hr / 24);
  if (day < 7) return `${day}d`;
  const d = new Date(ms);
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function dayLabel(ms: number): string {
  const d = new Date(ms);
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  const sameDay = (a: Date, b: Date) =>
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate();
  if (sameDay(d, today)) return "Today";
  if (sameDay(d, yesterday)) return "Yesterday";
  return d.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: d.getFullYear() === today.getFullYear() ? undefined : "numeric",
  });
}

function groupByDay(messages: ThreadMessage[]): { day: string; messages: ThreadMessage[] }[] {
  const groups: { day: string; messages: ThreadMessage[] }[] = [];
  for (const m of messages) {
    const label = dayLabel(m.createdAt);
    const last = groups[groups.length - 1];
    if (last && last.day === label) last.messages.push(m);
    else groups.push({ day: label, messages: [m] });
  }
  return groups;
}
