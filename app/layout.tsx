import type { Metadata } from "next";
import { Inter, JetBrains_Mono, Vazirmatn } from "next/font/google";
import "./globals.css";

export const metadata: Metadata = {
  /**
   * `template` is what gives each route its own tab. Every page used to render
   * under this one string, so a browser with four Ravible tabs open showed four
   * identical labels, history and bookmarks were unusable, and a screen reader
   * announced the same page name after every navigation. Route segments now
   * supply the leading half; `default` still covers the home page.
   */
  title: {
    default: "Ravible — Same room. Same song. Same second.",
    template: "%s · Ravible",
  },
  description:
    "Ravible is a social listening app. Search, join a room, and listen to the exact same song in sync with friends.",
  robots: "index,follow",
};

/**
 * Fonts are downloaded at BUILD time by next/font and self-hosted from our
 * own origin. Two big wins over the previous external <link>:
 *
 *   1. Iranian ISPs commonly throttle or block fonts.googleapis.com, which
 *      used to leave first-time visitors staring at a blank page for many
 *      seconds until the stylesheet gave up. Same-origin fonts avoid that
 *      cliff entirely — they ride the same TLS session as the page itself.
 *   2. `display: swap` + inlined font-face CSS drops the render-blocking
 *      round-trip we used to have (page → googleapis CSS → gstatic woff2).
 *
 * The build needs egress to fonts.gstatic.com; if the build machine is
 * offline, swap these to next/font/local with the woff2 files checked in.
 */
const inter = Inter({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-sans",
  display: "swap",
  /**
   * Must stay off, or Persian breaks.
   *
   * next/font otherwise emits a metric-adjusted "Inter Fallback" face backed
   * by `local("Arial")` and splices it into --font-sans right behind Inter.
   * Arial ships with Arabic glyphs on Windows and macOS, so it answers for
   * every Persian character before the stack ever reaches Vazirmatn — the
   * cramped mismatched look this was meant to fix, arriving through the
   * fallback instead of the OS default.
   *
   * The cost is the small layout shift that adjusted fallback exists to
   * absorb. `display: swap` already shows a fallback face first, so the shift
   * was never fully avoided here, and correct Persian is worth more than
   * shaving it.
   */
  adjustFontFallback: false,
});
const jetbrains = JetBrains_Mono({
  subsets: ["latin"],
  weight: ["400", "500"],
  variable: "--font-mono",
  display: "swap",
});
/**
 * Persian / Arabic script.
 *
 * Inter carries no Arabic glyphs, so every Persian string on the site — track
 * titles, artist names, and lyrics above all — was being drawn by whatever
 * the OS happened to pick. That is Tahoma on most Windows machines: cramped,
 * poorly spaced, and visibly foreign to the rest of the page.
 *
 * Vazirmatn is the de-facto standard for Persian UI work and sits well next
 * to Inter's proportions. It goes AFTER Inter in the stack, so the browser
 * resolves Latin glyphs from Inter and falls through to Vazirmatn only for
 * the script Inter cannot draw. One stack, no per-string font switching.
 */
const vazirmatn = Vazirmatn({
  subsets: ["arabic"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-fa",
  display: "swap",
});

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html
      lang="en"
      className={`dark ${inter.variable} ${jetbrains.variable} ${vazirmatn.variable}`}
    >
      {/* `font-sans` (Tailwind), not `inter.className`. The generated class
          pins the body to Inter alone, which left Persian glyphs — the ones
          Inter does not contain — to whatever the OS chose. The Tailwind stack
          is Inter first, Vazirmatn behind it, so each script is drawn by the
          face that actually has it. */}
      <body className="font-sans">
        <div className="fixed inset-0 pointer-events-none grain" />
        {children}
      </body>
    </html>
  );
}
