/** Shared event catalogue. Keep in sync between server and client. */

export type PublicMember = {
  userId: string;
  handle: string;
  name: string;
  role: "host" | "moderator" | "member";
  micMuted: boolean;
  inVoice: boolean;
  isSpeaking: boolean;
};

export type ChatEvent = {
  id: string;
  roomId: string;
  userId: string | null;
  handle?: string;
  name?: string;
  kind: "text" | "emoji" | "system";
  body: string;
  createdAt: number;
};

/**
 * A queue entry carried over the wire. Includes the track metadata so
 * clients that just joined can render immediately without a second fetch.
 */
export type QueueEntry = {
  id: string;
  trackId: string;
  approved: boolean;
  addedByUserId: string;
  position: number;
  track: TrackMeta;
};

export type TrackMeta = {
  id: string;
  title: string;
  artist: string;
  album: string;
  durationSec: number;
  artworkUrl?: string;
  /**
   * How the client should resolve the audio bytes. For a query-based
   * resolver this is `/api/tracks/stream?q=<title>+<artist>`; iTunes 30s
   * previews are stored in previewUrl as a fallback.
   */
  streamQuery: string;
  previewUrl?: string;
};

/**
 * Shared playback state broadcast on every tick. The track metadata rides
 * along so all clients can render "now playing" without needing to have
 * subscribed to earlier events.
 */
export type PlaybackState = {
  track: TrackMeta | null;
  positionMs: number;
  serverTime: number; // ms since epoch on server, for clock drift correction
  isPlaying: boolean;
  /**
   * When true, `playback:next` (auto-fired by the host client at end-of-song)
   * restarts the current track from 0 instead of popping the queue. Held in
   * memory on the server per room; resets to false on server restart.
   */
  loop: boolean;
};

/**
 * Payload the client sends when adding a track to the queue. The server
 * upserts this into the `tracks` table so we never have to trust that a
 * given trackId already exists.
 */
export type QueueAddPayload = {
  id: string;
  title: string;
  artist: string;
  album?: string;
  durationSec: number;
  artworkUrl?: string;
  previewUrl?: string;
};

/* ─── Client → Server ─── */
export interface ClientToServer {
  /**
   * `inviteCode` is required for private rooms unless the caller already has
   * a membership row (or owns the room). Public rooms ignore it.
   */
  "room:join": (
    roomId: string,
    inviteCode: string | null,
    ack: (ok: boolean, error?: string) => void,
  ) => void;
  "room:leave": (roomId: string) => void;
  "chat:send": (roomId: string, body: string, kind: "text" | "emoji") => void;
  "voice:toggle": (roomId: string, inVoice: boolean, micMuted: boolean) => void;
  "playback:seek": (roomId: string, positionMs: number) => void;
  "playback:toggle": (roomId: string, isPlaying: boolean) => void;
  "playback:next": (roomId: string) => void;
  "playback:loop": (roomId: string, loop: boolean) => void;
  "queue:add": (roomId: string, track: QueueAddPayload, suggest: boolean) => void;
  "queue:approve": (roomId: string, queueRowId: string) => void;
  "queue:remove": (roomId: string, queueRowId: string) => void;
  /**
   * Send a direct message to `toHandle`. Ack fires once the row is
   * persisted so the composer can clear its draft on confirmed delivery
   * instead of the more optimistic UI pattern.
   */
  "dm:send": (
    toHandle: string,
    body: string,
    ack: (ok: boolean, message?: DMMessage, error?: string) => void,
  ) => void;
  /** Mark every message from that user to me as read, right now. */
  "dm:read": (fromHandle: string) => void;
  /**
   * Delete a DM the caller sent. Only the sender is authorised — the
   * server verifies the row's `from_user_id` matches the socket's
   * user id before wiping. On success both parties receive a
   * `dm:deleted` broadcast so any open thread strips the row.
   */
  "dm:delete": (
    messageId: string,
    ack: (ok: boolean, error?: string) => void,
  ) => void;
  /**
   * Rewrite the body of a DM the caller sent. `editedAt` is stamped on
   * the row and the payload is broadcast to both parties so open
   * threads swap the text and show an "(edited)" indicator without a
   * refresh.
   */
  "dm:edit": (
    messageId: string,
    newBody: string,
    ack: (ok: boolean, error?: string) => void,
  ) => void;
  /**
   * Pin or unpin a DM. Either party in the thread may pin — the pin is
   * a bookmark on the conversation, not a one-sided privilege.
   * `pinned=true` stamps `pinnedAt`, `false` clears it. Both parties
   * receive a `dm:pinned` echo so the marker updates in real time.
   */
  "dm:pin": (
    messageId: string,
    pinned: boolean,
    ack: (ok: boolean, error?: string) => void,
  ) => void;
}

export type DMMessage = {
  id: string;
  fromUserId: string;
  fromHandle: string;
  fromName: string;
  toUserId: string;
  body: string;
  createdAt: number;
  readAt: number | null;
};

export type PresenceUpdate = {
  userId: string;
  handle: string;
  online: boolean;
};

/* ─── Server → Client ─── */
export interface ServerToClient {
  "room:snapshot": (payload: {
    roomId: string;
    members: PublicMember[];
    queue: QueueEntry[];
    playback: PlaybackState;
    recentChat: ChatEvent[];
  }) => void;
  "room:presence": (payload: { roomId: string; members: PublicMember[] }) => void;
  "chat:message": (msg: ChatEvent) => void;
  "queue:updated": (payload: { roomId: string; queue: QueueEntry[] }) => void;
  "playback:tick": (payload: { roomId: string; playback: PlaybackState }) => void;
  "toast": (payload: { title: string; detail?: string; kind?: string }) => void;
  "error": (payload: { code: string; detail?: string }) => void;
  /** Broadcast when a new DM lands in an inbox the socket owns. */
  "dm:message": (msg: DMMessage) => void;
  /**
   * Broadcast when a DM is deleted by its sender. Both parties get
   * the same event so any thread window on either side strips the
   * row without a second fetch.
   */
  "dm:deleted": (payload: { id: string }) => void;
  /**
   * Broadcast when a DM is edited by its sender. The `editedAt`
   * stamp lets the recipient render the "(edited)" indicator with
   * the correct timestamp.
   */
  "dm:edited": (payload: { id: string; body: string; editedAt: number }) => void;
  /**
   * Broadcast when a DM is pinned or unpinned. `pinnedAt = null`
   * signals an unpin so the client clears the marker.
   */
  "dm:pinned": (payload: { id: string; pinnedAt: number | null }) => void;
  /**
   * Presence transitions for one user. Emitted globally (small user base
   * for now); a real fanout would target follower-of + friend-of rooms.
   */
  "presence:update": (payload: PresenceUpdate) => void;
  /** Nudge for the sidebar badge — a fresh unread count for the caller. */
  "notify:unread": (payload: { dm: number; notifications: number }) => void;
}

export type InterServerEvents = Record<string, never>;
export type SocketData = {
  userId: string;
  handle: string;
  name: string;
  /**
   * DB session row id. Kept on the socket so a background sweep can notice
   * that the session was revoked (logout, password reset) and drop the
   * connection instead of letting it keep realtime access until it happens
   * to disconnect on its own.
   */
  sessionId: string;
};
