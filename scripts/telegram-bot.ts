/**
 * AudioAX Telegram bot — companion to the Ravible site.
 *
 * Second-pass design: the bot NEVER downloads or stores audio bytes. When
 * a user forwards a file, we keep the Telegram `file_id` in the DB and
 * resolve it to a live URL on every playback via /api/tg-stream. Telegram
 * is the CDN; our disk stays untouched.
 *
 * Flow:
 *   1. `/start` — greet or show the link instructions (site → Settings)
 *   2. `/start <token>` — bind this Telegram to a site user
 *   3. Any audio message — record the file_id + metadata, show inline
 *      keyboard listing all of the user's playlists (public+unlisted+private)
 *   4. Callback query — add to Liked or a specific playlist, then remove
 *      the button that was just used from the keyboard
 */
/* eslint-disable @typescript-eslint/no-explicit-any */

import { Bot, InlineKeyboard, GrammyError, HttpError } from "grammy";
import type { Context } from "grammy";
import { ProxyAgent, setGlobalDispatcher } from "undici";
import { and, desc, eq } from "drizzle-orm";
import { createId } from "@paralleldrive/cuid2";
import { db, tables } from "../lib/db";
import { consumeLinkToken } from "../lib/telegram-link";
import { addTrackToPlaylist } from "../lib/playlists";

/* ─── Setup ────────────────────────────────────────────────────────── */

const TOKEN = process.env.TELEGRAM_BOT_TOKEN;
if (!TOKEN) {
  console.error("[bot] TELEGRAM_BOT_TOKEN not set");
  process.exit(1);
}

const PROXY = process.env.HTTPS_PROXY ?? process.env.AUDIO_PROXY_URL;
if (PROXY) {
  setGlobalDispatcher(new ProxyAgent(PROXY));
  console.log(`[bot] routing telegram traffic through ${PROXY}`);
}

/** Cap the inline keyboard so a user with 200 playlists doesn't get a wall. */
const MAX_PLAYLIST_BUTTONS = 12;

/**
 * The URL Telegram loads inside its in-app browser when the user taps
 * the bot's menu button. `/miniapp` on the site validates the signed
 * `initData` Telegram supplies and issues a Ravible session cookie.
 */
const MINIAPP_URL = process.env.TANDEM_MINIAPP_URL ?? "https://calixam.ir/miniapp";

const bot = new Bot(TOKEN);

/* ─── Helpers ──────────────────────────────────────────────────────── */

async function resolveUserByTg(tgId: string): Promise<string | null> {
  const [row] = await db
    .select({ userId: tables.telegramLinks.userId })
    .from(tables.telegramLinks)
    .where(eq(tables.telegramLinks.tgId, tgId))
    .limit(1);
  return row?.userId ?? null;
}

async function saveLink(input: {
  userId: string;
  tgId: string;
  tgUsername?: string | null;
  tgFirstName?: string | null;
}) {
  await db
    .insert(tables.telegramLinks)
    .values({
      userId: input.userId,
      tgId: input.tgId,
      tgUsername: input.tgUsername ?? null,
      tgFirstName: input.tgFirstName ?? null,
    })
    .onConflictDoUpdate({
      target: tables.telegramLinks.userId,
      set: {
        tgId: input.tgId,
        tgUsername: input.tgUsername ?? null,
        tgFirstName: input.tgFirstName ?? null,
        linkedAt: new Date(),
      },
    });
}

type UploadInfo = {
  fileId: string;
  uniqueId: string;
  sizeBytes?: number;
  title: string;
  artist: string;
  durationSec: number;
  mime?: string;
};

function derivedMeta(input: {
  audioTitle?: string;
  performer?: string;
  duration?: number;
  fileName?: string;
}): { title: string; artist: string } {
  let title = input.audioTitle?.trim() ?? "";
  let artist = input.performer?.trim() ?? "";

  if (!title || !artist) {
    const base = (input.fileName ?? "").replace(/\.[^.]+$/, "").trim();
    if (base) {
      const parts = base.split(/\s+[-–—]\s+/);
      if (parts.length >= 2) {
        if (!artist) artist = parts[0].trim();
        if (!title) title = parts.slice(1).join(" - ").trim();
      } else if (!title) {
        title = base;
      }
    }
  }
  if (!title) title = "Untitled";
  if (!artist) artist = "Unknown artist";
  return { title, artist };
}

/**
 * Insert a track row for a Telegram-hosted upload — or reuse the existing
 * row if the same file was already forwarded (dedupe on tg_unique_id per
 * uploader).
 */
async function upsertTrack(userId: string, u: UploadInfo): Promise<{ trackId: string; created: boolean }> {
  const [existing] = await db
    .select({ id: tables.tracks.id })
    .from(tables.tracks)
    .where(and(
      eq(tables.tracks.uploaderId, userId),
      eq(tables.tracks.tgUniqueId, u.uniqueId),
    ))
    .limit(1);
  if (existing) return { trackId: existing.id, created: false };

  const trackId = `tg:${createId()}`;
  await db.insert(tables.tracks).values({
    id: trackId,
    title: u.title,
    artist: u.artist,
    album: "",
    durationMs: u.durationSec * 1000,
    source: "tg",
    sourceUri: u.fileId,
    uploaderId: userId,
    tgUniqueId: u.uniqueId,
    sizeBytes: u.sizeBytes ?? null,
    genre: null,
  });
  return { trackId, created: true };
}

/**
 * Build the inline keyboard shown after an upload. Includes ❤️ Liked +
 * up to MAX_PLAYLIST_BUTTONS of the user's most-recently-updated
 * playlists across ALL visibilities (public, unlisted, private).
 *
 * `usedKey` — a key in the "used" set — hides that entry from the
 * rebuilt keyboard so a follow-up edit can remove just the button that
 * was already pressed.
 */
async function buildKeyboard(
  userId: string,
  trackId: string,
  used: Set<string>,
): Promise<{ kb: InlineKeyboard; remaining: number }> {
  const kb = new InlineKeyboard();
  let remaining = 0;

  if (!used.has("liked")) {
    kb.text("❤️  Liked", `like:${trackId}`).row();
    remaining++;
  }

  const pls = await db
    .select({
      id: tables.playlists.id,
      name: tables.playlists.name,
      visibility: tables.playlists.visibility,
    })
    .from(tables.playlists)
    .where(eq(tables.playlists.ownerId, userId))
    .orderBy(desc(tables.playlists.updatedAt))
    .limit(MAX_PLAYLIST_BUTTONS);

  for (const p of pls) {
    if (used.has(p.id)) continue;
    const badge = p.visibility === "public" ? "🌐" : p.visibility === "unlisted" ? "🔗" : "🔒";
    const trimmed = p.name.length > 26 ? `${p.name.slice(0, 25)}…` : p.name;
    kb.text(`${badge}  ${trimmed}`, `pl:${p.id}:${trackId}`).row();
    remaining++;
  }

  if (remaining > 0) kb.text("✖️  Close", `close:${trackId}`);
  return { kb, remaining };
}

function fmt(sec: number): string {
  if (!sec || sec <= 0) return "";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60).toString().padStart(2, "0");
  return `${m}:${s}`;
}

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function renderCaption(u: UploadInfo, footer?: string): string {
  const dur = fmt(u.durationSec);
  const meta = [dur].filter(Boolean).join(" · ");
  return [
    `🎵 <b>${esc(u.title)}</b>`,
    `<i>${esc(u.artist)}</i>${meta ? `  ·  ${esc(meta)}` : ""}`,
    "",
    footer ?? "Where should I add it?",
  ].join("\n");
}

/* ─── Handlers ─────────────────────────────────────────────────────── */

bot.command("start", async (ctx) => {
  const tgId = String(ctx.from?.id ?? "");
  if (!tgId) return;

  const payload = ctx.match?.trim();
  if (payload) {
    const uid = await consumeLinkToken(payload);
    if (!uid) {
      await ctx.reply(
        "🔗  This link expired or was already used.\n\n" +
          "Open Ravible → Settings and press <b>Connect Telegram</b> to get a fresh one.",
        { parse_mode: "HTML" },
      );
      return;
    }
    await saveLink({
      userId: uid,
      tgId,
      tgUsername: ctx.from?.username ?? null,
      tgFirstName: ctx.from?.first_name ?? null,
    });
    await ctx.reply(
      "✅  <b>Linked.</b>\n\n" +
        "Send me any audio file and I'll show you where to add it in your Ravible library.",
      {
        parse_mode: "HTML",
        reply_markup: new InlineKeyboard().webApp("🎧  Open Ravible", MINIAPP_URL),
      },
    );
    return;
  }

  const existing = await resolveUserByTg(tgId);
  if (existing) {
    await ctx.reply(
      "👋  You're linked. Send me an audio file to add it to your library.",
      {
        reply_markup: new InlineKeyboard().webApp("🎧  Open Ravible", MINIAPP_URL),
      },
    );
  } else {
    await ctx.reply(
      "Hi! To connect this Telegram to your Ravible account, open Ravible → Settings and press <b>Connect Telegram</b>.",
      { parse_mode: "HTML" },
    );
  }
});

bot.command("help", async (ctx) => {
  await ctx.reply(
    [
      "🎧  <b>What I do</b>",
      "",
      "Send me an audio file, a voice note, or a music document — I'll show you buttons to add it to your Liked or any of your playlists.",
      "",
      "The file stays on Telegram; Ravible just holds the link and plays it back for you.",
    ].join("\n"),
    { parse_mode: "HTML" },
  );
});

async function processUpload(ctx: Context) {
  const tgId = String(ctx.from?.id ?? "");
  const userId = await resolveUserByTg(tgId);
  if (!userId) {
    await ctx.reply(
      "You haven't linked this Telegram to a Ravible account yet.\n\n" +
        "Open Ravible → Settings → <b>Connect Telegram</b>.",
      { parse_mode: "HTML" },
    );
    return;
  }

  const msg = ctx.message;
  if (!msg) return;
  const audio = msg.audio;
  const doc = msg.document;
  const voice = msg.voice;
  const source = audio ?? doc ?? voice;
  if (!source) return;

  // Reject non-audio documents (photos, PDFs, etc)
  const docMime = (doc?.mime_type ?? "").toLowerCase();
  if (doc && !docMime.startsWith("audio/") && !docMime.includes("ogg") && !docMime.includes("mp4")) {
    await ctx.reply("That doesn't look like an audio file.");
    return;
  }

  // Reject early if Telegram tells us it's too big.
  const fileSize = (source as any).file_size ?? 0;
  if (fileSize && fileSize > 20 * 1024 * 1024) {
    // Bot API refuses larger files anyway; keep the message generic.
    await ctx.reply("این فایل قابل اضافه‌شدن نیست — بیش از حد بزرگه.");
    return;
  }

  const { title, artist } = derivedMeta({
    audioTitle: audio?.title,
    performer: audio?.performer,
    fileName: audio?.file_name ?? doc?.file_name,
  });

  const info: UploadInfo = {
    fileId: (source as any).file_id,
    uniqueId: (source as any).file_unique_id,
    sizeBytes: fileSize || undefined,
    title,
    artist,
    durationSec: (audio?.duration ?? voice?.duration ?? 0) || 0,
    mime: audio?.mime_type ?? doc?.mime_type ?? voice?.mime_type,
  };

  const { trackId, created } = await upsertTrack(userId, info);
  const { kb } = await buildKeyboard(userId, trackId, new Set());

  await ctx.reply(renderCaption(info, created ? undefined : "Already in your library — pick where to add it."), {
    parse_mode: "HTML",
    reply_markup: kb,
  });
}

bot.on(":audio", processUpload);
bot.on(":voice", processUpload);
bot.on(":document", processUpload);

/**
 * All inline-keyboard clicks flow through here. Payloads:
 *   like:<trackId>
 *   pl:<playlistId>:<trackId>
 *   close:<trackId>
 */
bot.on("callback_query:data", async (ctx) => {
  const data = ctx.callbackQuery.data ?? "";
  const tgId = String(ctx.from?.id ?? "");
  const userId = await resolveUserByTg(tgId);
  if (!userId) {
    await ctx.answerCallbackQuery({ text: "Not linked.", show_alert: true });
    return;
  }

  if (data.startsWith("close:")) {
    await ctx.editMessageReplyMarkup({ reply_markup: undefined });
    await ctx.answerCallbackQuery();
    return;
  }

  // Which button got pressed — that key gets marked "used" so the rebuilt
  // keyboard omits it. `like` is a single sentinel; playlists use their id.
  let usedKey = "";
  let feedback = "";
  let trackId = "";

  if (data.startsWith("like:")) {
    trackId = data.slice(5);
    await db
      .insert(tables.likes)
      .values({ userId, trackId })
      .onConflictDoNothing();
    usedKey = "liked";
    feedback = "❤️  Added to Liked";
  } else if (data.startsWith("pl:")) {
    const rest = data.slice(3);
    const sep = rest.indexOf(":");
    if (sep < 0) return;
    const playlistId = rest.slice(0, sep);
    trackId = rest.slice(sep + 1);

    const res = await addTrackToPlaylist({
      playlistId,
      ownerId: userId,
      trackId,
      addedBy: userId,
    });
    if (res.ok) {
      usedKey = playlistId;
      feedback = "✅  Added";
    } else if (res.error === "already_in_playlist") {
      usedKey = playlistId; // remove the button anyway — it's already there
      feedback = "Already in that one";
    } else if (res.error === "playlist_full") {
      await ctx.answerCallbackQuery({ text: "That playlist is full.", show_alert: true });
      return;
    } else {
      await ctx.answerCallbackQuery({ text: "Couldn't add.", show_alert: true });
      return;
    }
  } else {
    await ctx.answerCallbackQuery();
    return;
  }

  // Rebuild the keyboard from the caller's current "used" set. We don't
  // persist state — we re-derive it by walking the existing keyboard the
  // message still carries.
  const kbMsg = ctx.callbackQuery.message;
  const existingRows = (kbMsg?.reply_markup?.inline_keyboard ?? []) as Array<
    Array<{ callback_data?: string; text?: string }>
  >;
  const used = new Set<string>([usedKey]);
  for (const row of existingRows) {
    for (const btn of row) {
      const cd = btn.callback_data ?? "";
      if (cd.startsWith("like:")) {
        // already handled elsewhere or still fresh — do nothing
      } else if (cd.startsWith("pl:")) {
        // no-op: we rebuild from the DB and filter with `used`
      } else if (cd.startsWith("close:")) {
        // ignore
      }
    }
  }
  // We can't tell from the visible keyboard alone which OTHER playlists the
  // user has already added this track to in a previous callback. Query the
  // DB for authoritative membership:
  const already = await db
    .select({ playlistId: tables.playlistTracks.playlistId })
    .from(tables.playlistTracks)
    .where(eq(tables.playlistTracks.trackId, trackId));
  for (const r of already) used.add(r.playlistId);
  // And whether it's already Liked
  const [likedRow] = await db
    .select({ userId: tables.likes.userId })
    .from(tables.likes)
    .where(and(eq(tables.likes.userId, userId), eq(tables.likes.trackId, trackId)))
    .limit(1);
  if (likedRow) used.add("liked");

  const { kb, remaining } = await buildKeyboard(userId, trackId, used);
  try {
    if (remaining === 0) {
      await ctx.editMessageReplyMarkup({ reply_markup: undefined });
    } else {
      await ctx.editMessageReplyMarkup({ reply_markup: kb });
    }
  } catch (e) {
    // "message is not modified" if the keyboard didn't actually change — safe to ignore
    if (!(e instanceof GrammyError) || !/not modified/i.test(e.description)) {
      console.warn("[bot] editReplyMarkup failed:", e);
    }
  }
  await ctx.answerCallbackQuery({ text: feedback });
});

bot.catch((err) => {
  const e = err.error;
  if (e instanceof GrammyError) console.error("[bot] grammy error", e.description);
  else if (e instanceof HttpError) console.error("[bot] http error", e);
  else console.error("[bot] unhandled", e);
});

// Menu button — appears in the chat's compose bar so users can open the
// site with one tap. Applies globally to every user of this bot.
async function configureMenuButton() {
  try {
    await bot.api.setChatMenuButton({
      menu_button: {
        type: "web_app",
        text: "Open Ravible",
        web_app: { url: MINIAPP_URL },
      },
    });
    console.log(`[bot] menu button → ${MINIAPP_URL}`);
  } catch (e) {
    console.warn("[bot] setChatMenuButton failed:", (e as Error).message);
  }
}

console.log("[bot] starting…");
bot.start({
  onStart: async (info) => {
    console.log(`[bot] running as @${info.username}`);
    await configureMenuButton();
  },
});
