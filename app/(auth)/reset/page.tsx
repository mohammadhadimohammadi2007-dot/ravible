"use client";

import Link from "next/link";
import { Suspense, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { CheckCircle2, Eye, EyeOff, Loader2, Lock, Mail, Mailbox } from "lucide-react";
import { api, type ApiError } from "@/lib/api-client";
import { EmailCodeForm } from "@/components/email-code-form";
import { AuthCallout } from "@/components/auth-callout";
import { messageForError, type AuthMessage } from "@/lib/auth-messages";
import { ratePasswordStrength, StrengthBar } from "@/components/password-strength";

// Next 15 refuses to prerender any page that reads useSearchParams outside a
// Suspense boundary — see https://nextjs.org/docs/messages/missing-suspense-with-csr-bailout.
// Wrap the token-branching inner component so the outer default export has no
// hooks Next needs to defer on. Fallback is empty; the branching resolves on
// hydrate and both sub-forms already render instantly.
export default function ResetPage() {
  return (
    <Suspense fallback={null}>
      <ResetPageInner />
    </Suspense>
  );
}

function ResetPageInner() {
  const params = useSearchParams();
  const [token, setToken] = useState(params.get("token"));
  return token ? <ConfirmReset token={token} /> : <RequestReset onCode={setToken} />;
}

function RequestReset({ onCode }: { onCode: (code: string) => void }) {
  const [email, setEmail] = useState("");
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<AuthMessage | null>(null);
  const [sent, setSent] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setMessage(null);
    try {
      await api("/api/auth/request-reset", {
        method: "POST",
        body: JSON.stringify({ email }),
      });
      setSent(email);
    } catch (err) {
      // Rate-limits and CSRF failures still land here even though the
      // endpoint itself doesn't expose whether the address exists.
      setMessage(messageForError(err));
    } finally {
      setLoading(false);
    }
  }

  if (sent) {
    return (
      <div className="text-center">
        <div className="mx-auto h-14 w-14 rounded-2xl grid place-items-center bg-mint-500/15 border border-mint-500/25 text-mint-400">
          <Mailbox size={22} />
        </div>
        <h1 className="mt-5 font-display font-semibold text-pearl-50 text-[32px] leading-tight tracking-tight">
          Check your inbox.
        </h1>
        <p className="mt-2 text-[13.5px] text-pearl-400 max-w-sm mx-auto">
          If a Ravible account exists for{" "}
          <span className="text-pearl-100 font-medium break-all">{sent}</span>, we sent it
          a reset code. Enter it within 30 minutes.
        </p>
        <EmailCodeForm onCode={onCode} />
        <div className="mt-6 mx-auto max-w-sm rounded-xl border border-white/[0.07] bg-white/[0.02] px-4 py-3 text-left text-[12px] text-pearl-400 space-y-1.5">
          <div>&middot; The email arrives from Ravible within a minute.</div>
          <div>&middot; It often lands in the spam or promotions folder — check there first.</div>
          <div>
            &middot; No email?{" "}
            <button
              type="button"
              onClick={() => setSent(null)}
              className="text-iris-300 hover:text-pearl-100 underline underline-offset-2"
            >
              Try a different address
            </button>
            .
          </div>
        </div>
        <Link href="/sign-in" className="btn btn-ghost text-[12.5px] mt-6 inline-flex">
          Back to sign in
        </Link>
      </div>
    );
  }

  return (
    <div>
      <div className="text-[10.5px] uppercase tracking-[0.16em] text-iris-300">Password reset</div>
      <h1 className="mt-2 font-display font-semibold text-pearl-50 text-[38px] leading-tight tracking-tight">
        Forgot it.
        <br /> No trouble.
      </h1>
      <p className="mt-1.5 text-[13.5px] text-pearl-400">
        Type the email you signed up with. We&apos;ll send a code to set a new password.
      </p>

      <form onSubmit={submit} className="mt-8 space-y-3" noValidate>
        <label className="block rounded-xl border border-white/[0.07] bg-white/[0.02] px-3.5 py-2.5 focus-within:border-iris-500/40 focus-within:ring-1 focus-within:ring-iris-500/25 transition">
          <div className="text-[10.5px] uppercase tracking-[0.14em] text-pearl-400 mb-1 inline-flex items-center gap-1.5">
            <Mail size={14} /> Email
          </div>
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            inputMode="email"
            autoComplete="email"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            className="w-full bg-transparent outline-none text-[14px] text-pearl-50 placeholder:text-pearl-500"
            placeholder="name@email.com"
          />
        </label>

        {message && <AuthCallout message={message} />}

        <button
          type="submit"
          disabled={loading || !email}
          className="btn btn-primary w-full text-[13.5px] mt-4 disabled:opacity-60"
        >
          {loading ? (
            <>
              <Loader2 size={15} className="animate-spin" />
              Sending…
            </>
          ) : (
            "Send reset code"
          )}
        </button>
      </form>
      <details className="mt-5 text-sm text-pearl-300">
        <summary className="cursor-pointer">I already have a reset code</summary>
        <EmailCodeForm onCode={onCode} />
      </details>
      <div className="divider my-6" />
      <p className="text-[12.5px] text-pearl-400 text-center">
        Remembered it?{" "}
        <Link href="/sign-in" className="text-iris-300 hover:text-pearl-100 transition-colors">
          Sign in
        </Link>
      </p>
    </div>
  );
}

function ConfirmReset({ token }: { token: string }) {
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [message, setMessage] = useState<AuthMessage | null>(null);
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);

  const strength = useMemo(() => ratePasswordStrength(password), [password]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setMessage(null);
    try {
      await api("/api/auth/confirm-reset", {
        method: "POST",
        body: JSON.stringify({ token, password }),
      });
      setDone(true);
    } catch (err) {
      // The API returns `bad_token` on stale/used links — the dictionary
      // covers that with a "link expired" message.
      const e = err as ApiError;
      if (e.code === "invalid_input" || e.status === 400) {
        setMessage({
          tone: "danger",
          title: "Code is invalid or expired",
          body: "This reset code may have expired or already been used. Codes are valid for 30 minutes.",
          hint: "Request a new one from the sign-in page.",
        });
      } else {
        setMessage(messageForError(err));
      }
    } finally {
      setLoading(false);
    }
  }

  if (done) {
    return (
      <div className="text-center">
        <div className="mx-auto h-14 w-14 rounded-2xl grid place-items-center bg-mint-500/15 border border-mint-500/25 text-mint-400">
          <CheckCircle2 size={22} />
        </div>
        <h1 className="mt-5 font-display font-semibold text-pearl-50 text-[32px] leading-tight tracking-tight">
          Password updated.
        </h1>
        <p className="mt-2 text-[13.5px] text-pearl-400">
          You&apos;ve been signed out everywhere. Sign back in with your new password.
        </p>
        <Link href="/sign-in" className="btn btn-primary text-[12.5px] mt-6 inline-flex">
          Sign in
        </Link>
      </div>
    );
  }

  return (
    <div>
      <div className="text-[10.5px] uppercase tracking-[0.16em] text-iris-300">Almost there</div>
      <h1 className="mt-2 font-display font-semibold text-pearl-50 text-[38px] leading-tight tracking-tight">
        Set a new password.
      </h1>
      <p className="mt-1.5 text-[13.5px] text-pearl-400">
        Pick something you haven&apos;t used elsewhere. This link is single-use.
      </p>

      <form onSubmit={submit} className="mt-8 space-y-3" noValidate>
        <label className="block rounded-xl border border-white/[0.07] bg-white/[0.02] px-3.5 py-2.5 focus-within:border-iris-500/40 focus-within:ring-1 focus-within:ring-iris-500/25 transition">
          <div className="text-[10.5px] uppercase tracking-[0.14em] text-pearl-400 mb-1 inline-flex items-center gap-1.5">
            <Lock size={14} /> New password
          </div>
          <div className="flex items-center gap-2">
            <input
              type={showPassword ? "text" : "password"}
              required
              minLength={10}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="new-password"
              className="w-full bg-transparent outline-none text-[14px] text-pearl-50 placeholder:text-pearl-500"
              placeholder="At least 10 characters"
            />
            <button
              type="button"
              onClick={() => setShowPassword((v) => !v)}
              aria-label={showPassword ? "Hide password" : "Show password"}
              title={showPassword ? "Hide password" : "Show password"}
              className="shrink-0 text-pearl-400 hover:text-pearl-100 transition-colors"
              tabIndex={-1}
            >
              {showPassword ? <EyeOff size={15} /> : <Eye size={15} />}
            </button>
          </div>
          <StrengthBar strength={strength} />
        </label>

        {message && <AuthCallout message={message} />}

        <button
          type="submit"
          disabled={loading || strength.score < 2}
          className="btn btn-primary w-full text-[13.5px] mt-4 disabled:opacity-60"
        >
          {loading ? (
            <>
              <Loader2 size={15} className="animate-spin" />
              Updating…
            </>
          ) : (
            "Update password"
          )}
        </button>
      </form>
    </div>
  );
}

