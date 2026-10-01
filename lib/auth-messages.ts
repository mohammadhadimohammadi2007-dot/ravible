import type { ApiError } from "@/lib/api-client";

/**
 * Every auth code the server can emit → the sentence a real person sees.
 *
 * The API returns machine codes like `bad_csrf` and sometimes a `detail`
 * string. Older UI code fell back to `detail ?? "Sign-in failed"` which
 * meant a large class of errors — CSRF failure, rate limiting, transport
 * problems, 500s in prod (detail stripped) — all collapsed into one
 * useless message. This map is the single place that owns those strings so
 * every form reads the same on the same failure.
 *
 * `title` is a compact heading (fits inside the callout), `body` is the
 * plain-language explanation, and `hint` is an optional next-step line —
 * "try again", "check your inbox", etc. Keep them short: the callout is
 * a strip, not a modal.
 */
export type AuthMessage = {
  tone: "danger" | "warn" | "info";
  title: string;
  body: string;
  hint?: string;
};

const CODES: Record<string, AuthMessage> = {
  bad_credentials: {
    tone: "danger",
    title: "Email or password is wrong",
    body: "The address and the password we have on file don't match.",
    hint: "Check for a typo, or try resetting your password.",
  },
  unverified: {
    tone: "warn",
    title: "One more step",
    body: "Your password is correct, but you haven't confirmed your email yet.",
    hint: "Check your inbox (and spam) for a link from Ravible.",
  },
  mfa_required: {
    tone: "warn",
    title: "Two-factor authentication is on",
    body: "This account is set up to require a second factor, which isn't available yet.",
    hint: "Reach out to support to get back in.",
  },
  bad_csrf: {
    tone: "danger",
    title: "Session expired",
    body: "Your form was stale — a fresh security token is needed.",
    hint: "Reload the page and try again.",
  },
  rate_limited: {
    tone: "warn",
    title: "Too many attempts",
    body: "You've tried this a lot in a short time.",
    hint: "Wait a few minutes and try again.",
  },
  invalid_input: {
    tone: "danger",
    title: "Something looks off",
    body: "One of the fields didn't pass validation.",
    hint: "Double-check the values and try again.",
  },
  weak_password: {
    tone: "warn",
    title: "Password is too weak",
    body: "Pick one that's harder to guess.",
    hint: "At least 10 characters and mix upper, lower, digits and a symbol.",
  },
  email_taken: {
    tone: "info",
    title: "That email already has an account",
    body: "Someone (maybe you) already signed up with this address.",
    hint: "Sign in instead, or reset the password if you've forgotten it.",
  },
  handle_taken: {
    tone: "danger",
    title: "That ID is already taken",
    body: "Handles are unique across Ravible.",
    hint: "Try adding a number, or pick something different.",
  },
  closed: {
    tone: "info",
    title: "Signups are paused",
    body: "We're at capacity for the alpha right now.",
    hint: "Check back later — the door reopens when we scale up.",
  },
  conflict: {
    tone: "danger",
    title: "Couldn't save that",
    body: "Something about this account clashes with an existing one.",
  },
  payload_too_large: {
    tone: "danger",
    title: "That's too big",
    body: "The request went over our size limit.",
  },
  bad_token: {
    tone: "danger",
    title: "Link is expired or already used",
    body: "Reset and verification links are single-use and expire after a while.",
    hint: "Ask for a new one from the sign-in page.",
  },
  invalid_or_expired: {
    tone: "danger",
    title: "Link is expired or already used",
    body: "Reset and verification links are single-use and expire after a while.",
    hint: "Ask for a new one from the sign-in page.",
  },
  missing_token: {
    tone: "danger",
    title: "Link is missing a token",
    body: "The URL you opened isn't complete — it usually happens when a mail client shortens the address.",
    hint: "Open the original email and click the button again.",
  },
  google_disabled: {
    tone: "warn",
    title: "Google sign-in isn't set up here",
    body: "This server doesn't have the Google OAuth credentials configured.",
    hint: "Sign in with email and password instead.",
  },
  google_error: {
    tone: "danger",
    title: "Google sent an error",
    body: "Google refused the sign-in request. This is usually a temporary hiccup.",
    hint: "Try again — if it keeps happening, use email and password.",
  },
  google_missing_params: {
    tone: "danger",
    title: "Google callback was incomplete",
    body: "The redirect back from Google didn't include the expected parameters.",
    hint: "Start the flow again from the sign-in page.",
  },
  bad_oauth_state: {
    tone: "danger",
    title: "Sign-in session expired",
    body: "Your browser lost the security context we set up before sending you to Google — usually because it took too long.",
    hint: "Try again.",
  },
  google_exchange_failed: {
    tone: "danger",
    title: "Couldn't verify your Google account",
    body: "We reached Google but the credential exchange failed.",
    hint: "Try again in a moment.",
  },
  unverified_email: {
    tone: "warn",
    title: "Confirm your email with Google first",
    body: "Google says the address on this account hasn't been confirmed on their side.",
    hint: "Verify the email inside your Google account, then come back.",
  },
};

const NETWORK: AuthMessage = {
  tone: "danger",
  title: "Couldn't reach Ravible",
  body: "Your device didn't get a response from our servers.",
  hint: "Check your connection and try again.",
};

const GENERIC: AuthMessage = {
  tone: "danger",
  title: "Something went wrong",
  body: "We couldn't finish that just now.",
  hint: "Try again — if it keeps happening, tell us.",
};

/**
 * Look up a message by code alone. Useful for callback URLs that carry
 * `?error=<code>` — the page renders the AuthCallout for the code without
 * needing an ApiError to build it from.
 */
export function messageForCode(code: string | null | undefined): AuthMessage | null {
  if (!code) return null;
  return CODES[code] ?? GENERIC;
}

/**
 * Turn a thrown ApiError (or any error) into a display-ready message.
 * Prefers a mapped code, then a human-looking server `detail`, then a
 * generic. Also detects network failures where the request never landed.
 */
export function messageForError(err: unknown): AuthMessage {
  if (!err) return GENERIC;

  // A TypeError from `fetch` (no HTTP response at all) means the request
  // never landed. Treat that separately so the copy points at the network,
  // not at Ravible.
  if (err instanceof TypeError) return NETWORK;

  const e = err as Partial<ApiError>;
  if (e.code && CODES[e.code]) return CODES[e.code];

  // 5xx with no code — server-side crash. Don't leak, don't guess.
  if (typeof e.status === "number" && e.status >= 500) {
    return {
      tone: "danger",
      title: "Server hiccup",
      body: "Ravible responded, but with an error. This is on us.",
      hint: "Try again in a moment.",
    };
  }

  // If the server sent a short, human-looking detail — under 200 chars,
  // no braces (so we don't render the raw Zod flatten dump) — trust it.
  if (
    typeof e.detail === "string" &&
    e.detail.length > 0 &&
    e.detail.length < 200 &&
    !e.detail.includes("{") &&
    !e.detail.includes("[")
  ) {
    return { tone: "danger", title: "Try again", body: e.detail };
  }

  return GENERIC;
}
