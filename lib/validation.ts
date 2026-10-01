import { z } from "zod";
import { stripInvisible } from "@/lib/utils";

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .email("Not a valid email address")
  .max(254);

export const handleSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(3, "Handle must be at least 3 characters")
  .max(32, "Handle can't be longer than 32 characters")
  .regex(/^[a-z0-9_.]+$/, "Only lowercase letters, digits, dot and underscore");

export const nameSchema = z.string().trim().min(2).max(80);
export const passwordSchema = z.string().min(10, "Password must be at least 10 characters").max(200);

export const registerSchema = z.object({
  email: emailSchema,
  handle: handleSchema,
  name: nameSchema,
  password: passwordSchema,
});

export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1).max(200),
});

export const requestResetSchema = z.object({ email: emailSchema });
export const confirmResetSchema = z.object({
  token: z.string().min(1).max(200),
  password: passwordSchema,
});

export const ROOM_MAX_MEMBERS = 10;

export const createRoomSchema = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().max(400).optional().default(""),
  genre: z.string().max(32).optional().default("Electronic"),
  visibility: z.enum(["public", "private"]).optional().default("public"),
  maxMembers: z
    .number()
    .int()
    .min(2)
    .max(ROOM_MAX_MEMBERS)
    .optional()
    .default(ROOM_MAX_MEMBERS),
  coverSeed: z.string().max(64).optional(),
  kind: z.enum(["room", "cafe"]).optional().default("room"),
  location: z.string().trim().max(80).optional(),
});

export const chatMessageSchema = z.object({
  body: z.string().trim().max(1000),
  kind: z.enum(["text", "emoji"]).default("text"),
});

export const queueActionSchema = z.object({
  action: z.enum(["queue", "suggest", "approve", "remove", "reorder"]),
  trackId: z.string().min(1).max(200),
  position: z.number().int().min(0).max(500).optional(),
});

/* ─── Playlists ─────────────────────────────────────────────────────── */

/**
 * Cover / avatar images are stored inline in the row as base64 data URLs, so
 * every byte accepted here is a byte in the database and in every response
 * that returns the row. The client resizes to 256px (~15KB) before upload;
 * 300KB of base64 (~225KB of image) is a generous ceiling that still bounds
 * how much a user can push into the table.
 *
 * The payload is checked for real base64 as well as the prefix — the old
 * regex-only check accepted `data:image/png;base64,` followed by 1.4 MB of
 * arbitrary text, which is a free blob store.
 */
export const MAX_IMAGE_DATA_URL_CHARS = 300 * 1024;

const IMAGE_DATA_URL_RE = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/;

export const imageDataUrlSchema = z
  .string()
  .max(MAX_IMAGE_DATA_URL_CHARS, "Image too large — resize to 256px first")
  .refine((v) => IMAGE_DATA_URL_RE.test(v), {
    message: "Must be a base64-encoded JPEG / PNG / WebP data URL",
  });

const coverDataUrlSchema = imageDataUrlSchema;

/** Invisible-only names ("‌", NBSP…) are rejected, not stored blank. */
const playlistNameSchema = z
  .string()
  .transform(stripInvisible)
  .pipe(z.string().min(1, "Give the playlist a name").max(120));

export const createPlaylistSchema = z.object({
  name: playlistNameSchema,
  description: z.string().max(2000).optional().default(""),
  coverData: coverDataUrlSchema.optional().nullable(),
  visibility: z.enum(["public", "unlisted", "private"]).optional().default("private"),
});

export const updatePlaylistSchema = z.object({
  name: playlistNameSchema.optional(),
  description: z.string().max(2000).optional(),
  coverData: coverDataUrlSchema.nullable().optional(),
  visibility: z.enum(["public", "unlisted", "private"]).optional(),
});

const songSchema = z.object({
  id: z.string().min(1).max(200),
  title: z.string().min(1).max(200),
  artist: z.string().min(1).max(160),
  album: z.string().max(160).optional().default(""),
  durationSec: z.number().int().nonnegative().max(24 * 60 * 60),
  genre: z.string().max(32).optional().default("Music"),
  artworkUrl: z.string().max(1024).optional(),
  previewUrl: z.string().max(1024).optional(),
});

export const addPlaylistTrackSchema = z.object({
  track: songSchema,
});

export const reorderPlaylistTrackSchema = z.object({
  trackId: z.string().min(1).max(200),
  toIndex: z.number().int().min(0).max(10_000),
});

export const importPlaylistSchema = z.object({
  source: z.enum(["spotify", "soundcloud"]),
  url: z.string().min(1).max(400),
});
