import crypto from "node:crypto";
import { env } from "@/lib/env";

/**
 * Google OAuth 2.0 (OpenID Connect) — authorization-code + PKCE flow.
 *
 * Why PKCE for a confidential client:
 *   PKCE isn't strictly required when we have a client secret, but Google
 *   accepts it, and it means an attacker who intercepts the authorization
 *   code still can't redeem it without also having the code_verifier we
 *   kept in our session. Free defence in depth.
 *
 * Why we skip local id_token signature verification:
 *   We fetch the id_token directly from Google's token endpoint over TLS.
 *   Google explicitly documents that a token obtained this way — as opposed
 *   to one relayed through a third party — can be trusted without JWKS
 *   verification. See
 *   https://developers.google.com/identity/openid-connect/openid-connect#validatinganidtoken
 *   ("If you obtain the ID token by direct communication with Google over
 *   an intermediary-free HTTPS channel, you don't need to validate it").
 *   Sanity-checking iss/aud/exp is still worth doing because it costs
 *   nothing and catches accidental config drift.
 */

export const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";

/** Every allowed URL that Google can redirect back to. Must match the
 *  Authorized redirect URIs configured in the OAuth client. */
export function googleRedirectUri(): string {
  return `${env.APP_URL}/api/auth/google/callback`;
}

export function isGoogleEnabled(): boolean {
  return Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
}

function base64url(buf: Buffer): string {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** Cryptographically-random 32-byte state, base64url-encoded. */
export function newState(): string {
  return base64url(crypto.randomBytes(32));
}

/** PKCE code_verifier — 64 url-safe bytes (well inside Google's 43-128 range). */
export function newVerifier(): string {
  return base64url(crypto.randomBytes(48));
}

/** SHA-256(code_verifier), base64url, per RFC 7636 §4.2. */
export function challengeFor(verifier: string): string {
  return base64url(crypto.createHash("sha256").update(verifier).digest());
}

/** Build the redirect URL that starts the authorization flow. */
export function buildAuthUrl(opts: { state: string; challenge: string }): string {
  const p = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID!,
    redirect_uri: googleRedirectUri(),
    response_type: "code",
    scope: "openid email profile",
    state: opts.state,
    code_challenge: opts.challenge,
    code_challenge_method: "S256",
    // `select_account` forces the account chooser every time so a user with
    // multiple Google accounts doesn't get silently signed into whichever
    // one is currently active in the browser — a common source of "I signed
    // in with the wrong account" complaints.
    prompt: "select_account",
    access_type: "online",
    include_granted_scopes: "true",
  });
  return `${GOOGLE_AUTH_URL}?${p.toString()}`;
}

/**
 * Exchange the authorization code for an id_token (and access_token we
 * discard). Returns the decoded id_token claims after checking iss/aud/exp.
 */
export async function exchangeCode(code: string, verifier: string): Promise<GoogleClaims> {
  const body = new URLSearchParams({
    code,
    client_id: env.GOOGLE_CLIENT_ID!,
    client_secret: env.GOOGLE_CLIENT_SECRET!,
    redirect_uri: googleRedirectUri(),
    grant_type: "authorization_code",
    code_verifier: verifier,
  });
  const res = await fetch(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    throw new Error(`google token exchange failed: ${res.status} ${detail}`);
  }
  const data = (await res.json()) as { id_token?: string };
  if (!data.id_token) throw new Error("google token response missing id_token");

  const claims = decodeIdToken(data.id_token);

  // Basic sanity checks. `iss` is either "https://accounts.google.com" or
  // "accounts.google.com" per Google's docs — accept both. `aud` must be
  // this app's client id. `exp` must be in the future (with a small skew).
  const validIssuers = new Set(["https://accounts.google.com", "accounts.google.com"]);
  if (!validIssuers.has(claims.iss)) throw new Error(`unexpected id_token iss: ${claims.iss}`);
  if (claims.aud !== env.GOOGLE_CLIENT_ID) throw new Error("id_token aud mismatch");
  const now = Math.floor(Date.now() / 1000);
  if (claims.exp < now - 60) throw new Error("id_token expired");

  return claims;
}

export type GoogleClaims = {
  iss: string;
  aud: string;
  exp: number;
  iat: number;
  sub: string; // stable Google user id
  email: string;
  email_verified: boolean;
  name?: string;
  given_name?: string;
  family_name?: string;
  picture?: string;
};

function decodeIdToken(jwt: string): GoogleClaims {
  const parts = jwt.split(".");
  if (parts.length !== 3) throw new Error("malformed id_token");
  const payloadB64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
  const padded = payloadB64 + "===".slice((payloadB64.length + 3) % 4);
  const json = Buffer.from(padded, "base64").toString("utf8");
  return JSON.parse(json) as GoogleClaims;
}

/**
 * Turn an email into a starting handle guess. Strips the "+tag" alias and
 * everything after "@", then coerces to the handle character class
 * (lowercase letters, digits, `_`, `.`). Returned handles are between 3
 * and 32 chars; caller has to resolve conflicts.
 */
export function suggestHandle(email: string): string {
  const local = email.split("@")[0].split("+")[0];
  const safe = local.toLowerCase().replace(/[^a-z0-9_.]/g, "");
  const trimmed = safe.slice(0, 32);
  if (trimmed.length >= 3) return trimmed;
  return `${trimmed}${crypto.randomBytes(2).toString("hex")}`.slice(0, 32);
}
