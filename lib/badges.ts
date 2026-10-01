/**
 * Badge catalogue — anything a user might have in their `badges` column.
 * Every badge has a slug (stored in DB), a short label, a short blurb, an
 * icon, a tone (chip colour), and a `visibility` that decides who sees it
 * in the Achievements catalogue.
 *
 * visibility values:
 *  - "public"       : listed for everyone as a goal (e.g. Premium — buyable).
 *  - "private"      : only appears in the catalogue if you already own it.
 *                     Auto-granted or team-granted; not something a stranger
 *                     can aim for by themselves.
 *  - "founder-only" : only ever appears to accounts holding the founder badge
 *                     (the site owner). Regular users never see it, even in
 *                     the "unearned" list.
 */
export type BadgeVisibility = "public" | "private" | "founder-only";

export type BadgeDef = {
  slug: string;
  label: string;
  blurb: string;
  icon: string;
  /** Tailwind tone token; controls chip background + text. */
  tone: "iris" | "gold" | "mint" | "blush" | "muted";
  visibility: BadgeVisibility;
};

export const BADGES: Record<string, BadgeDef> = {
  early: {
    slug: "early",
    label: "Early Access",
    blurb: "Joined during Ravible's early access. Thanks for showing up first.",
    icon: "✦",
    tone: "iris",
    visibility: "private",
  },
  founder: {
    slug: "founder",
    label: "Founder",
    blurb: "Built and runs Ravible.",
    icon: "★",
    tone: "gold",
    visibility: "founder-only",
  },
  staff: {
    slug: "staff",
    label: "Staff",
    blurb: "Part of the Ravible team.",
    icon: "◈",
    tone: "mint",
    visibility: "founder-only",
  },
  verified: {
    slug: "verified",
    label: "Verified",
    blurb: "Identity confirmed by the team.",
    icon: "✓",
    tone: "iris",
    visibility: "private",
  },
  artist: {
    slug: "artist",
    label: "Artist",
    blurb: "Recognised as an artist on Ravible. Unlocks creator permissions.",
    icon: "♪",
    tone: "blush",
    visibility: "private",
  },
  premium: {
    slug: "premium",
    label: "Premium",
    blurb: "Supporting the app with a paid plan.",
    icon: "◆",
    tone: "blush",
    visibility: "public",
  },
};

export function describeBadges(slugs: string[]): BadgeDef[] {
  return slugs
    .map((s) => BADGES[s])
    .filter((b): b is BadgeDef => !!b);
}

/**
 * Filter the catalogue down to what a given user should see in the
 * Achievements tab. Owners (holding `founder`) see everything. Others see:
 * every "public" badge, plus any "private" one they already own.
 */
export function visibleBadgesFor(ownedSlugs: string[]): BadgeDef[] {
  const isOwner = ownedSlugs.includes("founder");
  if (isOwner) return Object.values(BADGES);
  const owned = new Set(ownedSlugs);
  return Object.values(BADGES).filter((def) => {
    if (def.visibility === "public") return true;
    if (def.visibility === "private") return owned.has(def.slug);
    return false; // founder-only
  });
}

export const BADGE_TONE_CLASSES: Record<BadgeDef["tone"], string> = {
  gold: "bg-amber-500/10 text-amber-300 border-amber-500/30",
  iris: "bg-iris-500/10 text-iris-300 border-iris-500/30",
  mint: "bg-mint-500/10 text-mint-400 border-mint-500/30",
  blush: "bg-blush-500/10 text-blush-400 border-blush-500/30",
  muted: "bg-white/[0.04] text-pearl-300 border-white/[0.08]",
};
