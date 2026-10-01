/**
 * Server-side audio bridge.
 *
 * Two paths:
 *
 *   1. Cache hit  — we already have the audio bytes on disk from a previous
 *                    fetch. We open a read stream from the local cache and
 *                    serve it directly. No outbound network hit at all.
 *
 *   2. Cache miss — we resolve the track via ytdl-core (routed through the
 *                    HTTP proxy sidecar when AUDIO_PROXY_URL is set — this is
 *                    how the Iran deployment reaches YouTube via the offshore
 *                    gateway). The response is tee'd: one branch streams to
 *                    the client immediately, the other writes atomically to
 *                    the disk cache for future hits.
 *
 * The proxy layer is transparent to the caller — this file just passes an
 * agent to ytdl if configured. All tunnel/obfuscation concerns live in the
 * infra/xray configs.
 *
 * We only support YouTube and SoundCloud here — the two sources Lavalink
 * bundles or ships as first-party plugins.
 *
 * IMPORTANT — Legal:
 *   YouTube's ToS forbids downloading. Use of ytdl-based bridges is a
 *   personal/private feature; do NOT rely on it for a public commercial
 *   product without a licensed source. Toggle with `AUDIO_BRIDGE_ENABLED`.
 */

import { Readable } from "node:stream";
import type { CachedTrack } from "./lavalink";
import { env } from "./env";
import { readCached, teeToCache } from "./audio-cache";

export type BridgeStream = {
  stream: Readable;
  mime: string;
  length?: number;
  seekable: boolean;
  cacheHit: boolean;
};

// Lazily built + memoised so the first request pays the cost, not module load.
let ytdlAgent: unknown | undefined;
async function getYtdlAgent(): Promise<unknown | undefined> {
  if (!env.AUDIO_PROXY_URL) return undefined;
  if (ytdlAgent !== undefined) return ytdlAgent;
  const ytdl = (await import("@distube/ytdl-core")).default;
  // createProxyAgent expects an HTTP CONNECT proxy URI. Our Xray client
  // exposes both HTTP and SOCKS5 inbounds; we point AUDIO_PROXY_URL at the
  // HTTP one (`http://xray-client:10809`).
  ytdlAgent = ytdl.createProxyAgent({ uri: env.AUDIO_PROXY_URL });
  return ytdlAgent;
}

export async function openAudioStream(track: CachedTrack): Promise<BridgeStream | null> {
  if (!env.AUDIO_BRIDGE_ENABLED) return null;

  // Cache is source-agnostic — a hit skips even deciding the source.
  const hit = await readCached(track.id);
  if (hit) {
    return {
      stream: hit.stream,
      mime: hit.meta.mime,
      length: hit.meta.size,
      seekable: true,
      cacheHit: true,
    };
  }

  const source = (track.source || "").toLowerCase();
  if (source.startsWith("youtube")) return openYouTubeStream(track);
  if (source === "soundcloud") return openSoundCloudStream(track);
  return null;
}

async function openYouTubeStream(track: CachedTrack): Promise<BridgeStream | null> {
  try {
    const uri = track.sourceUri || `https://www.youtube.com/watch?v=${track.id.split(":").pop()}`;
    const ytdl = (await import("@distube/ytdl-core")).default;
    const agent = await getYtdlAgent();

    const info = await ytdl.getInfo(uri, agent ? { agent: agent as any } : undefined);
    const format = ytdl.chooseFormat(info.formats, {
      quality: "highestaudio",
      filter: "audioonly",
    });
    if (!format) return null;

    const rawStream = ytdl.downloadFromInfo(info, {
      format,
      ...(agent ? { agent: agent as any } : {}),
    }) as unknown as Readable;

    const mime = format.mimeType?.split(";")[0] ?? "audio/webm";
    const clientStream = await teeToCache(track.id, rawStream, { mime });

    return { stream: clientStream, mime, seekable: false, cacheHit: false };
  } catch (e) {
    console.warn(
      `[audio-bridge] YouTube fetch failed for ${track.id}:`,
      (e as Error).message,
    );
    // Signal "gateway unavailable" to the route so it can 502 → client falls
    // back to iTunes 30-sec preview.
    return null;
  }
}

async function openSoundCloudStream(track: CachedTrack): Promise<BridgeStream | null> {
  // SoundCloud is unblocked in Iran → no proxy needed here even on the Iran
  // deployment. Kept in the bridge so cache benefits both sources uniformly.
  if (!track.sourceUri) return null;
  try {
    const res = await fetch(track.sourceUri);
    if (!res.ok || !res.body) return null;
    const nodeStream = Readable.fromWeb(
      res.body as unknown as import("node:stream/web").ReadableStream,
    );
    const mime = res.headers.get("content-type") ?? "audio/mpeg";
    const length = Number(res.headers.get("content-length")) || undefined;
    const clientStream = await teeToCache(track.id, nodeStream, { mime });
    return { stream: clientStream, mime, length, seekable: false, cacheHit: false };
  } catch (e) {
    console.warn(
      `[audio-bridge] SoundCloud fetch failed for ${track.id}:`,
      (e as Error).message,
    );
    return null;
  }
}
