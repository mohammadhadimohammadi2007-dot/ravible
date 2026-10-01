import type { Config } from "tailwindcss";

/**
 * Tailwind extends the design tokens defined in app/globals.css. Every
 * CSS variable there has a Tailwind alias here so JSX can lean on the
 * same vocabulary (`bg-surface-1`, `text-muted`, `rounded-md`).
 *
 * The literal color palettes (ink / pearl / iris / blush / mint) stay
 * available so mid-migration components that still reference them keep
 * working. Prefer the semantic aliases in new code.
 */
const config: Config = {
  darkMode: "class",
  content: [
    "./app/**/*.{ts,tsx}",
    "./components/**/*.{ts,tsx}",
    "./lib/**/*.{ts,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        /* ── Semantic aliases (preferred) ─────────────────────────
           Tailwind maps `bg-surface-2` → `background: var(--surface-2)`,
           etc. Any token added in globals.css should be echoed here. */
        surface: {
          0: "var(--surface-0)",
          1: "var(--surface-1)",
          2: "var(--surface-2)",
          3: "var(--surface-3)",
          hover: "var(--surface-hover)",
          active: "var(--surface-active)",
          selected: "var(--surface-selected)",
        },
        /* `line` avoids clashing with Tailwind's `border-*` utility
           prefix — `border-line`, `border-line-strong` reads cleanly
           where `border-border-strong` wouldn't. */
        line: {
          subtle: "var(--border-subtle)",
          DEFAULT: "var(--border-default)",
          strong: "var(--border-strong)",
        },
        /* `fg` (foreground) instead of `text` to avoid the same
           collision — `text-fg-muted` beats `text-text-muted`. */
        fg: {
          strong: "var(--text-strong)",
          DEFAULT: "var(--text-default)",
          secondary: "var(--text-secondary)",
          muted: "var(--text-muted)",
          subtle: "var(--text-subtle)",
          faint: "var(--text-faint)",
        },
        accent: {
          soft: "var(--accent-soft)",
          border: "var(--accent-border)",
          DEFAULT: "var(--accent-default)",
          hover: "var(--accent-hover)",
          strong: "var(--accent-strong)",
          fg: "var(--accent-fg)",
        },
        danger: {
          soft: "var(--danger-soft)",
          border: "var(--danger-border)",
          DEFAULT: "var(--danger)",
        },
        warn: {
          soft: "var(--warn-soft)",
          border: "var(--warn-border)",
          DEFAULT: "var(--warn)",
        },
        ok: {
          soft: "var(--ok-soft)",
          border: "var(--ok-border)",
          DEFAULT: "var(--ok)",
        },

        /* ── Legacy literal palettes ──────────────────────────────
           Existing JSX still uses these directly (`bg-ink-900`,
           `text-pearl-300`). Kept 1:1 so the migration is opt-in. */
        ink: {
          950: "#07060D",
          900: "#0A0910",
          800: "#0F0D1B",
          700: "#171529",
          600: "#1F1C33",
          500: "#2A2745",
        },
        pearl: {
          50: "#F5F3FF",
          100: "#EDE9FE",
          200: "#D9D3F5",
          300: "#B8B0DC",
          /* Bumped from #8B85A8 to lift caption / metadata over the WCAG
             AA line on the dark surface. See --text-subtle in globals.css. */
          400: "#9A94BA",
          /* Bumped from #615E7A → now readable when authors mistakenly
             use it for body text. Genuinely decorative uses (separator
             dots) should reach for pearl-600 or --text-faint. */
          500: "#7E7898",
          600: "#4A4864",
        },
        iris: {
          300: "#B7A6FF",
          400: "#9C86FF",
          500: "#7C5CFF",
          600: "#6544E8",
          700: "#4F32C7",
        },
        blush: {
          400: "#F472B6",
          500: "#EC4899",
        },
        mint: {
          400: "#5EEAD4",
          500: "#4ADE80",
        },
      },

      /* ── Type scale ──────────────────────────────────────────────
         Named sizes that map to a modular scale. New code should reach
         for the name (`text-body`, `text-title`), leaving the numeric
         Tailwind sizes (`text-sm`, `text-lg`) for one-off cases only.

         Line-heights are bundled so text always sits on a coherent
         rhythm — no need to remember `leading-*` on every heading. */
      fontSize: {
        caption: ["11px", { lineHeight: "1.4", letterSpacing: "0.01em" }],
        overline: ["10.5px", { lineHeight: "1.4", letterSpacing: "0.16em" }],
        label: ["12px", { lineHeight: "1.4", letterSpacing: "0.02em" }],
        micro: ["12.5px", { lineHeight: "1.4" }],
        body: ["14px", { lineHeight: "1.5" }],
        "body-lg": ["15px", { lineHeight: "1.55" }],
        subhead: ["17px", { lineHeight: "1.4" }],
        title: ["22px", { lineHeight: "1.25", letterSpacing: "-0.01em" }],
        "title-lg": ["28px", { lineHeight: "1.2", letterSpacing: "-0.015em" }],
        display: ["36px", { lineHeight: "1.1", letterSpacing: "-0.02em" }],
        "display-lg": ["48px", { lineHeight: "1.05", letterSpacing: "-0.025em" }],
        hero: ["clamp(44px, 7vw, 84px)", { lineHeight: "0.98", letterSpacing: "-0.03em" }],
      },

      /* One typeface family for the whole interface.
       *
       * `display` used to be an italic serif (Instrument Serif). It gave every
       * title — song, album, playlist, artist — a slanted bookish look that
       * fought the product and, worse, covered no Persian glyphs at all, so a
       * Persian title silently rendered in a different face than the English
       * one beside it.
       *
       * The name stays because it still marks display-sized type; only the
       * face changed. Hierarchy now comes from size, weight and tracking,
       * which holds up in both scripts.
       *
       * Vazirmatn trails Inter in every stack: the browser takes Latin from
       * Inter and only falls through for Arabic-script glyphs Inter lacks. */
      fontFamily: {
        display: ["var(--font-sans)", "var(--font-fa)", "system-ui", "sans-serif"],
        sans: ["var(--font-sans)", "var(--font-fa)", "system-ui", "sans-serif"],
        fa: ["var(--font-fa)", "var(--font-sans)", "system-ui", "sans-serif"],
        mono: ["var(--font-mono)", "var(--font-fa)", "ui-monospace", "monospace"],
      },

      /* Radius tokens are consumed via CSS variables in the component
         layer (`.card`, `.btn`, `.chip`) — Tailwind's default numeric
         `rounded-*` scale (sm/lg/xl/2xl/3xl) stays untouched so the
         existing JSX keeps its exact geometry until it migrates. Reach
         for `rounded-[var(--radius-md)]` on new bespoke elements, or
         better: put them in a component class. */
      borderRadius: {
        pill: "var(--radius-pill)",
      },

      boxShadow: {
        /* Overrides Tailwind's defaults so `shadow-sm|md|lg` all pull
           from the token layer. `accent` is the CTA / play-button glow. */
        sm: "var(--shadow-sm)",
        DEFAULT: "var(--shadow-md)",
        md: "var(--shadow-md)",
        lg: "var(--shadow-lg)",
        accent: "var(--shadow-accent)",
        /* Legacy names kept so existing `shadow-glass`, `shadow-iris-glow`
           usages don't break during the migration. Same values as the
           semantic ones above. */
        glass: "var(--shadow-lg)",
        "iris-glow": "var(--shadow-accent)",
        "iris-ring":
          "0 0 0 1px rgba(124,92,255,0.35), 0 20px 40px -20px rgba(124,92,255,0.55)",
      },

      transitionDuration: {
        fast: "var(--duration-fast)",
        base: "var(--duration-base)",
        slow: "var(--duration-slow)",
      },
      transitionTimingFunction: {
        standard: "var(--ease-standard)",
        emphasized: "var(--ease-emphasized)",
      },

      backgroundImage: {
        "iris-glow":
          "radial-gradient(70% 60% at 50% 0%, rgba(124,92,255,0.35) 0%, rgba(124,92,255,0) 60%)",
        aurora:
          "conic-gradient(from 210deg at 50% 50%, #7C5CFF 0deg, #EC4899 90deg, #5EEAD4 180deg, #7C5CFF 360deg)",
      },

      keyframes: {
        "spin-slow": {
          "0%": { transform: "rotate(0deg)" },
          "100%": { transform: "rotate(360deg)" },
        },
        "pulse-ring": {
          "0%,100%": { transform: "scale(1)", opacity: "0.6" },
          "50%": { transform: "scale(1.35)", opacity: "0" },
        },
        shimmer: {
          "0%": { backgroundPosition: "-200% 0" },
          "100%": { backgroundPosition: "200% 0" },
        },
        float: {
          "0%,100%": { transform: "translateY(0)" },
          "50%": { transform: "translateY(-6px)" },
        },
        wave: {
          "0%,100%": { transform: "scaleY(0.35)" },
          "50%": { transform: "scaleY(1)" },
        },
      },
      animation: {
        "spin-slow": "spin-slow 24s linear infinite",
        "pulse-ring": "pulse-ring 2.4s ease-out infinite",
        shimmer: "shimmer 6s linear infinite",
        float: "float 6s ease-in-out infinite",
        wave: "wave 1.2s ease-in-out infinite",
      },
    },
  },
  plugins: [require("tailwindcss-animate")],
};

export default config;
