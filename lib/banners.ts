/**
 * Profile banner presets. Each preset is a named CSS gradient so a user can
 * pick a backdrop without uploading anything — no image files, no CDN, no
 * CSP/ISP surface (important on the Iranian VPS, where external images are a
 * liability). Keys are stored in `users.banner_color`; an uploaded image in
 * `users.banner_data` overrides the preset.
 *
 * Shared by the settings banner picker and the profile page render so the two
 * can never drift.
 */

export type BannerPreset = {
  key: string;
  label: string;
  /** Full `background` value for the banner strip. */
  gradient: string;
};

export const BANNER_PRESETS: BannerPreset[] = [
  {
    key: "aurora",
    label: "Aurora",
    gradient: "linear-gradient(135deg, #7C5CFF 0%, #A855F7 55%, #EC4899 100%)",
  },
  {
    key: "midnight",
    label: "Midnight",
    gradient: "linear-gradient(135deg, #0F172A 0%, #1E1B4B 55%, #312E81 100%)",
  },
  {
    key: "sunset",
    label: "Sunset",
    gradient: "linear-gradient(135deg, #F97316 0%, #EC4899 55%, #7C3AED 100%)",
  },
  {
    key: "ocean",
    label: "Ocean",
    gradient: "linear-gradient(135deg, #0EA5E9 0%, #2563EB 55%, #1E3A8A 100%)",
  },
  {
    key: "forest",
    label: "Forest",
    gradient: "linear-gradient(135deg, #10B981 0%, #0D9488 55%, #155E75 100%)",
  },
  {
    key: "ember",
    label: "Ember",
    gradient: "linear-gradient(135deg, #F59E0B 0%, #DC2626 55%, #7F1D1D 100%)",
  },
  {
    key: "grape",
    label: "Grape",
    gradient: "linear-gradient(135deg, #8B5CF6 0%, #C026D3 55%, #DB2777 100%)",
  },
  {
    key: "mono",
    label: "Charcoal",
    gradient: "linear-gradient(135deg, #1F2937 0%, #111827 55%, #030712 100%)",
  },
];

export const BANNER_PRESET_KEYS = BANNER_PRESETS.map((p) => p.key);

/** Look up a preset's gradient by key; undefined if the key is unknown. */
export function bannerGradient(key: string | null | undefined): string | undefined {
  if (!key) return undefined;
  return BANNER_PRESETS.find((p) => p.key === key)?.gradient;
}
