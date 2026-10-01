"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Smartphone } from "lucide-react";

/**
 * "Get the Android app" entry for the sidebar. Hidden inside the app itself
 * (Capacitor shell, or the `RavibleApp/x` user-agent suffix it appends) and
 * until mounted, so server and client render the same markup.
 */
export function GetAppLink({ onNavigate }: { onNavigate?: () => void }) {
  const [show, setShow] = useState(false);
  useEffect(() => {
    const cap = (window as unknown as { Capacitor?: { isNativePlatform?: () => boolean } }).Capacitor;
    const inApp = !!cap?.isNativePlatform?.() || /RavibleApp\//.test(navigator.userAgent);
    setShow(!inApp);
  }, []);
  if (!show) return null;
  return (
    <Link
      href="/download"
      onClick={onNavigate}
      className="flex items-center gap-2.5 px-3 py-2 rounded-lg text-[12.5px] text-pearl-300 hover:bg-white/[0.04] hover:text-pearl-50 transition-colors"
    >
      <Smartphone size={15} className="text-iris-300" />
      Get the Android app
    </Link>
  );
}
