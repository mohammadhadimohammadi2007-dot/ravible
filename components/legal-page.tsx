import Link from "next/link";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { Logo } from "@/components/logo";

/**
 * Shared shell for the /privacy and /terms pages.
 *
 * These pages exist for two overlapping audiences:
 *   1. Google's OAuth consent screen requires a reachable Privacy Policy URL
 *      before an app can be published to production.
 *   2. Anyone actually curious about what the app does with their data.
 *
 * The design intentionally trades visual density for legibility — a single
 * column, generous line height, plain typography. No mesh gradient, no
 * animations, no glass; a legal page that leans on the app's aesthetic
 * ends up looking evasive.
 */
const LABELS = {
  en: { back: "Back to Ravible", updated: "Last updated", privacy: "Privacy", terms: "Terms", home: "Home" },
  fa: { back: "بازگشت به Ravible", updated: "آخرین به‌روزرسانی:", privacy: "حریم خصوصی", terms: "قوانین", home: "خانه" },
};

export function LegalPage({
  title,
  updated,
  lang = "en",
  children,
}: {
  title: string;
  updated: string;
  lang?: "en" | "fa";
  children: React.ReactNode;
}) {
  const t = LABELS[lang];
  const Back = lang === "fa" ? ArrowRight : ArrowLeft;
  return (
    <div className="min-h-screen bg-cosmos-950" lang={lang} dir={lang === "fa" ? "rtl" : "ltr"}>
      <header className="border-b border-white/[0.05]">
        <div className="max-w-3xl mx-auto flex items-center justify-between px-6 sm:px-10 py-5">
          <Link href="/" className="inline-flex">
            <Logo />
          </Link>
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 text-[12.5px] text-pearl-400 hover:text-pearl-100 transition-colors"
          >
            <Back size={14} />
            {t.back}
          </Link>
        </div>
      </header>

      <main className="max-w-3xl mx-auto px-6 sm:px-10 py-12 sm:py-16">
        <div className="text-[10.5px] uppercase tracking-[0.16em] text-iris-300">Ravible</div>
        <h1 className="mt-2 font-display font-semibold text-pearl-50 text-[36px] sm:text-[44px] leading-tight tracking-tight">
          {title}
        </h1>
        <p className="mt-3 text-[12.5px] text-pearl-500">{t.updated} {updated}.</p>

        <div className="legal-prose mt-10 text-pearl-200 text-[14.5px] leading-[1.75] space-y-6">
          {children}
        </div>

        <footer className="mt-16 pt-8 border-t border-white/[0.05] text-[11.5px] text-pearl-500 flex flex-wrap gap-4">
          <span>© Ravible</span>
          <Link href={lang === "fa" ? "/privacy/fa" : "/privacy"} className="hover:text-pearl-200 transition-colors">
            {t.privacy}
          </Link>
          <Link href="/terms" className="hover:text-pearl-200 transition-colors">
            {t.terms}
          </Link>
          <Link href="/" className="hover:text-pearl-200 transition-colors">
            {t.home}
          </Link>
        </footer>
      </main>
    </div>
  );
}
