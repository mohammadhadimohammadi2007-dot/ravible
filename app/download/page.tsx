import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight, Download, Headphones, ListMusic, RefreshCw, ShieldCheck } from "lucide-react";
import { Logo } from "@/components/logo";
import { APP_RELEASE } from "@/lib/app-release";

export const metadata: Metadata = {
  title: "دانلود اپ اندروید",
  description: "اپ اندروید Ravible: پخش در پس‌زمینه، کنترل از روی نوتیف و صفحهٔ قفل، و آپدیت خودکار.",
};

const fa = (n: number, digits = 0) =>
  n.toLocaleString("fa-IR", { minimumFractionDigits: digits, maximumFractionDigits: digits });

const FEATURES = [
  { icon: Headphones, title: "پخش در پس‌زمینه", text: "با صفحهٔ خاموش یا وقتی سراغ اپ دیگه‌ای رفتی، موزیک قطع نمی‌شه." },
  { icon: ListMusic, title: "کنترل از همه‌جا", text: "پخش، توقف، بعدی و جلو/عقب کردن آهنگ از نوتیف، صفحهٔ قفل و هندزفری." },
  { icon: RefreshCw, title: "آپدیت خودکار", text: "نسخهٔ جدید که بیاد، خود اپ خبرت می‌کنه و با یک دکمه نصبش می‌کنه." },
  { icon: ShieldCheck, title: "سبک و بی‌دردسر", text: "حدود ۴ مگابایت، بدون تبلیغ و بدون ردیاب." },
];

/**
 * Public download page for the direct-download Android build. Persian-first:
 * the APK's audience is Iranian listeners who can't use Google Play, which is
 * also why the Play Protect walkthrough is part of the page.
 */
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
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 text-[12.5px] text-pearl-400 hover:text-pearl-100 transition-colors"
          >
            <ArrowRight size={14} />
            بازگشت به سایت
          </Link>
        </div>
      </header>

      <main className="max-w-3xl mx-auto px-6 sm:px-10 py-12 sm:py-16">
        <section className="text-center">
          {/* eslint-disable-next-line @next/next/no-img-element -- static brand mark, same as components/logo.tsx */}
          <img src="/brand/icon-512.png" alt="" width={96} height={96} className="mx-auto h-24 w-24 rounded-[22px] shadow-2xl shadow-iris-900/40" />
          <h1 className="mt-6 font-semibold text-pearl-50 text-[30px] sm:text-[38px] leading-tight">
            <span dir="ltr">Ravible</span> برای اندروید
          </h1>
          <p className="mt-3 text-pearl-300 text-[15px] leading-8">
            موسیقی رو با دوستات هم‌زمان گوش بده، حتی وقتی گوشی توی جیبته.
          </p>
          <a
            href={r.file}
            download
            className="btn btn-primary mt-8 inline-flex items-center gap-2 px-7 py-3 text-[15px]"
          >
            <Download size={18} />
            دانلود مستقیم ({fa(sizeMb, 1)} مگابایت)
          </a>
          <p className="mt-3 text-[12.5px] text-pearl-500">
            نسخهٔ <span dir="ltr">{r.versionName}</span> · اندروید {fa(Number.parseFloat(r.minAndroid))} به بالا
          </p>
        </section>

        <section className="mt-14 grid gap-3 sm:grid-cols-2">
          {FEATURES.map(({ icon: Icon, title, text }) => (
            <div key={title} className="rounded-2xl border border-white/[0.06] bg-white/[0.02] p-5">
              <Icon size={20} className="text-iris-300" />
              <div className="mt-3 text-pearl-50 font-medium text-[15px]">{title}</div>
              <p className="mt-1.5 text-pearl-400 text-[13.5px] leading-7">{text}</p>
            </div>
          ))}
        </section>

        <section className="mt-14">
          <h2 className="text-pearl-50 font-semibold text-[20px]">راهنمای نصب</h2>
          <ol className="mt-5 space-y-4 text-pearl-200 text-[14.5px] leading-8">
            <li className="flex gap-3">
              <Step n={1} />
              <span>روی «دانلود مستقیم» بزن و بعد از تموم شدن، فایل رو باز کن.</span>
            </li>
            <li className="flex gap-3">
              <Step n={2} />
              <span>
                اگه اندروید پرسید، برای مرورگرت «اجازه از این منبع» (<span dir="ltr">Allow from this source</span>) رو
                روشن کن و برگرد.
              </span>
            </li>
            <li className="flex gap-3">
              <Step n={3} />
              <span>
                اگه پیام <span dir="ltr">Google Play Protect</span> اومد (مثلاً{" "}
                <span dir="ltr">“App blocked to protect your device”</span>)، روی{" "}
                <strong dir="ltr">More details</strong> و بعد <strong dir="ltr">Install anyway</strong> بزن. این هشدار
                برای هر اپی که از گوگل‌پلی نصب نشه نشون داده می‌شه و به معنی خطر نیست.
              </span>
            </li>
            <li className="flex gap-3">
              <Step n={4} />
              <span>تمومه! آپدیت‌های بعدی رو خود اپ خبر می‌ده و نصب می‌کنه؛ لازم نیست دوباره به این صفحه بیای.</span>
            </li>
          </ol>
        </section>

        <p className="mt-14 text-[13px] text-pearl-500 leading-7">
          آیفون داری؟ همین سایت رو توی سافاری باز کن؛ همهٔ امکانات اونجا هم هست. · به‌زودی در کافه‌بازار و مایکت.
        </p>

        <footer className="mt-10 pt-8 border-t border-white/[0.05] text-[11.5px] text-pearl-500 flex flex-wrap gap-4">
          <span dir="ltr">© Ravible</span>
          <Link href="/privacy/fa" className="hover:text-pearl-200 transition-colors">
            حریم خصوصی
          </Link>
          <Link href="/" className="hover:text-pearl-200 transition-colors">
            خانه
          </Link>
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
