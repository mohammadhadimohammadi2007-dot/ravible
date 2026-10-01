import { getIronSession, type IronSession, type SessionOptions } from "iron-session";
import { cookies } from "next/headers";
import { env, isProd } from "@/lib/env";

export type SessionData = {
  userId?: string;
  sessionId?: string; // DB session row id (revocation)
  createdAt?: number;
  csrfToken?: string;
  // Ephemeral state for the OAuth authorization-code round trip. Set on
  // `/api/auth/google/start` and read on the callback; cleared after use.
  // Kept in the same session cookie so a callback that arrives on a
  // different tab still sees the state that the start route saved.
  oauthState?: string;
  oauthVerifier?: string; // PKCE code_verifier
  oauthNext?: string; // where to send the user after a successful login
  oauthAppNonce?: string; // sha256 of the Android app's nonce (see app-handoff.ts)
};

export const sessionOptions: SessionOptions = {
  password: env.SESSION_SECRET,
  cookieName: "ravible_session",
  cookieOptions: {
    httpOnly: true,
    sameSite: "lax",
    secure: isProd,
    path: "/",
    maxAge: 60 * 60 * 24 * 30, // 30 days
  },
  ttl: 60 * 60 * 24 * 30,
};

export async function getSession(): Promise<IronSession<SessionData>> {
  const store = await cookies();
  return getIronSession<SessionData>(store, sessionOptions);
}
