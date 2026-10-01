/**
 * Text normalization for search — Persian / Arabic aware.
 *
 * Users type Farsi in the search box with whatever keyboard they have:
 *   - Arabic ي vs Persian ی
 *   - Arabic ك vs Persian ک
 *   - Arabic ة vs Persian ه
 *   - Combining marks (harakat, tashdid) copied from lyric sites
 *   - Halfwidth / fullwidth digits (٠-٩ vs 0-9 vs ۰-۹)
 *   - Zero-width joiner / non-joiner from copy-paste
 *
 * If any of these leak into a SQL ILIKE or a slug comparison, an otherwise-
 * matching row misses. This module folds every variant onto a single
 * canonical form so both the query AND the stored searchable field can be
 * compared byte-for-byte.
 *
 * The output is NOT ASCII-only — Persian letters stay Persian, English
 * stays English. It just erases the "which keyboard did you use" axis.
 */

type Fold = [RegExp, string] | [RegExp, (m: string) => string];

const CHAR_FOLDS: Fold[] = [
  [/[يى]/g, "ی"],
  [/ك/g, "ک"],
  [/[ةۀ]/g, "ه"],
  [/آ/g, "ا"],
  [/ؤ/g, "و"],
  [/إ|أ/g, "ا"],
  [/ئ/g, "ی"],
  [/[٠-٩]/g, (d: string) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d))],
  [/[۰-۹]/g, (d: string) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d))],
];

// Diacritics and control marks — combining harakat (fatha, kasra, damma,
// sukun, tashdid, tanwin) and zero-width joiners. Removing them means a
// tashkeel-annotated lyric line matches its bare-text counterpart.
const STRIP_MARKS = /[ً-ٰٟۖ-ۭ​-‍﻿]/g;

// Punctuation and separator normalization.
const PUNCTUATION = /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~—–«»…،؛؟]/g;

/**
 * Fold a piece of user or catalogue text into the search-canonical form.
 * - lowercase
 * - Arabic → Persian character variants
 * - digits → ASCII
 * - drop diacritics and zero-width marks
 * - collapse punctuation to spaces
 * - collapse whitespace
 *
 * Idempotent — running it twice gives the same result.
 */
export function normalizeSearchText(input: string): string {
  if (!input) return "";
  let s = input.normalize("NFC");
  // NFC keeps digits together; NFKC on top folds fullwidth / superscript
  // variants users occasionally paste from music apps.
  s = s.normalize("NFKC");
  s = s.toLowerCase();
  s = s.replace(STRIP_MARKS, "");
  for (const [pattern, repl] of CHAR_FOLDS) {
    s = typeof repl === "function" ? s.replace(pattern, repl) : s.replace(pattern, repl);
  }
  s = s.replace(PUNCTUATION, " ");
  s = s.replace(/\s+/g, " ").trim();
  return s;
}

/**
 * Split normalized text into tokens for word-level matching. Tokens
 * shorter than 2 chars are dropped (mostly single letters left over
 * after diacritic stripping — never useful for ranking).
 */
export function tokenizeSearch(input: string): string[] {
  return normalizeSearchText(input)
    .split(" ")
    .filter((t) => t.length >= 2);
}

/**
 * "Does the canonical form of `haystack` contain the canonical form of
 * `needle`?" — the base predicate for local ILIKE-style matching without
 * hitting the DB.
 */
export function fuzzyContains(haystack: string, needle: string): boolean {
  if (!needle) return true;
  const h = normalizeSearchText(haystack);
  const n = normalizeSearchText(needle);
  if (!n) return true;
  return h.includes(n);
}
