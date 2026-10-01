import { ProxyAgent } from "undici";

/**
 * Shared cache + resolver for Telegram-hosted audio, used by both the
 * streaming endpoint and by list endpoints that want to pre-warm the
 * `file_id → file_path` mapping in the background.
 *
 * `getFile` costs ~270 ms round-trip from the Iranian VPS direct to
 * `api.telegram.org` (no proxy needed — Telegram is NOT blocked at the
 * network layer here, contra earlier assumptions). Warming this cache
 * ahead of playback removes that latency from the click-to-first-byte
 * path.
 */

const TG_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
// Iranian VPS reaches api.telegram.org directly. The proxy is left as an
// opt-out override for environments where that stops being true.
const TG_FORCE_DIRECT = process.env.TG_FORCE_DIRECT !== "0";
const TG_PROXY = TG_FORCE_DIRECT ? null : (process.env.HTTPS_PROXY ?? process.env.AUDIO_PROXY_URL ?? null);
const proxyDispatcher = TG_PROXY ? new ProxyAgent(TG_PROXY) : undefined;

export function tgTokenReady(): boolean {
  return !!TG_TOKEN;
}

export function tgFetch(url: string, init: RequestInit = {}): Promise<Response> {
  if (proxyDispatcher) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return fetch(url, { ...init, dispatcher: proxyDispatcher } as any);
  }
  return fetch(url, init);
}

type PathEntry = { path: string; expiresAt: number };
const PATH_TTL_MS = 55 * 60 * 1000; // Telegram file paths are stable ~1 hour.
const pathCache = new Map<string, PathEntry>();

/** Best-effort in-flight dedupe so 5 tabs opening at once make ONE getFile. */
const inflight = new Map<string, Promise<string | null>>();

export async function resolveFilePath(fileId: string): Promise<string | null> {
  const cached = pathCache.get(fileId);
  if (cached && cached.expiresAt > Date.now()) return cached.path;
  if (!TG_TOKEN) return null;

  const existing = inflight.get(fileId);
  if (existing) return existing;

  const p = (async () => {
    try {
      const res = await tgFetch(
        `https://api.telegram.org/bot${TG_TOKEN}/getFile?file_id=${encodeURIComponent(fileId)}`,
      );
      if (!res.ok) return null;
      const body = (await res.json()) as { ok: boolean; result?: { file_path?: string } };
      const path = body?.result?.file_path;
      if (!body.ok || !path) return null;
      pathCache.set(fileId, { path, expiresAt: Date.now() + PATH_TTL_MS });
      return path;
    } catch {
      return null;
    } finally {
      inflight.delete(fileId);
    }
  })();
  inflight.set(fileId, p);
  return p;
}

export function dropFilePath(fileId: string): void {
  pathCache.delete(fileId);
}

/** File URL from a resolved path — the caller passes this to `tgFetch`. */
export function fileUrlFor(filePath: string): string | null {
  if (!TG_TOKEN) return null;
  return `https://api.telegram.org/file/bot${TG_TOKEN}/${filePath}`;
}

/**
 * Fire-and-forget warm: for a list of file_ids, kick off `getFile` calls
 * so the next `resolveFilePath` hit lands on a fresh cache entry. Returns
 * immediately without awaiting. Used by /api/likes and /api/playlists to
 * hide the ~270 ms getFile latency behind the user's next action.
 */
export function warmFilePaths(fileIds: (string | null | undefined)[]): void {
  const seen = new Set<string>();
  for (const raw of fileIds) {
    if (!raw) continue;
    if (seen.has(raw)) continue;
    seen.add(raw);
    const cached = pathCache.get(raw);
    if (cached && cached.expiresAt > Date.now()) continue;
    // fire-and-forget; resolveFilePath handles its own errors
    void resolveFilePath(raw);
  }
}

export function guessContentType(filePathOrExt: string): string {
  const ext = (filePathOrExt.split(".").pop() ?? "").toLowerCase();
  switch (ext) {
    case "mp3": return "audio/mpeg";
    case "m4a":
    case "aac":
    case "mp4": return "audio/mp4";
    case "ogg":
    case "opus": return "audio/ogg";
    case "flac": return "audio/flac";
    case "wav": return "audio/wav";
    case "webm": return "audio/webm";
    default: return "audio/mpeg";
  }
}
