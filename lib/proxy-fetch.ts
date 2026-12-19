/**
 * HTTP JSON GET that transparently routes through the configured HTTPS
 * proxy (Xray → offshore gateway) when `AUDIO_PROXY_URL` is set.
 *
 * Origin story: this project runs on an Iranian VPS where the SNI
 * middleman resets TLS for a wide list of hosts — iTunes, Wikipedia,
 * Spotify, YouTube. Any raw `fetch()` to those hostnames dies before the
 * app ever sees a response body, which was why the artist profile page
 * silently returned an empty `image: null` shell (see `lib/spotify.ts`
 * for the same problem solved for the Spotify import path).
 *
 * We use `https-proxy-agent` — the same lib the audio bridge relies on
 * and that is proven to survive Xray's CONNECT tunnel. Undici v7's
 * built-in ProxyAgent kills the socket right before TLS handshake on
 * this setup, so we do NOT reach for `fetch({ dispatcher })`.
 *
 * The helper is small on purpose: only what the artists route needs.
 * Response is parsed as JSON, timeouts hard-fail, non-2xx returns null.
 */

import * as https from "node:https";
import * as http from "node:http";
import { HttpsProxyAgent } from "https-proxy-agent";
import { env } from "@/lib/env";

const proxyAgent: HttpsProxyAgent<string> | null = env.AUDIO_PROXY_URL
  ? new HttpsProxyAgent(env.AUDIO_PROXY_URL)
  : null;

export function proxyConfigured(): boolean {
  return proxyAgent !== null;
}

/**
 * Does this URL actually serve bytes?
 *
 * Deezer answers with a well-formed picture URL for every artist, including
 * the ones it has no photograph of — and that URL returns an empty body. The
 * link looks real, so the profile accepted it, showed a broken image, and
 * never fell through to the Wikipedia portrait it should have used.
 *
 * A one-byte ranged GET settles it without pulling the image: 206 with a body
 * means there is a file, and anything else — 200 with nothing, 404, 416 —
 * means there is not.
 */
export async function urlHasContent(url: string, timeoutMs = 6000): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const u = new URL(url);
    const isHttps = u.protocol === "https:";
    const lib = isHttps ? https : http;
    const req = lib.request(
      {
        host: u.hostname,
        port: Number(u.port) || (isHttps ? 443 : 80),
        path: `${u.pathname}${u.search}`,
        method: "GET",
        headers: { Range: "bytes=0-0", "User-Agent": "RavibleMusic/1.0" },
        ...(proxyAgent ? { agent: proxyAgent } : {}),
        ALPNProtocols: ["http/1.1"],
        servername: u.hostname,
        timeout: timeoutMs,
      } as https.RequestOptions,
      (res) => {
        let bytes = 0;
        res.on("data", (c: Buffer) => (bytes += c.length));
        res.on("end", () => resolve((res.statusCode ?? 0) < 400 && bytes > 0));
        res.on("error", () => resolve(false));
      },
    );
    req.on("timeout", () => {
      req.destroy();
      resolve(false);
    });
    req.on("error", () => resolve(false));
    req.end();
  });
}

export async function proxyJson<T>(
  url: string,
  init?: { timeoutMs?: number; headers?: Record<string, string> },
): Promise<T | null> {
  const timeoutMs = init?.timeoutMs ?? 8000;
  const headers = {
    Accept: "application/json",
    "User-Agent": "RavibleMusic/1.0 (+https://ravible.local)",
    ...(init?.headers ?? {}),
  };

  // No proxy configured → use the platform fetch. Same interface, so a
  // dev machine outside Iran doesn't need any config to get real data.
  if (!proxyAgent) {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), timeoutMs);
    try {
      const r = await fetch(url, {
        cache: "no-store",
        signal: ac.signal,
        headers,
      });
      if (!r.ok) return null;
      return (await r.json()) as T;
    } catch (e) {
      console.warn("[proxy-fetch] direct failed", url, (e as Error).message);
      return null;
    } finally {
      clearTimeout(t);
    }
  }

  // Proxy path — go through node:https so we can attach the agent. Xray's
  // sniffing CONNECT tunnel is finicky; ALPNProtocols + explicit SNI keep
  // it happy (see spotify.ts for the war story).
  return new Promise<T | null>((resolve) => {
    const u = new URL(url);
    const isHttps = u.protocol === "https:";
    const lib = isHttps ? https : http;
    const reqOptions = {
      host: u.hostname,
      port: Number(u.port) || (isHttps ? 443 : 80),
      path: `${u.pathname}${u.search}`,
      method: "GET",
      headers,
      agent: proxyAgent,
      ALPNProtocols: ["http/1.1"],
      servername: u.hostname,
      timeout: timeoutMs,
      signal: AbortSignal.timeout(timeoutMs),
    } as https.RequestOptions;

    let settled = false;
    const finish = (v: T | null) => {
      if (settled) return;
      settled = true;
      resolve(v);
    };

    const req = lib.request(reqOptions, (res) => {
      const status = res.statusCode ?? 0;
      if (status < 200 || status >= 300) {
        res.resume();
        return finish(null);
      }
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => {
        try {
          const text = Buffer.concat(chunks).toString("utf8");
          finish(JSON.parse(text) as T);
        } catch {
          finish(null);
        }
      });
      res.on("error", () => finish(null));
    });
    req.on("timeout", () => {
      req.destroy();
      finish(null);
    });
    req.on("error", (e) => {
      if (e.name !== "AbortError") console.warn("[proxy-fetch] proxied failed", url, e.message);
      finish(null);
    });
    req.end();
  });
}
