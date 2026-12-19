import type { Metadata } from "next";
import Link from "next/link";
import { Download, Monitor, Smartphone } from "lucide-react";
import { Logo } from "@/components/logo";
import { APP_RELEASE } from "@/lib/app-release";

export const metadata: Metadata = {
  title: "دانلود راویبل",
  description: "دانلود برنامهٔ راویبل برای اندروید و ویندوز.",
};

const fa = (n: number, digits = 0) =>
  n.toLocaleString("fa-IR", { minimumFractionDigits: digits, maximumFractionDigits: digits });

export default function DownloadPage() {
  const r = APP_RELEASE;
  const sizeMb = r.size / 1048576;
  return (
    <div className="min-h-screen bg-cosmos-950" lang="fa" dir="rtl">
      <header className="border-b border-white/[0.05]">
        <div className="max-w-3xl mx-auto flex items-center justify-between px-6 sm:px-10 py-5">
          <Link href="/" className="inline-flex" dir="ltr">
            <Logo />
          </Link>
        </div>
      </header>

      <main className="max-w-3xl mx-auto px-6 sm:px-10 py-12 sm:py-16">
        <section className="text-center">
          {/* eslint-disable-next-line @next/next/no-img-element -- static brand mark, same as components/logo.tsx */}
          <img src="/brand/icon-512.png" alt="" width={96} height={96} className="mx-auto h-24 w-24 rounded-[22px] shadow-2xl shadow-iris-900/40" />
          <h1 className="mt-6 font-semibold text-pearl-50 text-[30px] sm:text-[38px] leading-tight">
            دانلود راویبل
          </h1>
          <p className="mt-3 text-pearl-300 text-[15px] leading-8">
            موسیقی، پلی‌لیست، چت و روم‌های شنیدن گروهی در اپ راویبل.
          </p>
        </section>

        <section aria-label="نسخه‌های قابل دانلود" className="mt-10 grid gap-4 sm:grid-cols-2">
          <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-5">
            <Smartphone aria-hidden="true" size={24} className="text-iris-300" />
            <h2 className="mt-3 text-lg font-semibold">اندروید</h2>
            <p className="mt-2 text-sm text-pearl-300">
              نسخهٔ <bdi>{r.versionName}</bdi> · اندروید {fa(Number.parseFloat(r.minAndroid))} به بالا
            </p>
            <a href={r.file} download className="btn btn-primary mt-5 inline-flex min-h-11 items-center gap-2 px-4">
              <Download aria-hidden="true" size={18} />
              دانلود اندروید ({fa(sizeMb, 1)} مگابایت)
            </a>
          </div>
          <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-5">
            <Monitor aria-hidden="true" size={24} className="text-iris-300" />
            <h2 className="mt-3 text-lg font-semibold">ویندوز</h2>
            <p className="mt-2 text-sm text-pearl-300">نسخهٔ قابل حمل برای ویندوز ۶۴ بیتی</p>
            <a href="/downloads/ravible-windows-x64.zip" download className="btn btn-primary mt-5 inline-flex min-h-11 items-center gap-2 px-4">
              <Download aria-hidden="true" size={18} />
              دانلود ویندوز
            </a>
          </div>
        </section>

        <section className="mt-14">
          <h2 className="text-pearl-50 font-semibold text-[20px]">نصب در اندروید</h2>
          <ol className="mt-5 space-y-4 text-pearl-200 text-[14.5px] leading-8">
            <li className="flex gap-3">
              <Step n={1} />
              <span>روی «دانلود اندروید» بزن و بعد از تموم شدن، فایل رو باز کن.</span>
            </li>
            <li className="flex gap-3">
              <Step n={2} />
              <span>
                اگه اندروید پرسید، برای مرورگرت «اجازه از این منبع» (<span dir="ltr">Allow from this source</span>) رو
                روشن کن و برگرد.
              </span>
            </li>
          </ol>
        </section>

        <section className="mt-10">
          <h2 className="text-xl font-semibold text-pearl-50">اجرا در ویندوز</h2>
          <p className="mt-3 text-sm leading-7 text-pearl-300">
            فایل ZIP را از حالت فشرده خارج کن و <bdi>Ravible.exe</bdi> را باز کن.
          </p>
        </section>

        <footer className="mt-10 pt-8 border-t border-white/[0.05] text-[11.5px] text-pearl-500 flex flex-wrap gap-4">
          <span dir="ltr">© Ravible</span>
        </footer>
      </main>
    </div>
  );
}

function Step({ n }: { n: number }) {
  return (
    <span className="mt-1 h-6 w-6 shrink-0 grid place-items-center rounded-full bg-iris-500/15 text-iris-200 text-[12px] font-semibold">
      {fa(n)}
    </span>
  );
}
