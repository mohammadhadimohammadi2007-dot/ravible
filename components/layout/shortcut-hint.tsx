"use client";

import { useEffect, useState } from "react";

/**
 * The search-box shortcut badge, labelled for the visitor's platform: "⌘K" on
 * Apple devices, "Ctrl K" everywhere else. The badge used to say ⌘K to
 * Windows users, who have no ⌘ key. Server render says "Ctrl K" (the common
 * case) and a Mac swaps it after mount.
 */
export function ShortcutHint({ className }: { className?: string }) {
  const [mac, setMac] = useState(false);
  useEffect(() => {
    const p =
      (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ??
      navigator.platform ??
      "";
    setMac(/mac|iphone|ipad|ipod/i.test(p));
  }, []);
  return (
    <kbd aria-hidden className={className} suppressHydrationWarning>
      {mac ? "⌘K" : "Ctrl K"}
    </kbd>
  );
}
