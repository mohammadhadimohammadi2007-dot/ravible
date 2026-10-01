/**
 * YouTube Music search — direct HTTP to `music.youtube.com/youtubei/v1/search`.
 *
 * Replaces the `ytsearch10:` yt-dlp spawn that used to feed the candidate
 * matcher. Two wins:
 *
 *   1. Speed. yt-dlp had to boot a Python interpreter, load extractor code,
 *      hit `www.youtube.com/results` and scrape a rendered HTML page, then
 *      emit ten `--flat-playlist` JSON lines — 1500-3000 ms end-to-end on a
 *      healthy day. This module fires ONE HTTP POST at YouTube Music's own
 *      Innertube backend and parses the response inline. 150-500 ms typical.
 *
 *   2. Precision. YouTube's site-wide search returns music videos AND live
 *      performances AND fan uploads mixed together; yt-dlp's `ytsearch10:`
 *      inherits that mess and the candidate matcher's title-keyword filter
 *      has to drop most of them. YouTube Music's "Songs" shelf (which is
 *      what the `params` blob below selects) is curated: only tracks with
 *      real metadata — official uploads plus `Artist - Topic` auto-generated
 *      audio — the same rows that show up under "Songs" on the site.
 *
 * The `Candidate` return shape is identical to `candidate-matching`'s so the
 * scoring layer accepts either path without changes.
 */

import type { Candidate } from "./candidate-matching";
import { getXrayDispatcher } from "./xray-dispatcher";

/**
 * `WEB_REMIX` is YouTube Music's own client string. The API key below is
 * the one shipped in the music.youtube.com HTML — same value every user of
 * the site loads on page open, and specifically not a per-project secret.
 * If Google rotates it we notice via 400s and refresh.
 */
const YTM_INNERTUBE_URL = "https://music.youtube.com/youtubei/v1/search";
const YTM_INNERTUBE_KEY = "AIzaSyC9XL3ZjWddXya6X74dJoCTL-WEYFDNX30";
const YTM_CLIENT_NAME = "WEB_REMIX";
/**
 * Pin to a plausibly-recent WEB_REMIX version. If we lie too far in either
 * direction the backend returns 400 with `INVALID_ARGUMENT`. Anything within
 * a couple of years of "now" works; the exact date embedded is the date the
 * client shipped, not a rolling identifier.
 */
const YTM_CLIENT_VERSION = "1.20250101.01.00";

/**
 * Filter blob that pins the response to the "Songs" shelf only. Decoded, it
 * is a protobuf that says "search type = songs, ignore playlists / videos /
 * albums / artists". Without it we get five shelves back and have to walk
 * every one; with it we get one shelf of clean rows.
 *
 * If YouTube changes this scheme (they do, rarely), the response falls back
 * to the top-of-search shape and the parser below still finds items — we
 * just lose the "Songs only" guarantee until we ship a new blob.
 */
const YTM_PARAMS_SONGS = "EgWKAQIIAWoOEA4QChADEAQQCRAFEBU%3D";

/**
 * Hard cap on ONE HTTP call. Healthy: 150-500 ms. Above 3 s means either the
 * proxy is wedged or YouTube is rate-limiting us; the caller falls back to
 * the yt-dlp path rather than wait longer.
 */
const YTM_TIMEOUT_MS = 3_500;

type YTMRun = { text?: string };
type YTMFlexColumn = {
  musicResponsiveListItemFlexColumnRenderer?: {
    text?: { runs?: YTMRun[] };
  };
};
type YTMItem = {
  musicResponsiveListItemRenderer?: {
    flexColumns?: YTMFlexColumn[];
    playlistItemData?: { videoId?: string };
    overlay?: {
      musicItemThumbnailOverlayRenderer?: {
        content?: {
          musicPlayButtonRenderer?: {
            playNavigationEndpoint?: { watchEndpoint?: { videoId?: string } };
          };
        };
      };
    };
  };
};

/**
 * Turn "3:24" or "1:02:15" into seconds. YouTube Music formats durations as
 * text in the last flex column; a rendered string is what we get, not a
 * numeric field. Returns null on malformed input rather than 0 so the
 * scorer's "unknown duration → neutral 0.5" branch fires.
 */
function parseDuration(s: string | undefined): number | null {
  if (!s) return null;
  const parts = s.split(":").map((p) => parseInt(p, 10));
  if (parts.some((n) => Number.isNaN(n))) return null;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return null;
}

/**
 * Walk a "Songs" shelf item and extract (videoId, title, channel, duration).
 * Every field is optional in the wire format — the parser tolerates missing
 * columns and simply produces a row with nulls where the source was silent;
 * the scorer downstream handles empty channel / null duration correctly.
 */
function parseItem(item: YTMItem): Candidate | null {
  const r = item.musicResponsiveListItemRenderer;
  if (!r) return null;
  const cols = r.flexColumns ?? [];
  const textAt = (col: number, run = 0): string =>
    cols[col]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs?.[run]?.text ?? "";
  const videoId =
    r.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer
      ?.playNavigationEndpoint?.watchEndpoint?.videoId ?? r.playlistItemData?.videoId;
  if (!videoId) return null;
  const title = textAt(0, 0);
  // The Songs shelf lays a row out as: title | artist · album · duration.
  // Runs in column 1 are separated by " · " runs; artist is the FIRST text
  // run, duration the LAST. Album lives between them and is discarded.
  const col1Runs = cols[1]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs ?? [];
  const meaningful = col1Runs.filter((r) => (r.text ?? "").trim() !== "" && r.text !== " · ");
  const channel = meaningful[0]?.text ?? "";
  const durationText = meaningful[meaningful.length - 1]?.text ?? "";
  const durationSec = parseDuration(durationText);
  return {
    videoId,
    title,
    channel,
    durationSec,
    url: `https://www.youtube.com/watch?v=${videoId}`,
  };
}

/**
 * Query YouTube Music for `query` and return the "Songs" shelf as Candidates.
 * Throws on network / parse failure so the caller can fall back to yt-dlp;
 * an empty return means "call succeeded, but Songs shelf was empty for this
 * query" and the caller should NOT retry via yt-dlp (yt-dlp's ytsearch would
 * hit the same near-empty universe).
 */
export async function searchYouTubeMusic(query: string): Promise<Candidate[]> {
  const body = {
    context: {
      client: {
        clientName: YTM_CLIENT_NAME,
        clientVersion: YTM_CLIENT_VERSION,
        hl: "en",
        gl: "US",
      },
    },
    query,
    params: YTM_PARAMS_SONGS,
  };

  const url = `${YTM_INNERTUBE_URL}?key=${YTM_INNERTUBE_KEY}&prettyPrint=false`;
  const ac = AbortSignal.timeout(YTM_TIMEOUT_MS);
  const dispatcher = await getXrayDispatcher();
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      // The Origin / Referer pair is what YouTube's front-door uses to
      // distinguish a real music.youtube.com page from a naked API caller.
      // Without them we get sporadic 403s.
      "Origin": "https://music.youtube.com",
      "Referer": "https://music.youtube.com/",
      // Match a real desktop UA — the backend is looser than the browser but
      // will occasionally reject empty / unusual ones.
      "User-Agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
      "X-Goog-Api-Format-Version": "1",
      "X-YouTube-Client-Name": "67", // WEB_REMIX numeric id
      "X-YouTube-Client-Version": YTM_CLIENT_VERSION,
    },
    body: JSON.stringify(body),
    signal: ac,
    ...(dispatcher ?? {}),
  });
  if (!res.ok) throw new Error(`ytmusic search http ${res.status}`);
  const json = (await res.json()) as {
    contents?: {
      tabbedSearchResultsRenderer?: {
        tabs?: Array<{
          tabRenderer?: {
            content?: {
              sectionListRenderer?: {
                contents?: Array<{ musicShelfRenderer?: { contents?: YTMItem[] } }>;
              };
            };
          };
        }>;
      };
    };
  };
  const shelves =
    json.contents?.tabbedSearchResultsRenderer?.tabs?.[0]?.tabRenderer?.content
      ?.sectionListRenderer?.contents ?? [];
  const out: Candidate[] = [];
  for (const s of shelves) {
    const items = s.musicShelfRenderer?.contents ?? [];
    for (const item of items) {
      const c = parseItem(item as YTMItem);
      if (c) out.push(c);
    }
  }
  return out;
}
