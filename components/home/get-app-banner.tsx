"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Smartphone, X } from "lucide-react";

const DISMISS_KEY = "ravible-app-banner-dismissed";

/**
 * Home-page strip inviting Android browser visitors to install the app.
 * Only on Android, never inside the app itself, and gone for good once
 * dismissed. Renders nothing until mounted (UA + localStorage are client-only).
 */
export function GetAppBanner() {
  const [show, setShow] = useState(false);
  useEffect(() => {
    const ua = navigator.userAgent;
    const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
    if (!/Android/i.test(ua) || /RavibleApp\//.test(ua) || cap?.isNativePlatform?.()) return;
    try {
      if (localStorage.getItem(DISMISS_KEY)) return;
    } catch {}
    setShow(true);
  }, []);
  if (!show) return null;
  const dismiss = () => {
    setShow(false);
    try {
      localStorage.setItem(DISMISS_KEY, "1");
    } catch {}
  };
  return (
    <div
      dir="rtl"
      lang="fa"
      className="flex items-center gap-3 rounded-2xl border border-iris-500/20 bg-iris-500/[0.07] px-4 py-3"
    >
      <Smartphone size={20} className="text-iris-300 shrink-0" />
      <div className="min-w-0 flex-1 text-[13px] leading-6 text-pearl-200">
        اپ اندروید <span dir="ltr">Ravible</span>: پخش در پس‌زمینه و کنترل از روی نوتیف.
      </div>
      <Link href="/download" className="btn btn-primary shrink-0 px-3.5 py-1.5 text-[12.5px]">
        دانلود
      </Link>
      <button
        type="button"
        onClick={dismiss}
        aria-label="بستن"
        className="h-7 w-7 grid place-items-center rounded-lg text-pearl-400 hover:text-pearl-100 hover:bg-white/[0.06] shrink-0"
      >
        <X size={15} />
      </button>
    </div>
  );
}
