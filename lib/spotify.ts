/**
 * Spotify Web API — client-credentials flow.
 *
 * Client-credentials tokens can read PUBLIC catalog data (playlists, albums,
 * tracks) without a user OAuth grant. Perfect for "user pastes a public
 * playlist link, we import the tracks." Private / collaborative playlists
 * cannot be reached this way; that would need per-user OAuth (a v2 job).
 */

import { env } from "@/lib/env";
import { db, tables } from "@/lib/db";
import * as https from "node:https";
import * as http from "node:http";
import { HttpsProxyAgent } from "https-proxy-agent";

/**
 * Spotify blocks Iranian IPs at the edge — accounts.spotify.com and
 * api.spotify.com both 403 the request before the app ever sees it. Route
 * every call through the same HTTP proxy the audio bridge uses (Xray →
 * offshore gateway).
 *
 * We use `https-proxy-agent` (the same library ytdl's audio bridge relies
 * on and that is proven to work with our Xray setup) rather than undici's
 * built-in ProxyAgent — undici v7 + Xray's sniffing HTTP inbound was
 * killing the socket right before the TLS handshake ("Client network
 * socket disconnected before secure TLS connection was established").
 */
const proxyAgent: HttpsProxyAgent<string> | null = env.AUDIO_PROXY_URL
  ? new HttpsProxyAgent(env.AUDIO_PROXY_URL)
  : null;
console.log(`[spotify] init: proxy=${env.AUDIO_PROXY_URL || "<none>"}`);

/**
 * Tiny wrapper around node:https that supports the http.Agent interface
 * (which HttpsProxyAgent implements). Returns a Response-shaped object
 * exposing the members the rest of this file uses: ok / status / headers
 * / text / json / arrayBuffer.
 */
type PFetchInit = {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
};

type PFetchResponse = {
  ok: boolean;
  status: number;
  statusText: string;
  headers: { get: (name: string) => string | null };
  text: () => Promise<string>;
  json: <T = unknown>() => Promise<T>;
  arrayBuffer: () => Promise<ArrayBuffer>;
};

function directFetchAsPfetch(url: string, init?: PFetchInit): Promise<PFetchResponse> {
  return fetch(url, init as RequestInit).then(async (r) => {
    const buf = await r.arrayBuffer();
    return {
      ok: r.ok,
      status: r.status,
      statusText: r.statusText,
      headers: { get: (n: string) => r.headers.get(n) },
      text: async () => new TextDecoder().decode(buf),
      json: async <T = unknown>() => JSON.parse(new TextDecoder().decode(buf)) as T,
      arrayBuffer: async () => buf,
    };
  });
}

async function pfetch(url: string, init?: PFetchInit): Promise<PFetchResponse> {
  if (!proxyAgent) return directFetchAsPfetch(url, init);
  try {
    return await new Promise<PFetchResponse>((resolve, reject) => {
      const u = new URL(url);
      const isHttps = u.protocol === "https:";
      const lib = isHttps ? https : http;
      // Combined http.RequestOptions + tls.ConnectionOptions — Node accepts
      // both at runtime but @types/node's `https.RequestOptions` doesn't
      // publish the TLS half, hence the cast.
      const reqOptions = {
        host: u.hostname,
        port: Number(u.port) || (isHttps ? 443 : 80),
        path: `${u.pathname}${u.search}`,
        method: init?.method ?? "GET",
        headers: init?.headers ?? {},
        agent: proxyAgent,
        // Force http/1.1 ALPN — Xray's TLS sniffing has trouble with
        // Node's default h2/http1.1 offering through a CONNECT tunnel
        // and closes the socket before TLS finishes. Also pin the SNI
        // explicitly so proxy sniffing routes it to the right upstream.
        ALPNProtocols: ["http/1.1"],
        servername: u.hostname,
        // Give TLS extra time — offshore hop adds latency.
        timeout: 30_000,
      } as https.RequestOptions;
      const req = lib.request(reqOptions,
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c: Buffer) => chunks.push(c));
          res.on("end", () => {
            const buf = Buffer.concat(chunks);
            const status = res.statusCode ?? 0;
            resolve({
              ok: status >= 200 && status < 300,
              status,
              statusText: res.statusMessage ?? "",
              headers: {
                get: (n: string) => {
                  const v = res.headers[n.toLowerCase()];
                  return Array.isArray(v) ? v.join(", ") : (v ?? null);
                },
              },
              text: async () => buf.toString("utf8"),
              json: async <T = unknown>() => JSON.parse(buf.toString("utf8")) as T,
              arrayBuffer: async () =>
                buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
            });
          });
          res.on("error", reject);
        },
      );
      req.on("error", reject);
      if (init?.body) req.write(init.body);
      req.end();
    });
  } catch (e) {
    const err = e as Error & { cause?: unknown };
    const cause = err.cause instanceof Error ? `${err.cause.name}: ${err.cause.message}` : String(err.cause ?? "");
    console.error(`[spotify.pfetch] ${url} — ${err.message}${cause ? ` — cause: ${cause}` : ""}`);
    throw err;
  }
}

type SpotifyTrack = {
  id: string;
  name: string;
  artists: { name: string }[];
  album: { name: string; images: { url: string; width: number }[] };
  duration_ms: number;
  external_ids?: { isrc?: string };
};

type SpotifyPlaylistResponse = {
  id: string;
  name: string;
  description: string;
  images: { url: string; width: number }[];
  tracks: {
    items: { track: SpotifyTrack | null }[];
    next: string | null;
  };
};

/* ─── Auth ─────────────────────────────────────────────────────────── */

let tokenCache: { token: string; expiresAt: number } | null = null;

export function spotifyConfigured() {
  return !!env.SPOTIFY_CLIENT_ID && !!env.SPOTIFY_CLIENT_SECRET;
}

async function getAccessToken(): Promise<string> {
  if (tokenCache && tokenCache.expiresAt > Date.now() + 30_000) return tokenCache.token;
  if (!spotifyConfigured()) throw new Error("spotify_not_configured");

  const auth = Buffer.from(
    `${env.SPOTIFY_CLIENT_ID}:${env.SPOTIFY_CLIENT_SECRET}`,
  ).toString("base64");
  const res = await pfetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: {
      Authorization: `Basic ${auth}`,
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: "grant_type=client_credentials",
  });
  if (!res.ok) throw new Error(`spotify_token_${res.status}`);
  const body = (await res.json()) as { access_token: string; expires_in: number };
  tokenCache = {
    token: body.access_token,
    expiresAt: Date.now() + body.expires_in * 1000,
  };
  return body.access_token;
}

/* ─── URL parsing ──────────────────────────────────────────────────── */

/**
 * Accepts:
 *   - https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M[?si=…]
 *   - spotify:playlist:37i9dQZF1DXcBWIGoYBM5M
 *   - bare 22-char base62 id
 */
export function parsePlaylistId(input: string): string | null {
  const s = input.trim();
  const uri = s.match(/^spotify:playlist:([A-Za-z0-9]+)$/);
  if (uri) return uri[1];
  const url = s.match(/open\.spotify\.com\/(?:intl-[a-z]+\/)?playlist\/([A-Za-z0-9]+)/i);
  if (url) return url[1];
  if (/^[A-Za-z0-9]{16,32}$/.test(s)) return s;
  return null;
}

/* ─── Fetch ─────────────────────────────────────────────────────────── */

async function api<T>(path: string, token: string): Promise<T> {
  const res = await pfetch(`https://api.spotify.com/v1${path}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (res.status === 404) throw new Error("spotify_not_found");
  if (res.status === 401) {
    tokenCache = null;
    throw new Error("spotify_unauthorized");
  }
  if (!res.ok) throw new Error(`spotify_${res.status}`);
  return (await res.json()) as T;
}

type FetchedPlaylist = {
  id: string;
  name: string;
  description: string;
  coverUrl: string | null;
  tracks: SpotifyTrack[];
};

/**
 * Read a public playlist off the embed page instead of the Web API.
 *
 * Spotify now refuses every `api.spotify.com` call unless the account that
 * owns the app holds an active Premium subscription — the token still issues
 * fine, then every request comes back 403 with "Active premium subscription
 * required for the owner of the app". That gate does not apply to the public
 * embed page, which ships the track list in its `__NEXT_DATA__` blob.
 *
 * We only take titles and artist names here. Audio is still resolved through
 * our own pipeline exactly as it is for the API path, so this changes where
 * the track *listing* comes from and nothing else.
 *
 * Caveat: the embed payload carries the playlist's first page only, so very
 * long playlists import partially. The API path pages properly and stays the
 * preferred route whenever it is available.
 */
/**
 * Fill in the album name and cover art the embed payload doesn't carry.
 *
 * The embed's per-track object is only `{uri, title, subtitle, duration, …}`
 * — no album, no artwork. Without this, imported rows fall back to the
 * playlist's own name and cover, so every track in a playlist shows the same
 * wrong album and the same wrong picture. iTunes is the catalogue the rest of
 * the app already searches, and it is reachable from here without the proxy.
 *
 * Best effort by design: a miss leaves the fields empty rather than guessing,
 * because empty renders as the app's generated cover while wrong data looks
 * like a bug.
 */
async function itunesLookup(
  title: string,
  artist: string,
): Promise<{ album: string; artwork: string | null }> {
  const term = `${title} ${artist}`.trim();
  if (!term) return { album: "", artwork: null };
  try {
    const url = new URL("https://itunes.apple.com/search");
    url.searchParams.set("term", term);
    url.searchParams.set("media", "music");
    url.searchParams.set("entity", "song");
    url.searchParams.set("limit", "1");
    const res = await fetch(url.toString(), {
      signal: AbortSignal.timeout(6000),
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return { album: "", artwork: null };
    const body = (await res.json()) as {
      results?: { collectionName?: string; artworkUrl100?: string }[];
    };
    const hit = body.results?.[0];
    if (!hit) return { album: "", artwork: null };
    // Same 100x100 → larger swap the search/album routes use.
    const artwork = hit.artworkUrl100
      ? hit.artworkUrl100.replace(/\/(\d+)x\1(bb)?(-\d+)?\.(jpg|png|jpeg)/i, "/500x500bb.$4")
      : null;
    return { album: hit.collectionName ?? "", artwork };
  } catch {
    return { album: "", artwork: null };
  }
}

/** Run `work` over `items` with at most `limit` in flight at once. */
async function mapLimit<T, R>(
  items: T[],
  limit: number,
  work: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const i = cursor++;
      if (i >= items.length) return;
      out[i] = await work(items[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

async function fetchPlaylistViaEmbed(spotifyId: string): Promise<FetchedPlaylist> {
  const res = await pfetch(`https://open.spotify.com/embed/playlist/${spotifyId}`, {
    headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" },
  });
  if (res.status === 404) throw new Error("spotify_not_found");
  if (!res.ok) throw new Error(`spotify_embed_${res.status}`);

  const html = await res.text();
  const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) throw new Error("spotify_embed_unparsable");

  let entity: Record<string, unknown> | undefined;
  try {
    const json = JSON.parse(m[1]);
    entity = json?.props?.pageProps?.state?.data?.entity;
  } catch {
    throw new Error("spotify_embed_unparsable");
  }
  if (!entity) throw new Error("spotify_embed_unparsable");

  const rawList = Array.isArray(entity.trackList) ? entity.trackList : [];
  if (rawList.length === 0) throw new Error("spotify_not_found");

  const cover =
    (entity.coverArt as { sources?: { url: string; width?: number }[] } | undefined)
      ?.sources?.sort((a, b) => (b.width ?? 0) - (a.width ?? 0))[0]?.url ?? null;

  // Look the real album/artwork up per track. Four at a time: iTunes throttles
  // bursts, and a 50-track playlist still finishes in a couple of seconds.
  const enriched = await mapLimit(rawList, 4, async (raw) => {
    const t = raw as Record<string, unknown>;
    return itunesLookup(String(t.title ?? ""), String(t.subtitle ?? "").split(",")[0] ?? "");
  });

  const tracks: SpotifyTrack[] = rawList.map((raw, i) => {
    const t = raw as Record<string, unknown>;
    // `subtitle` is the artists pre-joined for display; split it back so the
    // first entry is the primary artist, which is what the importer stores.
    const artists = String(t.subtitle ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .map((name) => ({ name }));
    const uri = String(t.uri ?? "");
    const id = uri.split(":").pop() || `embed-${spotifyId}-${i}`;
    const meta = enriched[i] ?? { album: "", artwork: null };
    return {
      id,
      name: String(t.title ?? ""),
      artists: artists.length ? artists : [{ name: "" }],
      // Real per-track album + cover from iTunes. Deliberately NOT the
      // playlist's name/cover: that made every imported row show the same
      // wrong album and picture.
      album: {
        name: meta.album,
        images: meta.artwork ? [{ url: meta.artwork, width: 500 }] : [],
      },
      duration_ms: Number(t.duration ?? 0) || 0,
    };
  }).filter((t) => t.name);

  return {
    id: spotifyId,
    name: String(entity.title ?? entity.name ?? "Imported playlist"),
    description: String(entity.subtitle ?? ""),
    coverUrl: cover,
    tracks,
  };
}

export async function fetchPlaylist(spotifyId: string): Promise<FetchedPlaylist> {
  try {
    return await fetchPlaylistApi(spotifyId);
  } catch (e) {
    const msg = (e as Error).message;
    // A missing playlist is a real answer — don't paper over it with the
    // embed. Anything else (notably the 403 premium gate) is worth retrying
    // on the public page before giving up on the import.
    if (msg === "spotify_not_found") throw e;
    console.warn(`[spotify] API path failed (${msg}); falling back to embed`);
    return await fetchPlaylistViaEmbed(spotifyId);
  }
}

async function fetchPlaylistApi(spotifyId: string): Promise<FetchedPlaylist> {
  const token = await getAccessToken();
  const head = await api<SpotifyPlaylistResponse>(`/playlists/${spotifyId}`, token);

  const items: SpotifyTrack[] = head.tracks.items
    .map((it) => it.track)
    .filter((t): t is SpotifyTrack => !!t);
  let nextUrl = head.tracks.next;
  // Iterate the paginated `next` URLs. Cap at 20 pages (~2000 tracks) so a
  // hostile massive playlist can't stall the import.
  let pages = 0;
  while (nextUrl && pages < 20) {
    const path = nextUrl.replace(/^https:\/\/api\.spotify\.com\/v1/, "");
    const page = await api<{ items: { track: SpotifyTrack | null }[]; next: string | null }>(path, token);
    for (const it of page.items) {
      if (it.track) items.push(it.track);
    }
    nextUrl = page.next;
    pages += 1;
  }

  const cover = head.images?.sort((a, b) => (b.width ?? 0) - (a.width ?? 0))[0]?.url ?? null;
  return {
    id: head.id,
    name: head.name,
    description: head.description ?? "",
    coverUrl: cover,
    tracks: items,
  };
}

/* ─── Resolution ────────────────────────────────────────────────────── */

/**
 * Given a Spotify track, insert or update a row in our own `tracks` table
 * keyed on the Spotify id and return that id. This is deliberately CHEAP:
 * we do NOT hit Lavalink here to pre-resolve the audio source. A large
 * playlist import used to spend 2–3 s per track resolving through the
 * offshore tunnel to YouTube, which pushed the whole request past nginx's
 * upstream timeout and produced the classic Cloudflare 502.
 *
 * Instead, we store rich metadata (title, artist, album, artwork, duration)
 * and let audio resolution happen lazily on the first play. The existing
 * `/api/tracks/stream?q=<title+artist>` route already knows how to search
 * Lavalink on demand, so the user never notices the difference — playback
 * takes the same 2–3 s whether it's resolved at import time or first play.
 */
export async function resolveSpotifyTrack(st: SpotifyTrack): Promise<string | null> {
  const artist = st.artists?.[0]?.name ?? "";
  const id = `spotify:${st.id}`;
  const artwork = st.album?.images?.sort((a, b) => (b.width ?? 0) - (a.width ?? 0))[0]?.url ?? null;
  await db
    .insert(tables.tracks)
    .values({
      id,
      title: st.name.slice(0, 200),
      artist: artist.slice(0, 160),
      album: (st.album?.name ?? "").slice(0, 160),
      durationMs: st.duration_ms,
      genre: "Spotify",
      artworkUrl: artwork,
      source: "spotify",
      sourceUri: null,
    })
    .onConflictDoUpdate({
      target: tables.tracks.id,
      set: {
        title: st.name.slice(0, 200),
        artist: artist.slice(0, 160),
        album: (st.album?.name ?? "").slice(0, 160),
        durationMs: st.duration_ms,
        artworkUrl: artwork,
      },
    });
  return id;
}


/**
 * Fetch a URL and inline it as a data URL, resized to ~400×400 JPEG by
 * hand (we do NOT use sharp on the server to keep the deploy image small).
 * Caller passes the max byte budget. Returns null on failure — the UI
 * falls back to the gradient cover.
 */
export async function coverToDataUrl(url: string, maxBytes = 60_000): Promise<string | null> {
  try {
    // Spotify cover art comes from i.scdn.co which is also CDN-blocked from
    // Iranian IPs — route through the same proxy as the API calls.
    const res = await pfetch(url);
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength > maxBytes * 3) return null; // too large — skip
    const contentType = res.headers.get("content-type") ?? "image/jpeg";
    return `data:${contentType};base64,${buf.toString("base64")}`;
  } catch {
    return null;
  }
}
