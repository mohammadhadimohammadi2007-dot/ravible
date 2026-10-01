import type { Region } from "@/lib/geo";

/**
 * Featured collections — the site's own "default playlists" (think radio
 * stations built around an artist family or a genre). Unlike a user playlist
 * they own no rows in the database: each is a static definition with a set of
 * `terms`, and `/api/collections/[slug]` resolves the actual tracklist live
 * from iTunes on request — the exact same engine the Vibes shelf uses. That
 * keeps them zero-migration and reachable from the Iran VPS (iTunes' CDN is
 * not blocked), and the list stays fresh as the catalogue moves.
 *
 * They're region-aware: a Persian visitor is offered "Radio Abi" and other
 * Iranian sets, a Turkish visitor the Türkçe sets, everyone else the English
 * sets (see `collectionsForRegion`). Region is decided by `detectRegion`.
 */
export type Collection = {
  slug: string;
  title: string;
  subtitle: string;
  /** Tailwind gradient stops for the cover, e.g. "from-… via-… to-…". */
  gradient: string;
  /** Small emoji badge shown on the cover corner. */
  icon: string;
  /**
   * Artist / keyword search terms. The API fans one iTunes query out per
   * term and interleaves the results, so order here loosely sets emphasis —
   * the headline artist first, similar artists after.
   */
  terms: string[];
};

const IR_COLLECTIONS: Collection[] = [
  {
    slug: "radio-ebi",
    title: "Radio Ebi",
    subtitle: "Ebi & the LA-era greats",
    gradient: "from-sky-900 via-blue-900 to-indigo-950",
    icon: "🎙️",
    // Ebi (ابی) is the headline — the Persian legend, not "Abi" — followed by
    // his LA-era contemporaries.
    terms: ["Ebi", "Dariush", "Moein", "Siavash Ghomayshi", "Andy", "Sattar"],
  },
  {
    slug: "persian-pop",
    title: "Persian Pop",
    subtitle: "Today's Iranian hits",
    gradient: "from-fuchsia-800 via-purple-800 to-indigo-900",
    icon: "🔥",
    terms: ["Mohsen Yeganeh", "Sirvan Khosravi", "Ali Yasini", "Reza Bahram", "Homayoun Shajarian"],
  },
  {
    slug: "persian-legends",
    title: "Persian Legends",
    subtitle: "Timeless Iranian voices",
    gradient: "from-amber-900 via-orange-900 to-red-950",
    icon: "👑",
    terms: ["Googoosh", "Dariush", "Homayoun Shajarian", "Mohammad Reza Shajarian", "Ebi"],
  },
];

const TR_COLLECTIONS: Collection[] = [
  {
    slug: "turkce-pop",
    title: "Türkçe Pop",
    subtitle: "Turkey's biggest hits",
    gradient: "from-rose-800 via-red-800 to-orange-900",
    icon: "🔥",
    terms: ["Tarkan", "Sezen Aksu", "Sıla", "Hadise", "Kenan Doğulu"],
  },
  {
    slug: "turk-rock",
    title: "Türk Rock",
    subtitle: "Turkish rock & alternative",
    gradient: "from-slate-800 via-zinc-800 to-neutral-900",
    icon: "🎸",
    terms: ["Duman", "mor ve ötesi", "Şebnem Ferah", "maNga", "Teoman"],
  },
  {
    slug: "turkce-legends",
    title: "Türk Efsaneleri",
    subtitle: "Timeless Turkish voices",
    gradient: "from-amber-900 via-orange-900 to-red-950",
    icon: "👑",
    terms: ["Sezen Aksu", "Barış Manço", "Cem Karaca", "Zeki Müren", "Ajda Pekkan"],
  },
];

const INTL_COLLECTIONS: Collection[] = [
  {
    slug: "indie-mix",
    title: "Indie Mix",
    subtitle: "Guitars, hooks, feelings",
    gradient: "from-indigo-800 via-violet-800 to-purple-900",
    icon: "🎸",
    terms: ["Arctic Monkeys", "Tame Impala", "The Strokes", "The Neighbourhood"],
  },
  {
    slug: "rnb-soul",
    title: "R&B / Soul",
    subtitle: "Smooth & late-night",
    gradient: "from-rose-900 via-pink-900 to-fuchsia-950",
    icon: "🌙",
    terms: ["Frank Ocean", "SZA", "The Weeknd", "Daniel Caesar"],
  },
  {
    slug: "pop-hits",
    title: "Pop Hits",
    subtitle: "Everyone's playlist",
    gradient: "from-cyan-800 via-sky-800 to-blue-900",
    icon: "⭐",
    terms: ["Billie Eilish", "Dua Lipa", "Harry Styles", "The Weeknd"],
  },
];

/** All collections, flattened — used for slug lookup on the API side. */
const ALL_COLLECTIONS: Collection[] = [
  ...IR_COLLECTIONS,
  ...TR_COLLECTIONS,
  ...INTL_COLLECTIONS,
];

/** The featured set for a region, in display order. */
export function collectionsForRegion(region: Region): Collection[] {
  if (region === "ir") return IR_COLLECTIONS;
  if (region === "tr") return TR_COLLECTIONS;
  return INTL_COLLECTIONS;
}

/** Look up one collection by slug across every region. */
export function getCollection(slug: string): Collection | undefined {
  return ALL_COLLECTIONS.find((c) => c.slug === slug);
}
