"use client";

import { useEffect, useState } from "react";

export function greetingFor(hour: number): string {
  if (hour < 5) return "Still up";
  if (hour < 12) return "Good morning";
  if (hour < 18) return "Good afternoon";
  if (hour < 22) return "Good evening";
  return "Late night";
}

/**
 * The hero greeting, in the listener's own time zone. The server renders in
 * UTC, so a Tehran visitor at 21:00 (17:30 UTC) was told "Good afternoon".
 * The server's guess is kept for the first paint and swapped for the local
 * one after mount; suppressHydrationWarning covers that single text node.
 */
export function LocalGreeting({ fallback }: { fallback: string }) {
  const [text, setText] = useState(fallback);
  useEffect(() => {
    setText(greetingFor(new Date().getHours()));
  }, []);
  return <span suppressHydrationWarning>{text}</span>;
}
