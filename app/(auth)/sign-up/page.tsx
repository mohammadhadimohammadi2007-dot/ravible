"use client";

import Link from "next/link";
import { useMemo, useState } from "react";
import {
  AtSign,
  ArrowRight,
  Eye,
  EyeOff,
  Loader2,
  Lock,
  Mail,
  Mailbox,
  User,
} from "lucide-react";
import { api, type ApiError } from "@/lib/api-client";
import { AuthCallout } from "@/components/auth-callout";
import { GoogleSigninButton } from "@/components/google-signin-button";
import { messageForError, type AuthMessage } from "@/lib/auth-messages";
import { ratePasswordStrength, StrengthBar } from "@/components/password-strength";

export default function SignUpPage() {
  const [form, setForm] = useState({ email: "", handle: "", name: "", password: "" });
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<AuthMessage | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [done, setDone] = useState<{ email: string; mailSent: boolean } | null>(null);

  function bind(k: keyof typeof form) {
    return (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value });
  }

  // The ID is stored lowercase, and the field's pattern only accepts lowercase.
  // Rather than reject an uppercase keystroke, fold it down as it is typed —
  // "Ada" becomes "ada" under the cursor, which is what the server would do
  // anyway. Also strip disallowed characters at input time for the same reason.
  function bindHandle(e: React.ChangeEvent<HTMLInputElement>) {
    const raw = e.target.value.toLowerCase().replace(/[^a-z0-9_.]/g, "");
    setForm({ ...form, handle: raw });
  }

  const strength = useMemo(() => ratePasswordStrength(form.password), [form.password]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setMessage(null);
    setErrorCode(null);
    try {
      const res = await api<{ mailSent?: boolean }>("/api/auth/register", {
        method: "POST",
        body: JSON.stringify(form),
      });
      setDone({ email: form.email, mailSent: res.mailSent !== false });
    } catch (err) {
      setMessage(messageForError(err));
      setErrorCode((err as ApiError)?.code ?? null);
    } finally {
      setLoading(false);
    }
  }

  if (done && !done.mailSent) {
    // The account exists but the confirmation email didn't go out. Say so —
    // "check your inbox" would send the user hunting for a mail that isn't
    // coming — and point at the resend link on the sign-in page.
    return (
      <div className="text-center">
        <div className="mx-auto h-14 w-14 rounded-2xl grid place-items-center bg-amber-500/15 border border-amber-500/25 text-amber-300">
          <Mailbox size={22} />
        </div>
        <h1 className="mt-5 font-display font-semibold text-pearl-50 text-[32px] leading-tight tracking-tight">
          Account created.
        </h1>
        <p className="mt-2 text-[13.5px] text-pearl-400 max-w-sm mx-auto">
          We couldn&apos;t send the confirmation email to{" "}
          <span className="text-pearl-100 font-medium break-all">{done.email}</span> just now.
          Sign in with your new password and tap &ldquo;Resend confirmation email&rdquo;.
        </p>
        <div className="mt-6 flex items-center justify-center gap-3">
          <Link href="/verify" className="btn btn-primary">Enter email code</Link>
          <Link href="/sign-in" className="btn btn-primary text-[12.5px] inline-flex">
            Go to sign in
          </Link>
        </div>
      </div>
    );
  }

  if (done) {
    return (
      <div className="text-center">
        <div className="mx-auto h-14 w-14 rounded-2xl grid place-items-center bg-mint-500/15 border border-mint-500/25 text-mint-400">
          <Mailbox size={22} />
        </div>
        <h1 className="mt-5 font-display font-semibold text-pearl-50 text-[32px] leading-tight tracking-tight">
          Check your inbox.
        </h1>
        <p className="mt-2 text-[13.5px] text-pearl-400 max-w-sm mx-auto">
          We sent a confirmation code to{" "}
          <span className="text-pearl-100 font-medium break-all">{done.email}</span>. Click
          it to finish setting up your account.
        </p>
        <div className="mt-6 mx-auto max-w-sm rounded-xl border border-white/[0.07] bg-white/[0.02] px-4 py-3 text-left text-[12px] text-pearl-400 space-y-1.5">
          <div>&middot; The link expires in 24 hours.</div>
          <div>&middot; If you don&apos;t see it, look in your spam or promotions folder.</div>
          <div>&middot; The sender name is &ldquo;Ravible&rdquo;.</div>
        </div>
        <div className="mt-6 flex items-center justify-center gap-3">
          <Link href="/sign-in" className="btn btn-ghost text-[12.5px] inline-flex">
            Back to sign in
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div>
      <div className="text-[10.5px] uppercase tracking-[0.16em] text-iris-300">Join ravible</div>
      <h1 className="mt-2 font-display font-semibold text-pearl-50 text-[38px] leading-tight tracking-tight">
        Make a home for
        <br /> your rooms.
      </h1>
      <p className="mt-1.5 text-[13.5px] text-pearl-400">
        Two minutes to set up. Then you&apos;re one click from a room.
      </p>

      <form onSubmit={submit} className="mt-8 space-y-3" noValidate>
        <Field label="Name" icon={<User size={14} />} hint="What friends will see next to your rooms.">
          <input
            required
            value={form.name}
            onChange={bind("name")}
            minLength={2}
            maxLength={80}
            autoComplete="name"
            className="w-full bg-transparent outline-none text-[14px] text-pearl-50 placeholder:text-pearl-500"
            placeholder="Ada Lovelace"
          />
        </Field>
        <Field label="ID" icon={<AtSign size={14} />} hint="Lowercase letters, digits, dot or underscore.">
          <input
            required
            value={form.handle}
            onChange={bindHandle}
            minLength={3}
            maxLength={32}
            pattern="[a-z0-9_.]+"
            autoComplete="username"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            className="w-full bg-transparent outline-none text-[14px] text-pearl-50 placeholder:text-pearl-500"
            placeholder="ada.lovelace"
          />
        </Field>
        <Field label="Email" icon={<Mail size={14} />} hint="We only use this to sign you in and send confirmations.">
          <input
            type="email"
            required
            value={form.email}
            onChange={bind("email")}
            inputMode="email"
            autoComplete="email"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            className="w-full bg-transparent outline-none text-[14px] text-pearl-50 placeholder:text-pearl-500"
            placeholder="name@email.com"
          />
        </Field>
        <Field label="Password" icon={<Lock size={14} />}>
          <div className="flex items-center gap-2">
            <input
              type={showPassword ? "text" : "password"}
              required
              value={form.password}
              onChange={bind("password")}
              minLength={10}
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
        </Field>

        {message && (
          <AuthCallout
            message={message}
            action={
              errorCode === "email_taken" ? (
                <div className="flex flex-wrap gap-x-3 gap-y-1 text-[12px]">
                  <Link
                    href="/sign-in"
                    className="text-iris-300 font-medium hover:underline underline-offset-2"
                  >
                    Sign in instead
                  </Link>
                  <Link
                    href="/reset"
                    className="text-iris-300 font-medium hover:underline underline-offset-2"
                  >
                    Reset password
                  </Link>
                </div>
              ) : null
            }
          />
        )}

        <p className="text-[11px] text-pearl-500 pt-1">
          By continuing, you agree to keep it kind in every room you join.
        </p>

        <button
          type="submit"
          disabled={loading || !form.name || !form.handle || !form.email || strength.score < 2}
          className="btn btn-primary w-full text-[13.5px] mt-2 disabled:opacity-60"
        >
          {loading ? (
            <>
              <Loader2 size={15} className="animate-spin" />
              Creating your account…
            </>
          ) : (
            <>
              Create account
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

      <GoogleSigninButton label="Continue with Google" />

      <p className="mt-6 text-[12.5px] text-pearl-400 text-center">
        Already have an account?{" "}
        <Link href="/sign-in" className="text-iris-300 hover:text-pearl-100 transition-colors">
          Sign in
        </Link>
      </p>
    </div>
  );
}

function Field({
  label,
  icon,
  hint,
  children,
}: {
  label: string;
  icon?: React.ReactNode;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <label className="block rounded-xl border border-white/[0.07] bg-white/[0.02] px-3.5 py-2.5 focus-within:border-iris-500/40 focus-within:ring-1 focus-within:ring-iris-500/25 transition">
        <div className="text-[10.5px] uppercase tracking-[0.14em] text-pearl-400 mb-1 inline-flex items-center gap-1.5">
          {icon}
          {label}
        </div>
        {children}
      </label>
      {hint && <div className="mt-1 text-[11px] text-pearl-500 px-1">{hint}</div>}
    </div>
  );
}

