"use client";

/**
 * Small fetch wrapper that automatically attaches the CSRF token to all
 * state-changing requests. The token is fetched lazily and cached in memory
 * for the browser session.
 */

let csrfCache: string | null = null;
let csrfPromise: Promise<string> | null = null;

export type ApiError = { code: string; detail?: string; status: number };

async function getCsrf(): Promise<string> {
  if (csrfCache) return csrfCache;
  if (csrfPromise) return csrfPromise;
  csrfPromise = fetch("/api/auth/csrf", { credentials: "same-origin", cache: "no-store" })
    .then(async (r) => {
      // A proxy error page (502/503 HTML) used to blow up in `r.json()` as a
      // SyntaxError, which the forms rendered as a meaningless generic error.
      const d = r.ok ? await r.json().catch(() => null) : null;
      if (typeof d?.token !== "string" || !d.token) {
        const e: ApiError = { code: `http_${r.ok ? 502 : r.status}`, status: r.ok ? 502 : r.status };
        throw e;
      }
      csrfCache = d.token as string;
      return csrfCache;
    })
    .finally(() => {
      csrfPromise = null;
    });
  return csrfPromise;
}

export async function api<T = unknown>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const method = (init.method || "GET").toUpperCase();
  const mutating = method !== "GET" && method !== "HEAD" && method !== "OPTIONS";
  const headers = new Headers(init.headers);
  headers.set("accept", "application/json");
  if (init.body && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }

  const send = async () => {
    if (mutating) headers.set("x-csrf-token", await getCsrf());
    const res = await fetch(path, { ...init, headers, credentials: "same-origin" });
    const isJson = res.headers.get("content-type")?.includes("application/json");
    return { res, body: isJson ? await res.json().catch(() => null) : null };
  };

  let { res, body } = await send();
  // The token lives in the session cookie, and the server drops that cookie
  // whenever a session ends (sign-up, logout, a revoked or expired session)
  // while this tab keeps the token it cached earlier. The next POST then failed
  // with `bad_csrf` until a manual reload — most visibly the first sign-in
  // right after creating an account. Fetch a fresh token and retry once.
  if (mutating && res.status === 403 && body?.error === "bad_csrf") {
    csrfCache = null;
    ({ res, body } = await send());
  }

  if (!res.ok) {
    const e: ApiError = {
      code: body?.error ?? `http_${res.status}`,
      detail: body?.detail,
      status: res.status,
    };
    throw e;
  }
  return body as T;
}
