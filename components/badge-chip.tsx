import { BADGE_TONE_CLASSES, BADGES, describeBadges, type BadgeDef } from "@/lib/badges";
import { cn } from "@/lib/utils";

type Props = {
  slug: string;
  size?: "sm" | "md";
};

/**
 * Renders a single badge as a small chip. Unknown slugs are dropped (returns
 * null) — safer than crashing on a stale badge value the client hasn't
 * shipped a definition for yet.
 */
export function BadgeChip({ slug, size = "sm" }: Props) {
  const def: BadgeDef | undefined = BADGES[slug];
  if (!def) return null;
  return (
    <span
      title={def.blurb}
      className={cn(
        "inline-flex items-center gap-1 rounded-full border font-medium",
        BADGE_TONE_CLASSES[def.tone],
        size === "sm" ? "text-[10px] px-1.5 py-0.5" : "text-[12px] px-2 py-0.5",
      )}
    >
      <span aria-hidden>{def.icon}</span>
      {def.label}
    </span>
  );
}

/** Convenience for rendering all of a user's badges as a chip row. */
export function BadgeRow({ slugs, size }: { slugs: string[]; size?: Props["size"] }) {
  const defs = describeBadges(slugs);
  if (defs.length === 0) return null;
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {defs.map((d) => (
        <BadgeChip key={d.slug} slug={d.slug} size={size} />
      ))}
    </span>
  );
}
