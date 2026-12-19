"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { ArrowRight, Eye, EyeOff, KeyRound, Loader2, Lock, Mail } from "lucide-react";
import { api, type ApiError } from "@/lib/api-client";
import { safeNextPath } from "@/lib/utils";
import { AuthCallout } from "@/components/auth-callout";
import { GoogleSigninButton } from "@/components/google-signin-button";
import { messageForCode, messageForError, type AuthMessage } from "@/lib/auth-messages";

// See ./reset/page.tsx for context: Next 15 requires useSearchParams under
// a Suspense boundary for static-prerender to work.
export default function SignInPage() {
  return (
    <Suspense fallback={null}>
      <SignInPageInner />
    </Suspense>
  );
}

function SignInPageInner() {
  const router = useRouter();
  const params = useSearchParams();
  // Validated: an unchecked ?next= is an open redirect after login.
  const next = safeNextPath(params.get("next"));
  // OAuth failures redirect here with `?error=<code>`. Show the matching
  // AuthCallout on first render so the user sees why they're back on this
  // page instead of signed in.
  const oauthErrorCode = params.get("error");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<AuthMessage | null>(() =>
    messageForCode(oauthErrorCode),
  );
  // When login fails with `unverified`, offer to resend the confirmation
  // link instead of just parking the user with a "check your email" hint.
  const [showResend, setShowResend] = useState(false);
  const [resendState, setResendState] = useState<"idle" | "sending" | "sent">("idle");
  // Caps Lock warning is silent unless the password field is focused —
  // the field is where the mistake actually shows up.
  const [capsOn, setCapsOn] = useState(false);
  const [passwordFocused, setPasswordFocused] = useState(false);

  useEffect(() => {
    // Only reset the resend state when the address itself changes, so a
    // "sent" ack sticks while the user goes back to inspect a typo.
    setResendState("idle");
  }, [email]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    // Say what's missing instead of greying the button out until both
    // fields are filled — a disabled button gives no reason, and password
    // managers that fill late left it looking broken.
    if (!email.trim() || !password) {
      setMessage({
        tone: "warn",
        title: !email.trim() ? "Enter your email" : "Enter your password",
        body: "Both are needed to sign in.",
      });
      return;
    }
    setLoading(true);
    setMessage(null);
    setShowResend(false);
    try {
      await api("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ email, password }),
      });
      router.push(next);
      router.refresh();
    } catch (err) {
      const e = err as ApiError;
      setMessage(messageForError(err));
      if (e.code === "unverified") setShowResend(true);
    } finally {
      setLoading(false);
    }
  }

  async function resend() {
    if (!email || resendState === "sending") return;
    setResendState("sending");
    try {
      await api("/api/auth/resend-verification", {
        method: "POST",
        body: JSON.stringify({ email }),
      });
      setResendState("sent");
    } catch {
      // Endpoint is deliberately silent-on-failure to avoid enumerating
      // accounts. Treat every response as success on the UI side.
      setResendState("sent");
    }
  }

  return (
    <div>
      <div className="text-[10.5px] uppercase tracking-[0.16em] text-iris-300">Welcome back</div>
      <h1 className="mt-2 font-display font-semibold text-pearl-50 text-[38px] leading-tight tracking-tight">
        Sign in.
      </h1>
      <p className="mt-1.5 text-[13.5px] text-pearl-400">
        Your rooms and liked songs are right where you left them.
      </p>

      <form onSubmit={submit} className="mt-8 space-y-3" noValidate>
        <Field label="Email" icon={<Mail size={14} />}>
          <input
            type="email"
            required
            autoComplete="email"
            inputMode="email"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="w-full bg-transparent outline-none text-[14px] text-pearl-50 placeholder:text-pearl-500"
            placeholder="name@email.com"
          />
        </Field>
        <Field
          label="Password"
          icon={<Lock size={14} />}
          action={
            <Link href="/reset" className="text-[11.5px] text-iris-300 hover:text-pearl-100 transition-colors">
              Forgot password?
            </Link>
          }
        >
          <div className="flex items-center gap-2">
            <input
              type={showPassword ? "text" : "password"}
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              onFocus={() => setPasswordFocused(true)}
              onBlur={() => setPasswordFocused(false)}
              onKeyDown={(e) => setCapsOn(e.getModifierState?.("CapsLock") ?? false)}
              onKeyUp={(e) => setCapsOn(e.getModifierState?.("CapsLock") ?? false)}
              className="w-full bg-transparent outline-none text-[14px] text-pearl-50 placeholder:text-pearl-500"
              placeholder="Your password"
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
          {passwordFocused && capsOn && (
            // Live hint — moved out of the error area because the password
            // is still being typed and no submit has happened.
            <div className="mt-1.5 text-[11px] text-amber-300 inline-flex items-center gap-1">
              <KeyRound size={11} /> Caps Lock is on.
            </div>
          )}
        </Field>

        {message && (
          <AuthCallout
            message={message}
            action={
              showResend ? (
                <button
                  type="button"
                  onClick={resend}
                  disabled={resendState === "sending"}
                  className="text-[12px] text-iris-300 hover:text-iris-200 underline underline-offset-2 disabled:opacity-60"
                >
                  {resendState === "sent"
                    ? "Code sent — check your inbox (and spam)"
                    : resendState === "sending"
                      ? "Sending…"
                      : "Resend confirmation email"}
                </button>
              ) : null
            }
          />
        )}

        <button
          type="submit"
          disabled={loading}
          className="btn btn-primary w-full text-[13.5px] mt-4 disabled:opacity-60"
        >
          {loading ? (
            <>
              <Loader2 size={15} className="animate-spin" />
              Signing you in…
            </>
          ) : (
            <>
              Sign in
              <ArrowRight size={15} />
            </>
          )}
        </button>
      </form>

      <div className="flex items-center gap-3 my-6">
        <div className="flex-1 border-t border-white/[0.07]" />
        <span className="text-[10.5px] uppercase tracking-[0.14em] text-pearl-500">or</span>
        <div className="flex-1 border-t border-white/[0.07]" />
      </div>

      <Link href="/verify" className="block text-center text-sm text-iris-300">Enter email verification code</Link>
      <GoogleSigninButton nextPath={next !== "/" ? next : undefined} />

      <p className="mt-6 text-[12.5px] text-pearl-400 text-center">
        New here?{" "}
        <Link href="/sign-up" className="text-iris-300 hover:text-pearl-100 transition-colors">
          Create an account
        </Link>
      </p>
      {/* A way out that isn't "sign in or nothing" — most of the site
          (search, radio, public rooms) is open to guests. */}
      <p className="mt-2 text-[12px] text-center">
        <Link
          href={next}
          className="text-pearl-500 hover:text-pearl-200 transition-colors"
        >
          Continue without signing in
        </Link>
      </p>
    </div>
  );
}

function Field({
  label,
  icon,
  action,
  children,
}: {
  label: string;
  icon?: React.ReactNode;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <label className="block rounded-xl border border-white/[0.07] bg-white/[0.02] px-3.5 py-2.5 focus-within:border-iris-500/40 focus-within:ring-1 focus-within:ring-iris-500/25 transition">
      <div className="flex items-center justify-between text-[10.5px] uppercase tracking-[0.14em] text-pearl-400 mb-1">
        <span className="inline-flex items-center gap-1.5">
          {icon}
          {label}
        </span>
        {action}
      </div>
      {children}
    </label>
  );
}
