/**
 * Detect leading silence on a resolved YouTube audio URL.
 *
 * Some uploads (especially unofficial re-uploads and music videos) have a
 * black-frame / silent intro of 3-15 s before the song starts. The preview-
 * first playback strategy plays the iTunes 30-s preview first — which is
 * the real song from second 0 — and swaps to the resolved stream at second
 * 30. If the stream has an N-second intro, the swap needs to land at
 * (30 + N) so the listener doesn't drop into another N seconds of silence.
 *
 * Implementation: fetch the first ~500 KB of the URL through the xray
 * dispatcher (which is how every other outbound audio fetch here goes),
 * pipe it into ffmpeg with `silencedetect=noise=-40dB:d=0.3` and parse the
 * stderr for `silence_start: 0[.\d]*` followed by `silence_end: N`.
 *
 * Deliberately conservative:
 *   - Only returns > 0 if the silence starts AT or very near time 0
 *     (an interior silence between verses is not an intro pad).
 *   - Ignores gaps shorter than 500 ms — those are natural attack envelopes
 *     that would seek us past the first drum hit.
 *   - Caps the returned value at 20 s — an "intro" longer than that is
 *     almost certainly a wrong-video match, not a pad; better to swap into
 *     silence and let the listener notice than to skip into the wrong song.
 */

import { spawn } from "node:child_process";
import { getXrayDispatcher } from "./xray-dispatcher";

const FFMPEG_BIN = process.env.FFMPEG_BIN || "ffmpeg";
/**
 * How many bytes of the URL to hand to ffmpeg. 500 KB is ~30 s at 128 kbps —
 * enough to catch any intro that would matter for the swap.
 */
const PROBE_BYTES = 500_000;
const NOISE_FLOOR_DB = "-40dB";
const MIN_SILENCE_D = "0.3"; // seconds
const MIN_MEANINGFUL_MS = 500;
const MAX_TRUSTED_MS = 20_000;
const FFMPEG_TIMEOUT_MS = 15_000;

export type SilenceProbe = {
  introOffsetMs: number;
  probedBytes: number;
  durationMs: number;
};

export async function detectIntroSilence(url: string): Promise<SilenceProbe> {
  const t0 = performance.now();
  const dispatcher = await getXrayDispatcher();
  const res = await fetch(url, {
    headers: { Range: `bytes=0-${PROBE_BYTES - 1}` },
    signal: AbortSignal.timeout(FFMPEG_TIMEOUT_MS),
    ...(dispatcher ?? {}),
  });
  if (!res.ok && res.status !== 206) {
    throw new Error(`silence-detect: fetch http ${res.status}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length === 0) throw new Error("silence-detect: empty body");

  const stderr = await runFfmpeg(buf);
  const offsetMs = parseSilenceStart(stderr);
  return {
    introOffsetMs: offsetMs,
    probedBytes: buf.length,
    durationMs: performance.now() - t0,
  };
}

function runFfmpeg(input: Buffer): Promise<string> {
  return new Promise((resolve, reject) => {
    const proc = spawn(
      FFMPEG_BIN,
      [
        "-hide_banner",
        "-nostats",
        "-i",
        "pipe:0",
        "-af",
        `silencedetect=noise=${NOISE_FLOOR_DB}:d=${MIN_SILENCE_D}`,
        "-f",
        "null",
        "-",
      ],
      { stdio: ["pipe", "ignore", "pipe"], windowsHide: true },
    );
    let stderr = "";
    let settled = false;
    const deadline = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { proc.kill("SIGKILL"); } catch { /* already gone */ }
      reject(new Error(`silence-detect: ffmpeg timeout after ${FFMPEG_TIMEOUT_MS}ms`));
    }, FFMPEG_TIMEOUT_MS);
    proc.stderr.on("data", (b: Buffer) => (stderr += b.toString()));
    proc.on("error", (e) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      reject(new Error(`silence-detect: ffmpeg spawn ${e.message}`));
    });
    proc.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      // ffmpeg exits non-zero when input runs out mid-decode (expected with
      // our truncated 500 KB buffer). We only care about what silencedetect
      // wrote to stderr while it was consuming the bytes we did feed it.
      if (code !== 0 && !stderr.includes("silence_start") && !stderr.includes("Duration")) {
        return reject(new Error(`silence-detect: ffmpeg exit ${code}: ${stderr.slice(-160)}`));
      }
      resolve(stderr);
    });
    proc.stdin.on("error", () => {
      // ffmpeg closes stdin once it has enough to decode — that's fine.
    });
    proc.stdin.end(input);
  });
}

/**
 * Extract the intro-silence offset in ms from ffmpeg's silencedetect output.
 * Returns 0 for "no intro pad detected" (the common case).
 */
function parseSilenceStart(stderr: string): number {
  // Every silencedetect emission looks like:
  //   [silencedetect @ 0x…] silence_start: 0
  //   [silencedetect @ 0x…] silence_end: 8.312 | silence_duration: 8.312
  // We want the FIRST silence_start: 0[.\d]* and its matching silence_end.
  const startRe = /silence_start:\s*(\d+(?:\.\d+)?)/g;
  const endRe = /silence_end:\s*(\d+(?:\.\d+)?)/g;
  const starts: number[] = [];
  const ends: number[] = [];
  let m: RegExpExecArray | null;
  while ((m = startRe.exec(stderr)) !== null) starts.push(parseFloat(m[1]));
  while ((m = endRe.exec(stderr)) !== null) ends.push(parseFloat(m[1]));

  if (starts.length === 0 || ends.length === 0) return 0;
  // Only consider a silence-at-time-0 an intro pad. A tiny lead-in (< 0.05 s)
  // still counts as starting at 0 — some encoders emit 0.023 for what is,
  // physically, dead silence from the top.
  if (starts[0] > 0.05) return 0;
  // Pair it with the corresponding end.
  const endSec = ends[0];
  if (!Number.isFinite(endSec) || endSec <= 0) return 0;
  const ms = Math.round(endSec * 1000);
  if (ms < MIN_MEANINGFUL_MS) return 0;
  if (ms > MAX_TRUSTED_MS) return 0;
  return ms;
}
