/**
 * Shared undici dispatcher for outbound traffic through the xray HTTP proxy.
 *
 * Every module that fetches through the tunnel — the audio proxy in
 * `app/api/tracks/stream/route.ts`, the Innertube search client, the
 * Innertube player client — pulls the same instance from here. This is
 * load-bearing: undici's ProxyAgent keeps a per-(proxy, upstream) connection
 * pool, so ONE preconnect from resolveInnertubePlayer warms the same
 * CONNECT tunnel that initialUpstream will reuse a moment later.
 *
 * If each module built its own ProxyAgent (which they did before this file
 * existed), the preconnect trick was inert — the pools were separate, so
 * the second call to the same googlevideo host still paid a full TLS
 * handshake through the proxy.
 */

let cached: unknown | undefined;

/**
 * Returns `{ dispatcher }` ready to spread into a `fetch` options object,
 * or `undefined` when no proxy is configured (in which case fetch uses the
 * global agent, same as the pre-shared-dispatcher behaviour).
 *
 * Returned as a partial options object rather than the bare dispatcher so
 * callers can spread it unconditionally: `{...opts, ...(await getXray())}`.
 */
export async function getXrayDispatcher(): Promise<Record<string, unknown> | undefined> {
  const proxyUrl = process.env.TANDEM_STREAM_PROXY_URL ?? "";
  if (!proxyUrl) return undefined;
  if (cached === undefined) {
    const { ProxyAgent } = await import("undici");
    // Larger connection pool than undici's default of 10 keeps a burst of
    // hybrid-streamer chunk fetches from serialising behind one another.
    cached = new ProxyAgent({
      uri: proxyUrl,
      connections: 32,
      keepAliveTimeout: 30_000,
      keepAliveMaxTimeout: 60_000,
    });
  }
  return { dispatcher: cached };
}
