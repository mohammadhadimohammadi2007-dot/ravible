"use client";

import Link from "next/link";
import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { CheckCircle2, Loader2, XCircle } from "lucide-react";
import { api } from "@/lib/api-client";

// See ./reset/page.tsx for context: Next 15 requires useSearchParams under
// a Suspense boundary for static-prerender to work.
export default function VerifyPage() {
  return (
    <Suspense fallback={null}>
      <VerifyPageInner />
    </Suspense>
  );
}

type State = "pending" | "ok" | "fail" | "missing";

function VerifyPageInner() {
  const params = useSearchParams();
  const token = params.get("token");
  // Distinguishing "no token at all" from "token but rejected" lets us
  // give the missing-token case a copy that says why (link mangled by an
  // email client, or the URL was hand-typed).
  const [state, setState] = useState<State>(token ? "pending" : "missing");

  useEffect(() => {
    if (!token) return;
    api("/api/auth/verify-email", {
      method: "POST",
      body: JSON.stringify({ token }),
    })
      .then(() => setState("ok"))
      .catch(() => setState("fail"));
  }, [token]);

  return (
    <div className="text-center">
      {state === "pending" && (
        <>
          <div className="mx-auto h-14 w-14 rounded-2xl grid place-items-center bg-white/[0.05] border border-white/[0.06] text-iris-300">
            <Loader2 size={22} className="animate-spin" />
          </div>
          <h1 className="mt-5 font-display font-semibold text-pearl-50 text-[32px] leading-tight tracking-tight">
            Confirming your email…
          </h1>
          <p className="mt-2 text-[13.5px] text-pearl-400">
            One moment while we check your link.
          </p>
        </>
      )}
      {state === "ok" && (
        <>
          <div className="mx-auto h-14 w-14 rounded-2xl grid place-items-center bg-mint-500/15 border border-mint-500/25 text-mint-400">
            <CheckCircle2 size={22} />
          </div>
          <h1 className="mt-5 font-display font-semibold text-pearl-50 text-[32px] leading-tight tracking-tight">
            Email confirmed.
          </h1>
          <p className="mt-2 text-[13.5px] text-pearl-400">
            You&apos;re all set. Sign in and start a room.
          </p>
          <Link href="/sign-in" className="btn btn-primary text-[12.5px] mt-6 inline-flex">
            Sign in
          </Link>
        </>
      )}
      {state === "fail" && (
        <>
          <div className="mx-auto h-14 w-14 rounded-2xl grid place-items-center bg-blush-500/15 border border-blush-500/25 text-blush-400">
            <XCircle size={22} />
          </div>
          <h1 className="mt-5 font-display font-semibold text-pearl-50 text-[32px] leading-tight tracking-tight">
            This link didn&apos;t work.
          </h1>
          <p className="mt-2 text-[13.5px] text-pearl-400 max-w-sm mx-auto">
            It may have expired (they last 24 hours) or already been used.
          </p>
          <p className="mt-2 text-[12.5px] text-pearl-500 max-w-sm mx-auto">
            Try signing in — if the account is still unconfirmed, we&apos;ll offer to send
            a fresh link.
          </p>
          <Link href="/sign-in" className="btn btn-primary text-[12.5px] mt-6 inline-flex">
            Go to sign in
          </Link>
        </>
      )}
      {state === "missing" && (
        <>
          <div className="mx-auto h-14 w-14 rounded-2xl grid place-items-center bg-white/[0.05] border border-white/[0.06] text-pearl-400">
            <XCircle size={22} />
          </div>
          <h1 className="mt-5 font-display font-semibold text-pearl-50 text-[32px] leading-tight tracking-tight">
            No token on this link.
          </h1>
          <p className="mt-2 text-[13.5px] text-pearl-400 max-w-sm mx-auto">
            Your email client may have shortened the URL. Open the message and click the
            &quot;Confirm email&quot; button again.
          </p>
          <Link href="/sign-in" className="btn btn-ghost text-[12.5px] mt-6 inline-flex">
            Back to sign in
          </Link>
        </>
      )}
    </div>
  );
}
