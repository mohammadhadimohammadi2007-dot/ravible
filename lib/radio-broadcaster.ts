/**
 * Per-station live-radio broadcaster.
 *
 * For each station we:
 *   1. Resolve the YouTube live URL → HLS manifest via `yt-dlp --get-url`.
 *   2. Spawn `ffmpeg` to transmux HLS → continuous MP3 on stdout.
 *   3. Fan the stdout out to every attached listener's PassThrough.
 *
 * Listeners share the ffmpeg process, so the outbound bandwidth cost is
 * proportional to `listeners * 128 kbps` rather than `listeners * upstream
 * cost per re-fetch`. The process is started on first attach and killed
 * after `IDLE_KILL_MS` of zero listeners, so an unused station costs
 * nothing.
 *
 * If ffmpeg exits while listeners are still attached (network hiccup,
 * expired HLS URL, YouTube served a "resume in a moment" chunk), we
 * re-resolve the HLS URL and restart. Listeners just hear a brief
 * silence — same behaviour they'd get from any radio buffering.
 */

import { spawn, type ChildProcessByStdio } from "node:child_process";
import { PassThrough, type Readable as NodeReadable } from "node:stream";
import { STATIONS, getStation, type RadioStation } from "./radio";

const YT_DLP_BIN = process.env.YT_DLP_BIN || "yt-dlp";
const YTDLP_POT_BASE_URL = process.env.YTDLP_POT_BASE_URL ?? "";
const FFMPEG_BIN = process.env.FFMPEG_BIN || "ffmpeg";
const IDLE_KILL_MS = 60_000;
const RESTART_DELAY_MS = 2_000;

type FfmpegProc = ChildProcessByStdio<null, NodeReadable, NodeReadable>;

class Station {
  private proc: FfmpegProc | null = null;
  /** Set only on the direct-stream path; aborting it tears the pump down. */
  private direct: AbortController | null = null;
  private killTimer: NodeJS.Timeout | null = null;
  private starting: Promise<void> | null = null;
  readonly listeners = new Set<PassThrough>();

  constructor(public readonly info: RadioStation) {}

  /** True while bytes are flowing, whichever source this station uses. */
  private get running(): boolean {
    return this.proc !== null || this.direct !== null;
  }

  async attach(listener: PassThrough): Promise<void> {
    if (this.killTimer) {
      clearTimeout(this.killTimer);
      this.killTimer = null;
    }
    this.listeners.add(listener);
    // If ffmpeg isn't running (fresh station, or just came back from idle
    // kill), start it. Concurrent attachers share the same starting
    // promise so we spawn one process, not N.
    if (!this.running && !this.starting) this.starting = this.start();
    if (this.starting) {
      try {
        await this.starting;
      } catch (e) {
        this.listeners.delete(listener);
        throw e;
      }
    }
  }

  detach(listener: PassThrough): void {
    if (!this.listeners.delete(listener)) return;
    try {
      listener.end();
    } catch {
      /* already gone */
    }
    if (this.listeners.size === 0 && !this.killTimer) {
      // Give a grace period — quick reconnects during a tab reload
      // shouldn't restart ffmpeg from cold.
      this.killTimer = setTimeout(() => {
        this.killTimer = null;
        this.stop();
      }, IDLE_KILL_MS);
    }
  }

  private async start(): Promise<void> {
    try {
      if (this.info.streamUrl) {
        await this.startDirect(this.info.streamUrl);
      } else if (this.info.youtubeUrl) {
        const hlsUrl = await resolveHls(this.info.youtubeUrl);
        await this.spawnFfmpeg(hlsUrl);
      } else {
        throw new Error("station has neither streamUrl nor youtubeUrl");
      }
    } finally {
      this.starting = null;
    }
  }

  /**
   * Direct Icecast/MP3 source: pull it once and fan the bytes out unchanged.
   *
   * No transcode, so nothing to spawn and nothing to go stale — the upstream
   * is already the format the browser wants. Resolves as soon as the response
   * headers land so the first listener isn't held waiting for audio; the pump
   * then runs detached until the last listener leaves.
   */
  private async startDirect(url: string): Promise<void> {
    console.log(`[radio ${this.info.id}] direct stream → ${url.slice(0, 70)}…`);
    const ac = new AbortController();
    const res = await fetch(url, {
      signal: ac.signal,
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; RavibleRadio/1.0)",
        // Some Icecast servers only send the audio when Icy metadata is
        // declined; we have no use for the inline titles either way.
        "Icy-MetaData": "0",
      },
      redirect: "follow",
    });
    if (!res.ok || !res.body) {
      throw new Error(`upstream ${res.status}`);
    }
    this.direct = ac;

    void (async () => {
      try {
        for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
          if (this.direct !== ac) break; // superseded or stopped
          this.broadcast(Buffer.from(chunk));
        }
      } catch (e) {
        if (!ac.signal.aborted) {
          console.warn(`[radio ${this.info.id}] direct stream error:`, (e as Error).message);
        }
      } finally {
        if (this.direct === ac) {
          this.direct = null;
          // Upstream dropped while people are still listening — reconnect,
          // same recovery the ffmpeg path gets.
          if (this.listeners.size > 0) {
            setTimeout(() => {
              if (this.listeners.size > 0 && !this.running && !this.starting) {
                this.starting = this.start().catch((err) => {
                  console.warn(`[radio ${this.info.id}] direct restart failed:`, (err as Error).message);
                });
              }
            }, RESTART_DELAY_MS);
          }
        }
      }
    })();
  }

  private async spawnFfmpeg(hlsUrl: string): Promise<void> {
    console.log(`[radio ${this.info.id}] starting ffmpeg → ${hlsUrl.slice(0, 80)}…`);
    const proc = spawn(
      FFMPEG_BIN,
      [
        "-nostdin",
        "-hide_banner",
        "-loglevel",
        "warning",
        // A UA + reconnect flags — HLS from googlevideo occasionally
        // drops chunks; ffmpeg retries in-band without killing our stream.
        "-user_agent",
        "Mozilla/5.0 (compatible; RavibleRadio/1.0)",
        "-reconnect",
        "1",
        "-reconnect_streamed",
        "1",
        "-reconnect_delay_max",
        "5",
        "-i",
        hlsUrl,
        // Audio only, MP3 128kbps — universally playable.
        "-vn",
        "-acodec",
        "libmp3lame",
        "-b:a",
        "128k",
        "-f",
        "mp3",
        "-",
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    ) as FfmpegProc;

    this.proc = proc;
    proc.stdout.on("data", (chunk: Buffer) => this.broadcast(chunk));
    proc.stderr.on("data", (chunk: Buffer) => {
      const line = chunk.toString().trim();
      if (line) console.warn(`[radio ${this.info.id}][ffmpeg] ${line}`);
    });
    proc.on("close", (code) => {
      console.log(`[radio ${this.info.id}] ffmpeg exit ${code}`);
      this.proc = null;
      // Listeners still around → try to recover. Otherwise let it die.
      if (this.listeners.size > 0) {
        setTimeout(() => {
          if (this.listeners.size > 0 && !this.starting) {
            this.starting = this.start().catch((e) => {
              console.warn(`[radio ${this.info.id}] restart failed:`, (e as Error).message);
            });
          }
        }, RESTART_DELAY_MS);
      }
    });
    proc.on("error", (e) => {
      console.warn(`[radio ${this.info.id}] ffmpeg spawn error:`, e.message);
    });
  }

  private broadcast(chunk: Buffer) {
    for (const listener of this.listeners) {
      if (listener.destroyed) {
        this.listeners.delete(listener);
        continue;
      }
      try {
        listener.write(chunk);
      } catch {
        this.listeners.delete(listener);
      }
    }
  }

  private stop(): void {
    if (this.proc) {
      try {
        this.proc.kill("SIGKILL");
      } catch {
        /* ok */
      }
      this.proc = null;
    }
    if (this.direct) {
      // Clearing the field first stops the pump's own restart path from
      // firing — this is a deliberate idle shutdown, not a dropped upstream.
      const ac = this.direct;
      this.direct = null;
      try {
        ac.abort();
      } catch {
        /* ok */
      }
    }
    for (const l of this.listeners) {
      try {
        l.end();
      } catch {
        /* ok */
      }
    }
    this.listeners.clear();
    console.log(`[radio ${this.info.id}] idle → stopped`);
  }
}

// Global registry — HMR-safe by piggybacking on globalThis. Necessary
// because Next dev re-imports modules and we don't want to spawn a
// second ffmpeg on every save.
const globalKey = "__ravibleRadioStations" as const;
const g = globalThis as unknown as { [globalKey]?: Map<string, Station> };
if (!g[globalKey]) g[globalKey] = new Map();
const stations: Map<string, Station> = g[globalKey]!;

export function getBroadcaster(id: string): Station | null {
  const info = getStation(id);
  if (!info) return null;
  let s = stations.get(id);
  if (!s) {
    s = new Station(info);
    stations.set(id, s);
  }
  return s;
}

export function listenerCounts(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const s of STATIONS) {
    out[s.id] = stations.get(s.id)?.listeners.size ?? 0;
  }
  return out;
}

/* ─── yt-dlp: resolve YouTube live URL → HLS manifest ──────────────── */

async function resolveHls(youtubeUrl: string): Promise<string> {
  const args = [
    "--no-warnings",
    "--no-playlist",
    "--live-from-start",
    "--format",
    "bestaudio/best",
    "--extractor-args",
    "youtube:player_client=android_vr",
    "--get-url",
  ];
  if (YTDLP_POT_BASE_URL) {
    args.push("--extractor-args", `youtubepot-bgutilhttp:base_url=${YTDLP_POT_BASE_URL}`);
  }
  args.push(youtubeUrl);

  return new Promise((resolve, reject) => {
    const proc = spawn(YT_DLP_BIN, args, {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    proc.stdout.on("data", (b: Buffer) => (stdout += b.toString()));
    proc.stderr.on("data", (b: Buffer) => (stderr += b.toString()));
    proc.on("error", (e) => reject(new Error(`yt-dlp spawn: ${e.message}`)));
    proc.on("close", (code) => {
      if (code !== 0) {
        return reject(new Error(`yt-dlp exit ${code}: ${stderr.slice(-200) || "(no stderr)"}`));
      }
      const line = stdout.split(/\r?\n/).map((s) => s.trim()).find((s) => /^https?:/.test(s));
      if (!line) return reject(new Error("yt-dlp: no HLS url in output"));
      resolve(line);
    });
  });
}
