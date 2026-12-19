import {
  pgTable,
  text,
  timestamp,
  integer,
  boolean,
  varchar,
  index,
  uniqueIndex,
  primaryKey,
  jsonb,
  pgEnum,
  check,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { relations } from "drizzle-orm";
import { createId } from "@paralleldrive/cuid2";

/* ─── Enums ───────────────────────────────────────────────────────────── */

export const visibilityEnum = pgEnum("room_visibility", ["public", "private", "friends"]);
export const roleEnum = pgEnum("room_role", ["host", "moderator", "member"]);
export const messageKindEnum = pgEnum("message_kind", ["text", "emoji", "system"]);
export const playlistVisibilityEnum = pgEnum("playlist_visibility", ["public", "unlisted", "private"]);

/* ─── Users ───────────────────────────────────────────────────────────── */

export const users = pgTable(
  "users",
  {
    id: text("id").primaryKey().$defaultFn(() => createId()),
    email: varchar("email", { length: 254 }).notNull(),
    emailVerifiedAt: timestamp("email_verified_at", { withTimezone: true }),
    handle: varchar("handle", { length: 32 }).notNull(),
    name: varchar("name", { length: 80 }).notNull(),
    // Nullable so accounts created via a third-party identity provider
    // (Google, ...) can exist without a local password. The reset-password
    // flow can set one later if the user wants both sign-in paths.
    passwordHash: text("password_hash"),
    // Google `sub` claim — the stable, opaque user id from Google. Kept
    // separate from `email` because a user can change their email inside
    // their Google account; the `sub` never changes. NULL for accounts
    // that only ever signed up with a password.
    googleId: varchar("google_id", { length: 32 }),
    avatarSeed: varchar("avatar_seed", { length: 64 }),
    // Base64-encoded image data URL, e.g. `data:image/jpeg;base64,...`. Kept
    // small (~15KB, 256px JPEG) by client-side canvas resize before upload.
    // Storing inline in the row avoids a separate file-serving layer at this
    // scale — swap to R2/S3 if we ever cross a few thousand users.
    avatarData: text("avatar_data"),
    // Profile banner. Two mutually-exclusive sources, checked in this order at
    // render time: an uploaded image (`bannerData`, same base64 convention as
    // the avatar but a wider crop) wins; otherwise a named gradient preset
    // (`bannerColor`, e.g. "aurora" — see lib/banners.ts); otherwise the page
    // falls back to a gradient seeded on the handle. Both nullable so existing
    // rows keep their seeded backdrop until the user picks one.
    bannerData: text("banner_data"),
    bannerColor: varchar("banner_color", { length: 32 }),
    // Playback quality preference — the ytdl bridge picks an `abr` ceiling
    // from this. `"auto"` = follow the browser's Network Information API
    // (WiFi → high, cellular → low).
    preferredQuality: varchar("preferred_quality", { length: 16 }).notNull().default("high"),
    // Ordered list of badge slugs the user has earned. Simple string enum in
    // application code (`"founder"`, later `"premium"`, `"verified"`, ...).
    badges: jsonb("badges").$type<string[]>().notNull().default([]),
    mfaEnabled: boolean("mfa_enabled").notNull().default(false),
    // AES-256-GCM ciphertext produced by lib/auth/crypto.ts — never a raw
    // TOTP secret. A DB dump alone cannot mint valid codes.
    mfaSecret: text("mfa_secret"),
    failedLoginCount: integer("failed_login_count").notNull().default(0),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    emailIdx: uniqueIndex("users_email_idx").on(t.email),
    handleIdx: uniqueIndex("users_handle_idx").on(t.handle),
    // Postgres treats NULLs as distinct, so multiple password-only users
    // with NULL google_id share this index without conflict.
    googleIdIdx: uniqueIndex("users_google_id_idx").on(t.googleId),
    // Belt-and-braces guard on `preferred_quality` — the Zod schema on the
    // PATCH route rejects anything outside {low, high, auto}, but a DB
    // constraint means the guarantee holds even for a bad migration, a
    // direct SQL fix in prod, or a future admin tool. Cheap insurance.
    preferredQualityCheck: check(
      "users_preferred_quality_check",
      sql`${t.preferredQuality} IN ('low', 'high', 'auto')`,
    ),
  }),
);

/* ─── Sessions (iron-session stores in cookie; we ALSO store an id here
     so we can revoke on the server without waiting for cookie expiry) ─ */

export const sessions = pgTable(
  "sessions",
  {
    id: text("id").primaryKey().$defaultFn(() => createId()),
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    userAgent: text("user_agent"),
    ip: varchar("ip", { length: 64 }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => ({
    userIdx: index("sessions_user_idx").on(t.userId),
    expiresIdx: index("sessions_expires_idx").on(t.expiresAt),
  }),
);

/* ─── One-time tokens (verify email, reset password) ─────────────────── */

export const verificationTokens = pgTable(
  "verification_tokens",
  {
    id: text("id").primaryKey().$defaultFn(() => createId()),
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    kind: varchar("kind", { length: 24 }).notNull(), // "email" | "reset" | "mfa-recovery"
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    hashIdx: uniqueIndex("verification_tokens_hash_idx").on(t.tokenHash),
    userKindIdx: index("verification_tokens_user_kind_idx").on(t.userId, t.kind),
  }),
);

/* ─── Rooms ───────────────────────────────────────────────────────────── */

export const rooms = pgTable(
  "rooms",
  {
    id: text("id").primaryKey().$defaultFn(() => createId()),
    slug: varchar("slug", { length: 48 }).notNull(),
    name: varchar("name", { length: 80 }).notNull(),
    description: text("description").default(""),
    genre: varchar("genre", { length: 32 }).notNull().default("Electronic"),
    coverSeed: varchar("cover_seed", { length: 64 }),
    visibility: visibilityEnum("visibility").notNull().default("public"),
    // Unguessable secret that gates non-public rooms. The invite link carries
    // it as `?invite=<code>`; knowing only the room id/slug is NOT enough to
    // read or join a private room. Rotating it invalidates old links.
    inviteCode: varchar("invite_code", { length: 64 }).notNull().$defaultFn(() => createId() + createId()),
    maxMembers: integer("max_members").notNull().default(50),
    // "room" is a listening party; "cafe" is a real-world venue (a café,
    // bar, shop) broadcasting what's playing on its floor. Same machinery,
    // different shelf: cafés get their own directory at /cafes and show a
    // location line instead of a genre-only one.
    kind: varchar("kind", { length: 16 }).notNull().default("room"),
    location: varchar("location", { length: 80 }),
    ownerId: text("owner_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    nowPlayingTrackId: text("now_playing_track_id"),
    playbackStartedAt: timestamp("playback_started_at", { withTimezone: true }),
    playbackPositionMs: integer("playback_position_ms").notNull().default(0),
    isPlaying: boolean("is_playing").notNull().default(false),
    playbackLoop: boolean("playback_loop").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    slugIdx: uniqueIndex("rooms_slug_idx").on(t.slug),
    ownerIdx: index("rooms_owner_idx").on(t.ownerId),
    visIdx: index("rooms_visibility_idx").on(t.visibility),
  }),
);

/* ─── Room members ────────────────────────────────────────────────────── */

export const roomMembers = pgTable(
  "room_members",
  {
    roomId: text("room_id").notNull().references(() => rooms.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    role: roleEnum("role").notNull().default("member"),
    joinedAt: timestamp("joined_at", { withTimezone: true }).notNull().defaultNow(),
    leftAt: timestamp("left_at", { withTimezone: true }),
    micMuted: boolean("mic_muted").notNull().default(true),
    inVoice: boolean("in_voice").notNull().default(false),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.roomId, t.userId] }),
    userIdx: index("room_members_user_idx").on(t.userId),
  }),
);

/* ─── Tracks (cached Lavalink metadata; also seed catalogue) ─────────── */

export const tracks = pgTable(
  "tracks",
  {
    id: text("id").primaryKey(), // identifier from Lavalink or seed
    title: varchar("title", { length: 200 }).notNull(),
    artist: varchar("artist", { length: 160 }).notNull(),
    album: varchar("album", { length: 160 }).default(""),
    durationMs: integer("duration_ms").notNull(),
    /**
     * Nullable with no default. It used to default to the literal 'Search',
     * which is not a genre but a note about the row's origin — and it reached
     * the listener, because the track row renders the genre as a chip. NULL
     * says "we don't know", which is both true and something the UI can act
     * on. See drizzle/manual/0003_track_genre_default.sql.
     */
    genre: varchar("genre", { length: 32 }),
    artworkUrl: text("artwork_url"),
    source: varchar("source", { length: 32 }).notNull().default("mock"), // youtube | soundcloud | mock | tg
    sourceUri: text("source_uri"),
    encoded: text("encoded"), // Lavalink base64 track for re-play
    // Set on `source = "tg"` rows only — the site user who forwarded the
    // audio file to the AudioAX bot. `sourceUri` is then the Telegram
    // file_id we resolve to a fresh URL on every stream request; the
    // bytes themselves live on Telegram's CDN, not our disk.
    uploaderId: text("uploader_id").references(() => users.id, { onDelete: "cascade" }),
    // Telegram's content-addressed identifier for the underlying file
    // (stable across resends of the same media). Used to dedupe re-uploads.
    tgUniqueId: varchar("tg_unique_id", { length: 64 }),
    sizeBytes: integer("size_bytes"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    titleIdx: index("tracks_title_idx").on(t.title),
    artistIdx: index("tracks_artist_idx").on(t.artist),
    uploaderIdx: index("tracks_uploader_idx").on(t.uploaderId),
    tgUniqueIdx: index("tracks_tg_unique_idx").on(t.uploaderId, t.tgUniqueId),
  }),
);

/* ─── Room queue ──────────────────────────────────────────────────────── */

export const roomQueue = pgTable(
  "room_queue",
  {
    id: text("id").primaryKey().$defaultFn(() => createId()),
    roomId: text("room_id").notNull().references(() => rooms.id, { onDelete: "cascade" }),
    trackId: text("track_id").notNull().references(() => tracks.id, { onDelete: "cascade" }),
    addedByUserId: text("added_by_user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    approved: boolean("approved").notNull().default(true), // false = suggestion pending host review
    position: integer("position").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    roomPosIdx: index("room_queue_room_pos_idx").on(t.roomId, t.position),
    approvedIdx: index("room_queue_approved_idx").on(t.roomId, t.approved),
  }),
);

/* ─── Chat messages ──────────────────────────────────────────────────── */

export const messages = pgTable(
  "messages",
  {
    id: text("id").primaryKey().$defaultFn(() => createId()),
    roomId: text("room_id").notNull().references(() => rooms.id, { onDelete: "cascade" }),
    userId: text("user_id").references(() => users.id, { onDelete: "set null" }),
    kind: messageKindEnum("kind").notNull().default("text"),
    body: text("body").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    roomTimeIdx: index("messages_room_time_idx").on(t.roomId, t.createdAt),
  }),
);

/* ─── Likes ───────────────────────────────────────────────────────────── */

export const likes = pgTable(
  "likes",
  {
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    trackId: text("track_id").notNull().references(() => tracks.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.userId, t.trackId] }),
    trackIdx: index("likes_track_idx").on(t.trackId),
  }),
);

/* ─── Playlists ──────────────────────────────────────────────────────── */

export const playlists = pgTable(
  "playlists",
  {
    id: text("id").primaryKey().$defaultFn(() => createId()),
    ownerId: text("owner_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 120 }).notNull(),
    description: text("description").notNull().default(""),
    // Same convention as `users.avatarData` — base64 data URL, ~256×256, ~15KB
    // JPEG resized in the browser. Null = auto-render a gradient from coverSeed.
    coverData: text("cover_data"),
    // Deterministic seed for the fallback gradient cover. Defaults to the
    // playlist's initial name; a rename does NOT reshuffle the cover.
    coverSeed: varchar("cover_seed", { length: 64 }).notNull(),
    visibility: playlistVisibilityEnum("visibility").notNull().default("private"),
    // Optional pointer back to a Spotify (or other) import source so we can
    // dedupe re-imports and offer a "re-sync" later. Not enforced FK-style
    // — external ids drift.
    importSource: varchar("import_source", { length: 32 }),
    importSourceId: varchar("import_source_id", { length: 128 }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    ownerIdx: index("playlists_owner_idx").on(t.ownerId),
    // A single user can't reimport the same Spotify playlist twice — the
    // second call becomes an update on the existing row.
    importIdx: uniqueIndex("playlists_import_idx").on(
      t.ownerId,
      t.importSource,
      t.importSourceId,
    ),
  }),
);

export const playlistTracks = pgTable(
  "playlist_tracks",
  {
    playlistId: text("playlist_id").notNull().references(() => playlists.id, { onDelete: "cascade" }),
    trackId: text("track_id").notNull().references(() => tracks.id, { onDelete: "cascade" }),
    // Position uses gaps of 1000 so reorder ops only rewrite two rows
    // (the moved item's neighbours) instead of the whole list. When gaps
    // collapse below 2, we renumber lazily inside the reorder handler.
    position: integer("position").notNull(),
    addedByUserId: text("added_by_user_id").references(() => users.id, { onDelete: "set null" }),
    addedAt: timestamp("added_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.playlistId, t.trackId] }),
    posIdx: index("playlist_tracks_pos_idx").on(t.playlistId, t.position),
  }),
);

/* ─── Artists cache ─────────────────────────────────────────────────── */

/**
 * Server-side cache of artist profiles fetched from iTunes + Wikipedia.
 * Keyed by the same slug the URLs use so `/artists/[slug]` and the
 * `artist_follows` table can join to it cleanly. `topTracks` and `albums`
 * live in jsonb blobs — they're read together, never updated field-by-field.
 *
 * `fetchedAt` drives freshness: a row older than the API route's TTL is
 * re-fetched from upstream on the next visit and upserted here. Rows are
 * created lazily; a slug nobody ever visited simply doesn't exist.
 */
export const artists = pgTable(
  "artists",
  {
    slug: varchar("slug", { length: 160 }).primaryKey(),
    name: varchar("name", { length: 160 }).notNull(),
    image: text("image"),
    bio: text("bio"),
    bioUrl: text("bio_url"),
    // External fan counts (Deezer/etc). We keep the field for a rainy day
    // when Deezer is reachable again — until then it stays 0.
    externalFans: integer("external_fans").notNull().default(0),
    albumCount: integer("album_count").notNull().default(0),
    topTracks: jsonb("top_tracks").notNull().default([]),
    albums: jsonb("albums").notNull().default([]),
    // Which upstream(s) actually returned data — "itunes" | "wikipedia" |
    // "mixed" | "fallback". Rendered as a subtle badge on the profile
    // page and used to decide whether to show the "no rich profile" note.
    source: varchar("source", { length: 32 }).notNull().default("fallback"),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    fetchedIdx: index("artists_fetched_idx").on(t.fetchedAt),
  }),
);

/* ─── DM messages ───────────────────────────────────────────────────── */

/**
 * Direct messages. Delivered through Socket.IO in real time and persisted
 * here so a re-open of the /people chat window rehydrates the thread.
 *
 * `readAt` is only stamped when the *recipient* opens the thread — the
 * sender never sets it. That's how the notifications badge computes
 * unread counts (a message with `to_user_id = me AND read_at IS NULL`).
 */
export const dmMessages = pgTable(
  "dm_messages",
  {
    id: text("id").primaryKey().$defaultFn(() => createId()),
    fromUserId: text("from_user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    toUserId: text("to_user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    body: varchar("body", { length: 2000 }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    readAt: timestamp("read_at", { withTimezone: true }),
    // Set the first time the sender rewrites this message via `dm:edit`.
    // Null = never edited. Rendered as "(edited)" next to the timestamp.
    editedAt: timestamp("edited_at", { withTimezone: true }),
    // Set when either party pins the message via `dm:pin`. Unpinning
    // clears back to null. A thread-wide pinned index would be nice
    // eventually but at the current message counts the row-scan for
    // "everything pinned in this thread" is trivially cheap.
    pinnedAt: timestamp("pinned_at", { withTimezone: true }),
  },
  (t) => ({
    // The main thread query is "everything between two users, newest last".
    threadIdx: index("dm_messages_thread_idx").on(t.fromUserId, t.toUserId, t.createdAt),
    // Inbox scan: "unread messages TO me" — used by the notifications badge.
    unreadIdx: index("dm_messages_unread_idx").on(t.toUserId, t.readAt),
  }),
);

/* ─── User blocks ───────────────────────────────────────────────────── */

/**
 * One-way block. When A blocks B: B can no longer DM A, and A doesn't see
 * B in discover / search / friend-of-friend results. The reverse isn't
 * enforced — A can still see B if A goes looking (blocking is a personal
 * mute, not a mutual severance).
 */
export const userBlocks = pgTable(
  "user_blocks",
  {
    blockerId: text("blocker_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    blockedId: text("blocked_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.blockerId, t.blockedId] }),
    blockedIdx: index("user_blocks_blocked_idx").on(t.blockedId),
  }),
);

/* ─── Notifications ─────────────────────────────────────────────────── */

/**
 * User-facing feed items. Each row is one event surfaced in the UI: "X
 * started following you", "Y sent you a message", etc. Kept intentionally
 * narrow — richer state lives in the referenced entity, this row just
 * points at it and stamps whether the user has seen it.
 */
export const notifications = pgTable(
  "notifications",
  {
    id: text("id").primaryKey().$defaultFn(() => createId()),
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    // "follow" | "dm" | "room_invite" | … — kind is a free-form string
    // so new event types don't require a schema migration.
    kind: varchar("kind", { length: 32 }).notNull(),
    actorId: text("actor_id").references(() => users.id, { onDelete: "set null" }),
    entityId: text("entity_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    readAt: timestamp("read_at", { withTimezone: true }),
  },
  (t) => ({
    // "list newest for this user" is the only significant read pattern.
    userCreatedIdx: index("notifications_user_created_idx").on(t.userId, t.createdAt),
    unreadIdx: index("notifications_unread_idx").on(t.userId, t.readAt),
  }),
);

/* ─── User → user follows ───────────────────────────────────────────── */

/**
 * One-way follow between two accounts. Both directions rendered by the
 * UI at once give us the Instagram / Discord relationship model:
 *
 *   • follower-only (they follow you, no reciprocation)  = "follower"
 *   • following-only (you follow them, no reciprocation) = "following"
 *   • both directions                                     = "friend"
 *
 * A composite PK on (follower, followee) makes duplicate POSTs a no-op,
 * and the reverse index lets us answer "who follows me" cheaply.
 */
export const userFollows = pgTable(
  "user_follows",
  {
    followerId: text("follower_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    followeeId: text("followee_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.followerId, t.followeeId] }),
    followeeIdx: index("user_follows_followee_idx").on(t.followeeId),
  }),
);

/* ─── Followed artists ──────────────────────────────────────────────── */

/**
 * A user "follows" an artist by slug. There is no `artists` table yet —
 * the slug is derived from whatever name iTunes / Wikipedia returned, so
 * it's the natural stable-ish key. `displayName` is stored so we can render
 * "Following: Aerosmith, Radiohead, …" without a round-trip. If the user
 * later renames themselves famous, the follow row is theirs to update.
 */
/* ─── Track reports (Pass 9) ──────────────────────────────────────────
 *
 * Listener-supplied signal that the candidate-matching layer picked the
 * wrong upload for a canonical track. Rows are appended-only; the
 * `wrong_track` / `wrong_version` reasons drive an immediate cache-side
 * effect (`ravible:match:<trackId>` invalidated, `ravible:rejected:<...>`
 * gains the offending videoId) so the very next resolve of that track
 * rescans candidates and picks something else. See
 * `app/api/tracks/report/route.ts` for the handler.
 *
 * `trackId` is a plain varchar (not FK-typed) because canonical tracks
 * come from multiple sources (`itunes:<id>`, `ll:<sourceName>:<id>`,
 * `recommend:<hash>`, ...); a strict FK would either force a discovery
 * write path we don't need for a lightweight feedback signal, or reject
 * a legitimate report because the track was never persisted in the
 * `tracks` mirror table.
 *
 * `userId` is nullable via ON DELETE SET NULL so a user's account
 * deletion doesn't cost us a moderation trail.
 */
export const trackReports = pgTable(
  "track_reports",
  {
    id: text("id").primaryKey().$defaultFn(() => createId()),
    userId: text("user_id").references(() => users.id, { onDelete: "set null" }),
    trackId: varchar("track_id", { length: 120 }).notNull(),
    reason: varchar("reason", { length: 32 }).notNull(),
    message: text("message"),
    // Snapshot of what the resolver picked at the moment the report
    // was filed — read from `ravible:match:<trackId>` server-side; we
    // never trust the client to say which videoId it was hearing.
    matchedSource: varchar("matched_source", { length: 32 }),
    matchedVideoId: varchar("matched_video_id", { length: 40 }),
    // `open` on insert; admins can flip to `resolved` / `dismissed` in a
    // later UI (out of scope here). The column exists so a future
    // moderation view has something to sort on.
    status: varchar("status", { length: 16 }).notNull().default("open"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    trackIdx: index("track_reports_track_idx").on(t.trackId),
    statusIdx: index("track_reports_status_idx").on(t.status),
    userIdx: index("track_reports_user_idx").on(t.userId),
  }),
);

/* ─── Telegram bot binding ──────────────────────────────────────────── */

/**
 * Links a site account to a Telegram user_id so the AudioAX bot can add
 * uploaded audio files to the right user's library. One-to-one on both
 * sides — a site user has at most one linked Telegram, and a Telegram
 * account can only feed one site account (a re-link swaps).
 */
export const telegramLinks = pgTable(
  "telegram_links",
  {
    userId: text("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
    tgId: text("tg_id").notNull(),
    tgUsername: varchar("tg_username", { length: 64 }),
    tgFirstName: varchar("tg_first_name", { length: 128 }),
    linkedAt: timestamp("linked_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    tgIdx: uniqueIndex("telegram_links_tg_idx").on(t.tgId),
  }),
);

/* ─── Playlist follows ──────────────────────────────────────────────── */

/**
 * A user follows another user's playlist so it appears alongside their
 * own in the sidebar and library. Composite PK makes duplicate POSTs a
 * no-op; a delete cascade on the playlist cleans up rows when the owner
 * deletes it. Followers can only be added to `public` playlists — the
 * API enforces that, not the schema.
 */
export const playlistFollows = pgTable(
  "playlist_follows",
  {
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    playlistId: text("playlist_id").notNull().references(() => playlists.id, { onDelete: "cascade" }),
    followedAt: timestamp("followed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.userId, t.playlistId] }),
    playlistIdx: index("playlist_follows_playlist_idx").on(t.playlistId),
  }),
);

export const artistFollows = pgTable(
  "artist_follows",
  {
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    artistSlug: varchar("artist_slug", { length: 160 }).notNull(),
    displayName: varchar("display_name", { length: 160 }).notNull(),
    followedAt: timestamp("followed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.userId, t.artistSlug] }),
    slugIdx: index("artist_follows_slug_idx").on(t.artistSlug),
  }),
);

/* ─── Audit log ──────────────────────────────────────────────────────── */

export const auditLog = pgTable(
  "audit_log",
  {
    id: text("id").primaryKey().$defaultFn(() => createId()),
    userId: text("user_id").references(() => users.id, { onDelete: "set null" }),
    action: varchar("action", { length: 64 }).notNull(), // "login.success" | "login.failed" | "password.reset.requested" | ...
    ip: varchar("ip", { length: 64 }),
    userAgent: text("user_agent"),
    metadata: jsonb("metadata"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    userIdx: index("audit_log_user_idx").on(t.userId),
    actionIdx: index("audit_log_action_idx").on(t.action),
    createdIdx: index("audit_log_created_idx").on(t.createdAt),
  }),
);

/* ─── Track match cache ──────────────────────────────────────────────── */

/**
 * Persistent cache mapping a canonical iTunes trackId (e.g. "itunes:1440833098")
 * to the winning YouTube upload the resolver picked for it. Redis held this
 * before, but Redis is ephemeral — every deploy or restart wiped the whole
 * catalogue and turned every listener's next play back into a cold search.
 * Postgres backs the same data so warm resolves survive across restarts and
 * are shared across every listener.
 *
 * Keyed on trackId (from the client's canonical metadata). Redis is still the
 * L1 hot cache; this table is the L2 that outlives it.
 */
export const trackMatches = pgTable(
  "track_matches",
  {
    trackId: varchar("track_id", { length: 80 }).primaryKey(),
    videoId: varchar("video_id", { length: 32 }).notNull(),
    source: varchar("source", { length: 32 }).notNull(),
    title: varchar("title", { length: 200 }).notNull().default(""),
    channel: varchar("channel", { length: 160 }).notNull().default(""),
    durationSec: integer("duration_sec"),
    matchScore: integer("match_score_x100").notNull().default(0),
    /**
     * Leading silence on the resolved YouTube upload, in milliseconds.
     * Nullable = "not yet detected". 0 = detected AND no silence. Positive =
     * skip this much when the client swaps from the preview-first iTunes
     * intro to the real stream, so the transition lands on the same audio
     * position instead of dropping the listener into a still-silent gap.
     */
    introOffsetMs: integer("intro_offset_ms"),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    videoIdx: index("track_matches_video_idx").on(t.videoId),
  }),
);

/* ─── Track lyrics (FTS) ─────────────────────────────────────────────── */

/**
 * Full-text-searchable lyrics per track. Backfilled from LRCLIB; the
 * generated `lyrics_tsv` column stays in sync with the text via Postgres
 * automation, so writing here is just a simple upsert. Drizzle can't
 * express `GENERATED ALWAYS AS`, so the column is documented but not
 * modeled — queries against the tsvector use raw SQL.
 */
export const trackLyrics = pgTable(
  "track_lyrics",
  {
    trackId: text("track_id").primaryKey().references(() => tracks.id, { onDelete: "cascade" }),
    lyricsText: text("lyrics_text").notNull().default(""),
    source: varchar("source", { length: 32 }).notNull().default(""),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull().defaultNow(),
  },
);

/* ─── Playback resume state ──────────────────────────────────────────── */

/**
 * One row per user. Written every ~10 s while a signed-in listener is
 * playing something, read on next session load so they can press play and
 * pick up where they left off.
 */
export const userPlaybackState = pgTable(
  "user_playback_state",
  {
    userId: text("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
    trackId: text("track_id").notNull(),
    trackData: jsonb("track_data").notNull(),
    progressSec: integer("progress_sec").notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
);

/* ─── Vibes (editorial mood collections) ─────────────────────────────── */

export const vibes = pgTable(
  "vibes",
  {
    slug: varchar("slug", { length: 64 }).primaryKey(),
    title: varchar("title", { length: 120 }).notNull(),
    subtitle: varchar("subtitle", { length: 200 }).notNull().default(""),
    icon: varchar("icon", { length: 16 }).notNull().default(""),
    gradient: varchar("gradient", { length: 128 }).notNull().default(""),
    language: varchar("language", { length: 24 }),
    genreLike: varchar("genre_like", { length: 120 }),
    imageUrl: text("image_url"),
    searchTerms: text("search_terms").notNull().default(""),
    minEnergy: integer("min_energy").notNull().default(0),
    maxEnergy: integer("max_energy").notNull().default(0),
    position: integer("position").notNull().default(100),
    visibility: varchar("visibility", { length: 16 }).notNull().default("public"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    posIdx: index("vibes_position_idx").on(t.position, t.slug),
  }),
);

export const vibePins = pgTable(
  "vibe_pins",
  {
    vibeSlug: varchar("vibe_slug", { length: 64 }).notNull().references(() => vibes.slug, { onDelete: "cascade" }),
    trackId: text("track_id").notNull().references(() => tracks.id, { onDelete: "cascade" }),
    pinKind: varchar("pin_kind", { length: 16 }).notNull().default("include"),
    position: integer("position").notNull().default(100),
    addedAt: timestamp("added_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.vibeSlug, t.trackId] }),
  }),
);

/* ─── Relations ──────────────────────────────────────────────────────── */

export const usersRelations = relations(users, ({ many }) => ({
  ownedRooms: many(rooms),
  memberships: many(roomMembers),
  likes: many(likes),
  sessions: many(sessions),
}));

export const roomsRelations = relations(rooms, ({ one, many }) => ({
  owner: one(users, { fields: [rooms.ownerId], references: [users.id] }),
  members: many(roomMembers),
  queue: many(roomQueue),
  messages: many(messages),
  nowPlaying: one(tracks, { fields: [rooms.nowPlayingTrackId], references: [tracks.id] }),
}));

export const roomMembersRelations = relations(roomMembers, ({ one }) => ({
  room: one(rooms, { fields: [roomMembers.roomId], references: [rooms.id] }),
  user: one(users, { fields: [roomMembers.userId], references: [users.id] }),
}));

export const roomQueueRelations = relations(roomQueue, ({ one }) => ({
  room: one(rooms, { fields: [roomQueue.roomId], references: [rooms.id] }),
  track: one(tracks, { fields: [roomQueue.trackId], references: [tracks.id] }),
  addedBy: one(users, { fields: [roomQueue.addedByUserId], references: [users.id] }),
}));

export const messagesRelations = relations(messages, ({ one }) => ({
  room: one(rooms, { fields: [messages.roomId], references: [rooms.id] }),
  user: one(users, { fields: [messages.userId], references: [users.id] }),
}));

export const likesRelations = relations(likes, ({ one }) => ({
  user: one(users, { fields: [likes.userId], references: [users.id] }),
  track: one(tracks, { fields: [likes.trackId], references: [tracks.id] }),
}));

export const playlistsRelations = relations(playlists, ({ one, many }) => ({
  owner: one(users, { fields: [playlists.ownerId], references: [users.id] }),
  items: many(playlistTracks),
}));

export const playlistTracksRelations = relations(playlistTracks, ({ one }) => ({
  playlist: one(playlists, { fields: [playlistTracks.playlistId], references: [playlists.id] }),
  track: one(tracks, { fields: [playlistTracks.trackId], references: [tracks.id] }),
  addedBy: one(users, { fields: [playlistTracks.addedByUserId], references: [users.id] }),
}));
