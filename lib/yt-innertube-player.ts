/**
 * Direct Innertube player resolver.
 *
 * Given a videoId (from the candidate-matching layer) fetch the pre-signed
 * audio URL from YouTube's `/youtubei/v1/player` endpoint in one HTTP POST —
 * no yt-dlp, no Python. The IOS client is chosen deliberately: it returns
 * already-deciphered URLs, so we skip the whole signature/n-sig ladder that
 * yt-dlp exists to run. Cost: 200-500 ms per call vs the 5-6 s a yt-dlp
 * extract takes on cold Python spawn + extractor bootstrap.
 *
 * Reliability contract with the caller: this function is a FAST PATH, not a
 * replacement. If ANY of its assumptions break (proxy hiccup, 403, no audio
 * format in the response, response shape drift) it throws. The caller must
 * catch the throw and fall through to the existing yt-dlp ladder — that path
 * has years of hardening behind it and remains the guarantee that "no track
 * should fail". We ADD speed on the happy path, we NEVER take away safety.
 *
 * The returned shape mirrors the route's `Resolved` type by design:
 * `sourceName: "innertube"` + `requiresRange: true` are what the route's
 * hybrid streamer keys off to handle IOS's 1 MB byte-window limit and hand
 * off to a background yt-dlp resolve for the tail. All of that plumbing
 * already exists — we just supply the first-chunk URL faster.
 */

import { getXrayDispatcher } from "./xray-dispatcher";

/**
 * Loose subset of the route's `Resolved` type. Kept as a local so this file
 * has no import cycle with route.ts. The route re-types the payload when it
 * receives it — the fields listed here are the ones the downstream pipeline
 * actually reads.
 */
export type InnertubeResolved = {
  url: string;
  mime: string;
  filesize: number;
  /**
   * "innertube-player" for TVHTML5 URLs — no byte cap, full Range, cacheable,
   *   routed through the classic proxy() path with real seek support.
   * "innertube" for IOS URLs — ~512 KB per-URL cap, no seek, routed through
   *   the hybrid streamer + re-resolve tail (fallback only).
   */
  sourceName: "innertube-player" | "innertube";
  resolvedAt: number;
  /**
   * True only for the IOS fallback — TVHTML5 URLs answer plain GET fine.
   */
  requiresRange: boolean;
  resolvedDurationSec?: number;
  resolvedTitle?: string;
  videoId: string;
};

type Quality = "low" | "high" | "auto";
const QUALITY_CEILING_KBPS: Record<Quality, number | null> = {
  low: 96,
  high: 200,
  auto: 200,
};

const YTI_URL = "https://www.youtube.com/youtubei/v1/player";
/**
 * Well-known WEB Innertube API key — shipped in every www.youtube.com page.
 * Works for TVHTML5 and IOS clients alike; the per-key throttle is inert,
 * per-IP limits (mitigated via the xray proxy) are what actually matter.
 */
const YTI_WEB_KEY = "AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8";
/**
 * IOS key kept as a distinct constant so we don't touch its behaviour when
 * we send the TVHTML5 request. IOS is the fallback path only.
 */
const YTI_IOS_KEY = "AIzaSyB-63vPrdThhKuerbB2N_l7Kwwcxj6yUAc";
const YTI_IOS_VERSION = "20.10.4";
const YTI_IOS_USER_AGENT = `com.google.ios.youtube/${YTI_IOS_VERSION} (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X)`;

/**
 * MEDIA_CONNECT_FRONTEND — Google's own Chromecast/media-cast client. Its
 * URLs:
 *   - carry no signature to decipher (fast, no jsinterp),
 *   - have NO per-URL byte cap (unlike IOS's 512 KB / 1 MB window), and
 *   - accept arbitrary Range requests so the browser can seek.
 * yt-dlp uses this same client under the extractor id `mediaconnect`.
 * The numeric client id (X-YouTube-Client-Name header) is 95.
 *
 * We chose this after TVHTML5 (clientVersion "2.0") started returning
 * "YouTube is no longer supported in this application or device." — that
 * client build is now flagged deprecated by Google.
 */
const YTI_MC_VERSION = "0.1";
const YTI_MC_USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.114 Safari/537.36 CrKey/1.56.500000";

/**
 * Hard ceiling on ONE player call. Healthy: 200-500 ms through the proxy.
 * Above 4 s means either the tunnel dropped mid-request or YouTube is
 * throttling this egress; the caller falls back to yt-dlp rather than wait.
 */
const YTI_TIMEOUT_MS = 4_000;

type AdaptiveFormat = {
  itag?: number;
  url?: string;
  mimeType?: string;
  bitrate?: number;
  averageBitrate?: number;
  contentLength?: string;
  approxDurationMs?: string;
};

type PlayerResponse = {
  playabilityStatus?: { status?: string; reason?: string };
  streamingData?: {
    adaptiveFormats?: AdaptiveFormat[];
    formats?: AdaptiveFormat[];
    // IOS responses sometimes place the URL under a `signatureCipher` string
    // that DOES need deciphering. We treat those as "not usable" so the
    // caller falls back to yt-dlp — that path knows how to run the ladder.
  };
  videoDetails?: {
    title?: string;
    lengthSeconds?: string;
  };
};

/**
 * Resolve a videoId to a pre-signed audio URL. Tries TVHTML5 first (URLs
 * with no byte cap, full Range, cacheable, seekable), falls back to IOS
 * (1 MB cap, needs hybrid streamer). Throws only if BOTH clients fail —
 * the caller must catch and fall to yt-dlp on that exception.
 */
export async function resolveInnertubePlayer(
  videoId: string,
  quality: Quality,
): Promise<InnertubeResolved> {
  if (!/^[a-zA-Z0-9_-]{6,20}$/.test(videoId)) {
    throw new Error(`innertube-player: invalid videoId "${videoId}"`);
  }

  // Primary path: TVHTML5. If this returns a plaintext audio URL we use
  // it and downstream gets the classic proxy() route with full seek.
  try {
    return await callPlayer(videoId, quality, "tv");
  } catch (e) {
    // Fall through to IOS. Log once so the operator can watch how often
    // the TV path is failing without the log being dominated by the tail.
    console.warn(
      `[innertube-player] TVHTML5 failed for ${videoId}: ${(e as Error).message}; trying IOS`,
    );
  }

  // Fallback path: IOS. Hybrid streamer will handle its 512 KB / 1 MB per-
  // URL cap by re-resolving Innertube (this same function) for the tail.
  return callPlayer(videoId, quality, "ios");
}

type ClientKind = "tv" | "ios";

async function callPlayer(
  videoId: string,
  quality: Quality,
  kind: ClientKind,
): Promise<InnertubeResolved> {
  const isTV = kind === "tv";
  const body = isTV
    ? {
        context: {
          client: {
            clientName: "MEDIA_CONNECT_FRONTEND",
            clientVersion: YTI_MC_VERSION,
            hl: "en",
            gl: "US",
            userAgent: YTI_MC_USER_AGENT,
          },
        },
        videoId,
        contentCheckOk: true,
        racyCheckOk: true,
      }
    : {
        context: {
          client: {
            clientName: "IOS",
            clientVersion: YTI_IOS_VERSION,
            deviceMake: "Apple",
            deviceModel: "iPhone16,2",
            hl: "en",
            gl: "US",
            osName: "iOS",
            osVersion: "18.3.2.22D82",
            userAgent: YTI_IOS_USER_AGENT,
          },
        },
        videoId,
        playbackContext: {
          contentPlaybackContext: { html5Preference: "HTML5_PREF_WANTS" },
        },
        contentCheckOk: true,
        racyCheckOk: true,
      };

  const key = isTV ? YTI_WEB_KEY : YTI_IOS_KEY;
  const url = `${YTI_URL}?key=${key}&prettyPrint=false`;
  const dispatcher = await getXrayDispatcher();
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "User-Agent": isTV ? YTI_MC_USER_AGENT : YTI_IOS_USER_AGENT,
      "X-YouTube-Client-Name": isTV ? "95" : "5",
      "X-YouTube-Client-Version": isTV ? YTI_MC_VERSION : YTI_IOS_VERSION,
      "X-Goog-Api-Format-Version": "1",
      "Origin": "https://www.youtube.com",
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(YTI_TIMEOUT_MS),
    ...(dispatcher ?? {}),
  });
  if (!res.ok) throw new Error(`innertube-player[${kind}]: http ${res.status}`);
  const json = (await res.json()) as PlayerResponse;

  const status = json.playabilityStatus?.status ?? "OK";
  if (status !== "OK") {
    throw new Error(
      `innertube-player[${kind}]: playability ${status}${
        json.playabilityStatus?.reason ? ` (${json.playabilityStatus.reason})` : ""
      }`,
    );
  }

  const adaptive = json.streamingData?.adaptiveFormats ?? [];
  const audio = adaptive.filter((f) => f.mimeType?.startsWith("audio/") && !!f.url);
  if (audio.length === 0) {
    // Empty adaptive list = we would have gotten a signature-cipher path,
    // which requires n-sig decoding we don't do here.
    throw new Error(`innertube-player[${kind}]: no plaintext audio URL`);
  }

  audio.sort((a, b) => (b.averageBitrate ?? b.bitrate ?? 0) - (a.averageBitrate ?? a.bitrate ?? 0));
  const ceilingKbps = QUALITY_CEILING_KBPS[quality];
  let chosen = audio[0];
  if (ceilingKbps) {
    const cap = ceilingKbps * 1000;
    const capped = audio.filter((f) => (f.averageBitrate ?? f.bitrate ?? 0) <= cap);
    if (capped.length > 0) chosen = capped[0];
  }

  if (!chosen.url) throw new Error(`innertube-player[${kind}]: chosen format has no url`);
  const mime = chosen.mimeType?.includes("webm") ? "audio/webm" : "audio/mp4";
  const filesize = Number(chosen.contentLength ?? 0) || 0;
  const durationSec = Number(json.videoDetails?.lengthSeconds ?? 0) || undefined;

  void preconnect(chosen.url);

  return {
    url: chosen.url,
    mime,
    filesize,
    // "innertube-player" (TV path) routes through the classic proxy() and
    // gets Accept-Ranges: bytes + disk caching. "innertube" (IOS fallback)
    // still triggers the hybrid streamer that handles the 1 MB cap.
    sourceName: isTV ? "innertube-player" : "innertube",
    resolvedAt: Date.now(),
    requiresRange: !isTV,
    resolvedDurationSec: durationSec,
    resolvedTitle: json.videoDetails?.title,
    videoId,
  };
}

async function preconnect(url: string): Promise<void> {
  try {
    const dispatcher = await getXrayDispatcher();
    const res = await fetch(url, {
      method: "GET",
      headers: { Range: "bytes=0-1" },
      signal: AbortSignal.timeout(3_000),
      ...(dispatcher ?? {}),
    });
    // Consume the tiny body so the connection returns cleanly to the pool
    // rather than getting torn down for being half-read.
    await res.body?.cancel();
  } catch {
    /* preconnect is best-effort; the real fetch handles its own errors */
  }
}
