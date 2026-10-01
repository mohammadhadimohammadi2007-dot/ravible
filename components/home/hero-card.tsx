import Link from "next/link";
import { ChevronRight, Radio, Sparkles } from "lucide-react";
import { LocalGreeting } from "@/components/home/local-greeting";

/**
 * The two "info" cards under the hero on the home screen. The left one leads
 * into live radio, the right one into Cafés (real places broadcasting). Both
 * stay visible for guests — the whole home is a marketing page for them too.
 *
 * The left card used to be a pull-quote ("Music is a place we all belong.")
 * styled as a button, chevron and all, that linked to /rooms — the same place
 * as its neighbour. It now opens Radio, which is otherwise two taps deep on
 * a phone (the bottom tab bar has no Radio tab).
 */
export function InfoCards() {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
      <Link
        href="/radio"
        className="group relative overflow-hidden rounded-2xl border border-white/[0.06] bg-white/[0.03] px-4 py-3.5 flex items-center gap-3 hover:bg-white/[0.05] hover:border-white/[0.12] transition-colors"
      >
        <span
          aria-hidden
          className="relative h-11 w-11 shrink-0 rounded-xl overflow-hidden grid place-items-center"
          style={{
            background:
              "linear-gradient(135deg, #1E1B4B 0%, #4C1D95 50%, #831843 100%)",
          }}
        >
          <Radio size={16} className="text-pearl-100 drop-shadow" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-[13.5px] text-pearl-50 leading-tight">
            Live radio
          </div>
          <div className="text-[11px] text-pearl-400 mt-0.5 truncate">
            24/7 stations — tune in, no queue
          </div>
        </div>
        <ChevronRight
          size={16}
          className="text-pearl-500 group-hover:text-pearl-200 transition-colors shrink-0"
        />
      </Link>

      <Link
        href="/cafes"
        className="group relative overflow-hidden rounded-2xl border border-white/[0.06] bg-white/[0.03] px-4 py-3.5 flex items-center gap-3 hover:bg-white/[0.05] hover:border-white/[0.12] transition-colors"
      >
        <span
          aria-hidden
          className="relative h-11 w-11 shrink-0 rounded-full overflow-hidden grid place-items-center"
          style={{
            background:
              "conic-gradient(from 90deg at 50% 50%, #7C5CFF, #EC4899, #4C1D95, #7C5CFF)",
          }}
        >
          <span className="h-4 w-4 rounded-full bg-white/95 grid place-items-center">
            <Sparkles size={9} className="text-iris-600" />
          </span>
        </span>
        <div className="min-w-0 flex-1">
          <div className="text-[13.5px] text-pearl-50 leading-tight">
            Cafés
          </div>
          <div className="text-[11px] text-pearl-400 mt-0.5 truncate">
            Real places, playing live
          </div>
        </div>
        <ChevronRight
          size={16}
          className="text-pearl-500 group-hover:text-pearl-200 transition-colors shrink-0"
        />
      </Link>
    </div>
  );
}

/**
 * Home hero — a full-width card with a real café/city photo as the backdrop
 * (`/public/home/hero.webp`, served same-origin so it dodges the CSP and the
 * Iranian-ISP font/CDN blocks) and the time-of-day greeting on top. A
 * left-to-right darkening gradient keeps the heading legible over the image.
 */
export function HomeHero({
  greeting,
  name,
  subtitle,
  guest = false,
}: {
  greeting: string;
  name: string;
  subtitle: string;
  /** Signed-out visitor: the hero carries the sign-up call to action. */
  guest?: boolean;
}) {
  return (
    <section
      aria-label="Welcome"
      className="relative overflow-hidden rounded-[24px] border border-white/[0.06] min-h-[168px] sm:min-h-[260px]"
      style={{ background: "#0B0714" }}
    >
      {/* Full-bleed café photo. Same-origin (/public) so no CSP / ISP issue,
          object-cover so it fills the card at any width. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src="/home/hero.webp"
        alt=""
        aria-hidden
        className="absolute inset-0 h-full w-full object-cover object-center"
        loading="eager"
        fetchPriority="high"
      />

      {/* Left-to-right darkening so the greeting always has a legible ground
          over the photo; a slight bottom vignette too. */}
      <div
        aria-hidden
        className="absolute inset-0 pointer-events-none"
        style={{
          background:
            "linear-gradient(90deg, rgba(8,5,15,0.95) 0%, rgba(8,5,15,0.78) 38%, rgba(8,5,15,0.32) 62%, rgba(8,5,15,0.15) 100%)",
        }}
      />
      <div
        aria-hidden
        className="absolute inset-0 pointer-events-none"
        style={{
          background:
            "linear-gradient(180deg, rgba(8,5,15,0) 55%, rgba(8,5,15,0.55) 100%)",
        }}
      />

      {/* Greeting */}
      <div className="relative z-10 px-5 sm:px-8 pt-5 pb-6 sm:pt-10 sm:pb-10 max-w-[85%] sm:max-w-[70%]">
        <h1 className="font-display font-semibold tracking-tight leading-[1.02] text-fg-strong text-[28px] sm:text-[46px] drop-shadow-[0_2px_12px_rgba(0,0,0,0.5)]">
          <span className="block text-pearl-50">
            <LocalGreeting fallback={greeting} />,
          </span>
          <span
            className="block mt-1"
            style={{
              background: "linear-gradient(90deg, #F5F3FF 0%, #C4B5FD 100%)",
              WebkitBackgroundClip: "text",
              backgroundClip: "text",
              color: "transparent",
            }}
          >
            {name}
          </span>
        </h1>
        <p className="mt-3 text-[13.5px] sm:text-[14.5px] text-pearl-200 max-w-md leading-relaxed drop-shadow-[0_1px_8px_rgba(0,0,0,0.6)]">
          {subtitle}
        </p>
        {/* Guests had no way forward from the hero — the only sign-in
            entry was a small link at the foot of the sidebar. */}
        {guest && (
          <div className="mt-4 sm:mt-5 flex flex-wrap items-center gap-2">
            <Link href="/sign-up" className="btn btn-primary text-[12.5px]">
              Create free account
            </Link>
            <Link
              href="/sign-in"
              className="btn text-[12.5px] bg-black/30 backdrop-blur-sm"
            >
              Sign in
            </Link>
          </div>
        )}
      </div>
    </section>
  );
}


