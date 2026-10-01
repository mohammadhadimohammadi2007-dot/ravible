import clsx, { type ClassValue } from "clsx";

export function cn(...inputs: ClassValue[]) {
  return clsx(inputs);
}

export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

/**
 * A total, spoken the way a person would say it: "3 hr 56 min", "48 min".
 *
 * `formatTime` renders m:ss, which is right for one track and misleading for
 * a sum — an album total came out as "236:31", a number no listener can read
 * as almost four hours.
 */
export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0 min";
  const total = Math.round(seconds / 60);
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h === 0) return `${m} min`;
  if (m === 0) return `${h} hr`;
  return `${h} hr ${m} min`;
}

/**
 * A post-login redirect target we are willing to follow.
 *
 * The `?next=` param goes straight into the router after sign-in, so an
 * attacker could send `/sign-in?next=https://evil.example` and bounce a
 * freshly authenticated user off-site — a credible phishing hop, because the
 * link itself is on the real domain. Only same-origin absolute paths are
 * allowed: a single leading slash, and NOT `//host` (protocol-relative) or a
 * backslash variant that some browsers normalise to one.
 */
export function safeNextPath(next: string | null | undefined, fallback = "/"): string {
  if (!next) return fallback;
  // Must be a site-relative path...
  if (!next.startsWith("/")) return fallback;
  // ...but not protocol-relative ("//evil.com"), which navigates cross-origin
  // despite the leading slash, nor any backslash form a browser might fold
  // into one ("/\evil.com", "\\evil.com").
  if (next.startsWith("//")) return fallback;
  if (next.includes("\\")) return fallback;
  return next;
}

export function hashString(str: string): number {
  let h = 0;
  for (let i = 0; i < str.length; i++) {
    h = (h * 31 + str.charCodeAt(i)) | 0;
  }
  return Math.abs(h);
}

/** Deterministic gradient stops from a seed. */
export function gradientFromSeed(seed: string): [string, string, string] {
  const h = hashString(seed);
  const palettes: [string, string, string][] = [
    ["#7C5CFF", "#EC4899", "#F97316"],
    ["#5EEAD4", "#7C5CFF", "#EC4899"],
    ["#6544E8", "#9C86FF", "#F472B6"],
    ["#0EA5E9", "#7C5CFF", "#EC4899"],
    ["#F59E0B", "#EC4899", "#7C5CFF"],
    ["#22D3EE", "#8B5CF6", "#F472B6"],
    ["#84CC16", "#7C5CFF", "#EC4899"],
    ["#F43F5E", "#7C5CFF", "#22D3EE"],
    ["#A78BFA", "#EC4899", "#FDE68A"],
    ["#4ADE80", "#22D3EE", "#7C5CFF"],
  ];
  return palettes[h % palettes.length];
}

/**
 * First visible character of a string, safe for astral code points. `s[0]`
 * is a single UTF-16 unit, so a styled name like "𝑶𝒖𝒕𝒄𝒂𝒔𝒕" (math-bold
 * letters, two units each) rendered as a lone surrogate — the "�" box.
 * NFKC first folds those stylised letters back to plain "O".
 */
export function firstGlyph(s: string): string {
  return Array.from(s.normalize("NFKC"))[0] ?? "";
}

/**
 * Strip characters that take up no visible space — zero-width joiners and
 * non-joiners, bidi marks, BOM, NBSP — and trim. `String.trim()` keeps most
 * of these, which is how a playlist named just "‌" got past the
 * "at least one character" rule and showed up with a blank title.
 */
export function stripInvisible(s: string): string {
  return s
    .replace(/[ ᠎​-‏‪-‮⁠-⁩﻿]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** A playlist title fit for display — never blank. */
export function playlistTitle(name: string | null | undefined): string {
  return stripInvisible(name ?? "") || "Untitled playlist";
}

export function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((s) => firstGlyph(s).toUpperCase())
    .join("");
}

/**
 * Best-effort "first name" for friendly greetings. The old `name.split(" ")[0]`
 * shatters for people who go by a single mononym ("Beyoncé", "Madonna"),
 * for Chinese/Korean/Japanese full names that write the family name first,
 * and for anyone whose display name is a handle without a space. This trims
 * to the first whitespace-separated token but falls back to the whole
 * string when there's nothing sensible to slice off.
 */
export function firstName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "";
  const parts = trimmed.split(/\s+/);
  const head = parts[0];
  // For mononyms or handles we just return what we got — don't invent a
  // first name where none exists.
  return head || trimmed;
}

/**
 * Wrap a third-party image URL so it loads through our own /api/img proxy.
 *
 * Callers pass whatever URL upstream metadata gave them (an iTunes shard,
 * Spotify CDN, Wikipedia file host, …). The proxy enforces an https-only,
 * host-allowlisted, size-capped, image-mime-only fetch server-side and
 * serves the bytes from our origin. Two wins for the browser:
 *   • same-origin request — no third-party referrer, no third-party TLS
 *   • CSP can be tightened toward `img-src 'self'` in the long run without
 *     breaking every profile / album cover
 *
 * Falls through unchanged for:
 *   • empty / null / undefined inputs
 *   • data: and blob: URLs (already same-origin-equivalent)
 *   • relative paths (already same origin)
 * — so it's safe to wrap every `<img src>` and existing usages keep working.
 */
export function proxyImageUrl(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  if (raw.startsWith("data:") || raw.startsWith("blob:")) return raw;
  if (raw.startsWith("/")) return raw;
  return `/api/img?url=${encodeURIComponent(raw)}`;
}

/**
 * Turn an artist / track / room name into a URL-safe slug. Kept simple —
 * lowercase, non-alphanumerics collapse to a single dash, trim edges.
 * Persian / Arabic letters are preserved (browsers percent-encode them),
 * so artist names in either script route just fine.
 */
export function slugify(input: string): string {
  return input
    .trim()
    .toLowerCase()
    .replace(/&/g, "and")
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Split an artist string like "Rupert Pope & John Robertson feat. Foo" into
 * its constituent primary + featured artists. Used by the UI so each name
 * can link to its own profile.
 */
export function splitArtists(raw: string): string[] {
  return raw
    .split(/\s*(?:&|,|\bfeat\.?|\bft\.?|\bwith\b|×|x)\s*/i)
    .map((s) => s.trim())
    .filter(Boolean);
}
