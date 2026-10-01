"use client";

import Link from "next/link";
import { useEffect } from "react";
import { AlertTriangle, RotateCw } from "lucide-react";

/**
 * Page-level error boundary for everything inside the app shell. A thrown
 * render used to take the whole screen down to a blank page; now the shell
 * (sidebar, player) stays up and the listener gets a retry.
 */
export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[app] page error", error);
  }, [error]);

  return (
    <div className="min-h-[60vh] grid place-items-center px-4">
      <div className="card rounded-2xl p-8 max-w-md w-full text-center">
        <div className="mx-auto h-12 w-12 rounded-2xl grid place-items-center bg-blush-500/15 text-blush-300">
          <AlertTriangle size={20} />
        </div>
        <h1 className="mt-4 text-[17px] font-semibold text-pearl-50">
          This page didn&apos;t load
        </h1>
        <p className="mt-1.5 text-[13px] text-pearl-400 leading-relaxed">
          It may be a connection hiccup. Your music keeps playing — try again
          in a moment.
        </p>
        <div className="mt-5 flex items-center justify-center gap-2">
          <button onClick={reset} className="btn btn-primary text-[12.5px]">
            <RotateCw size={13} />
            Try again
          </button>
          <Link href="/" className="btn text-[12.5px]">
            Go home
          </Link>
        </div>
        {error.digest && (
          <div className="mt-4 text-[10.5px] text-pearl-600 tabular-nums">
            Ref: {error.digest}
          </div>
        )}
      </div>
    </div>
  );
}
