import type { Metadata } from "next";

/**
 * Telegram Mini App entry — ultra-lightweight server-rendered page.
 *
 * Instead of importing React / Next runtime overhead for a page whose
 * whole job is `parse hash → POST → redirect`, we ship a minimal HTML
 * shell with an inline script that:
 *
 *   1. Reads `initData` from `window.location.hash` (Telegram puts the
 *      signed payload there under `tgWebAppData`) — no external SDK.
 *   2. Falls back to sessionStorage for the post-sign-in return trip
 *      (the hash gets stripped when we bounce through /sign-in).
 *   3. POSTs to /api/auth/telegram-webapp. On 200 → `/`. On 404 (not
 *      linked but caller is signed in) → try /api/user/telegram/link-webapp.
 *      On 401 → stash initData, redirect to /sign-in.
 *
 * The whole script is <2 KB. There is NO Telegram JS SDK fetch, NO
 * hydration wait, NO setTimeout — the redirect fires the moment the
 * page's HTML lands.
 */

export const metadata: Metadata = {
  title: "Opening Ravible…",
  robots: "noindex,nofollow",
};

// Runs in the browser as soon as it's parsed. Kept as a single top-level
// IIFE so it starts BEFORE the CSS parses and long before any framework
// bundle would have loaded.
const BOOT_SCRIPT = `
(function() {
  var PENDING_KEY = "ravible:pendingTgInitData";
  function initDataFromHash() {
    var raw = (location.hash || "").replace(/^#/, "");
    if (!raw) return null;
    var params = new URLSearchParams(raw);
    return params.get("tgWebAppData");
  }
  function stashInitData(s) {
    try { sessionStorage.setItem(PENDING_KEY, s); } catch (e) {}
  }
  function readStashedInitData() {
    try { return sessionStorage.getItem(PENDING_KEY); } catch (e) { return null; }
  }
  function clearStashedInitData() {
    try { sessionStorage.removeItem(PENDING_KEY); } catch (e) {}
  }
  function setStatus(t) { var el = document.getElementById("boot-title"); if (el) el.textContent = t; }
  function showError(t, d) {
    document.body.innerHTML =
      '<div style="min-height:100dvh;display:grid;place-items:center;padding:2rem;color:#f5f5f5;background:#0a0a0a;font-family:sans-serif;text-align:center">' +
      '<div style="max-width:24rem"><div style="font-size:10px;letter-spacing:.16em;text-transform:uppercase;color:#a5a4ff">Ravible × Telegram</div>' +
      '<h1 style="margin:.5rem 0 .5rem;font-size:22px;color:#fca5a5">' + t + '</h1>' +
      (d ? '<div style="font-size:12px;color:#a3a3a3">' + d + '</div>' : '') +
      '<a href="/" style="display:inline-block;margin-top:1rem;padding:.5rem 1rem;background:rgba(255,255,255,.06);border-radius:8px;color:#fff;text-decoration:none;font-size:12px">Continue as guest</a>' +
      '</div></div>';
  }

  var initData = initDataFromHash() || readStashedInitData();
  if (!initData) {
    showError("This page runs inside Telegram", "Open the AudioAX bot and press <em>Open Ravible</em>.");
    return;
  }
  stashInitData(initData);

  setStatus("Signing you in…");
  fetch("/api/auth/telegram-webapp", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ initData: initData }),
    credentials: "same-origin"
  }).then(function(r) {
    if (r.ok) {
      clearStashedInitData();
      location.replace("/");
      return null;
    }
    return r.json().catch(function() { return {}; }).then(function(body) { return { status: r.status, body: body }; });
  }).then(function(next) {
    if (!next) return;
    if (next.status === 404 && next.body && next.body.code === "not_linked") {
      // Try to link the current session (case: user was already signed
      // in on the site but never bound Telegram).
      return fetch("/api/user/telegram/link-webapp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ initData: initData }),
        credentials: "same-origin"
      }).then(function(r) {
        if (r.ok) {
          clearStashedInitData();
          location.replace("/");
          return;
        }
        if (r.status === 401) {
          // Not signed in yet. Bounce to /sign-in — after login the
          // browser will return here and pick up the stashed initData.
          location.replace("/sign-in?tgWebApp=1&next=/miniapp");
          return;
        }
        return r.json().catch(function() { return {}; }).then(function(b) {
          if (r.status === 409 && b.code === "tg_taken") {
            showError("This Telegram is already linked", "It's tied to a different Ravible account. Sign in to that account instead.");
          } else {
            showError("Couldn't link Telegram", b.detail || b.code || ("HTTP " + r.status));
          }
        });
      });
    }
    showError("Couldn't sign you in", next.body && (next.body.detail || next.body.code) || ("HTTP " + next.status));
  }).catch(function(e) {
    showError("Couldn't sign you in", (e && e.message) || String(e));
  });
})();
`.trim();

export default function MiniAppPage() {
  return (
    <div className="min-h-screen bg-ink-950 grid place-items-center p-8 text-pearl-50">
      <div className="max-w-sm w-full text-center">
        <div className="text-[10.5px] uppercase tracking-[0.16em] text-iris-300">
          Ravible × Telegram
        </div>
        <h1 id="boot-title" className="mt-3 font-display font-semibold text-[24px]">
          Opening Ravible…
        </h1>
        <div className="mx-auto mt-3 h-1 w-24 overflow-hidden rounded-full bg-white/[0.06]">
          <div className="h-full w-1/3 rounded-full bg-iris-500 animate-pulse" />
        </div>
      </div>
      {/* dangerouslySetInnerHTML is the load-bearing bit — this script
          runs the moment the browser parses it, without waiting for any
          Next.js runtime. No external SDK; hash-parsing gives us the
          same signed initData Telegram would hand out via `window.Telegram`. */}
      <script dangerouslySetInnerHTML={{ __html: BOOT_SCRIPT }} />
    </div>
  );
}
