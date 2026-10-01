import { redis } from "@/lib/redis";
import { generateToken, hashToken } from "@/lib/auth/tokens";
import { safeEqual } from "@/lib/auth/crypto";

/**
 * Google sign-in hand-off for the Android app.
 *
 * Google refuses OAuth inside an embedded WebView, so the app runs the flow in
 * a Chrome Custom Tab, passing a random nonce as `?app=<nonce>` on the start
 * route. The callback then can't just set a cookie — that cookie would land in
 * Chrome, not in the app's WebView. Instead it stores the freshly minted
 * session under a one-time token and bounces to
 * `ir.calixam.ravible://auth?t=<token>`; the app opens
 * `/api/auth/app-exchange?t=<token>&n=<nonce>` in its WebView, which sets the
 * cookie there.
 *
 * The nonce never leaves the app except over TLS to us, so another app that
 * registers the same URL scheme and grabs the token still can't redeem it.
 */

export const APP_SCHEME = "ir.calixam.ravible";

const KEY = (tokenHash: string) => `ravible:app-auth:${tokenHash}`;
const TTL_SECONDS = 120;

const NONCE_RE = /^[a-f0-9]{32,128}$/;

/** Validates the `?app=` value and returns its hash for the session, or undefined. */
export function appNonceHash(raw: string | null): string | undefined {
  if (!raw || !NONCE_RE.test(raw)) return undefined;
  return hashToken(raw);
}

type Handoff = { userId: string; sessionId: string; next: string; nonceHash: string };

export async function issueAppHandoff(h: Handoff): Promise<string | null> {
  if (!redis) return null;
  const token = generateToken(32);
  await redis.set(KEY(hashToken(token)), JSON.stringify(h), "EX", TTL_SECONDS);
  return token;
}

/** Single use: the token is deleted whether or not the nonce matches. */
export async function consumeAppHandoff(
  token: string | null,
  nonce: string | null,
): Promise<Omit<Handoff, "nonceHash"> | null> {
  if (!redis || !token || !nonce) return null;
  if (token.length < 16 || token.length > 128 || !NONCE_RE.test(nonce)) return null;
  const raw = await redis.getdel(KEY(hashToken(token)));
  if (!raw) return null;
  let h: Handoff;
  try {
    h = JSON.parse(raw) as Handoff;
  } catch {
    return null;
  }
  if (!safeEqual(h.nonceHash, hashToken(nonce))) return null;
  return { userId: h.userId, sessionId: h.sessionId, next: h.next };
}

/**
 * Tiny page that sends the Custom Tab back into the app. A bare 302 to a
 * custom scheme is sometimes swallowed by the browser, so this tries
 * automatically and also offers a button (a real user gesture).
 */
export function appReturnPage(token: string): Response {
  const href = `${APP_SCHEME}://auth?t=${encodeURIComponent(token)}`;
  const html = `<!doctype html>
<html lang="fa" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Ravible</title>
<style>
html,body{margin:0;height:100%;background:#07060D;color:#EDE9FE;font-family:system-ui,sans-serif}
.w{height:100%;display:grid;place-items:center;text-align:center;padding:24px;box-sizing:border-box}
p{color:#9A94BA;font-size:14px;line-height:1.9;margin:0 0 20px}
a{display:inline-block;padding:12px 28px;border-radius:9999px;background:#7C5CFF;color:#fff;text-decoration:none;font-size:15px}
</style></head>
<body><div class="w"><div>
<p>ورود انجام شد. برای ادامه به اپ Ravible برگرد.</p>
<a id="go" href="${href}">بازگشت به اپ</a>
</div></div>
<script>location.replace(document.getElementById("go").href);</script>
</body></html>`;
  return new Response(html, {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
    },
  });
}
