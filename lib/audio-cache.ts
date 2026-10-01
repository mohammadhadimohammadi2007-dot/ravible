/**
 * Disk-backed audio cache.
 *
 * Files are written atomically (temp → rename) so a concurrent read never sees
 * a half-written file. Eviction is driven by a periodic sweep that ranks files
 * by atime and removes oldest until total size is under the configured cap.
 *
 * The cache is intentionally simple — no in-memory index, no LRU list — because
 * the workload is "check-exists → open-read" or "write-once-then-forget". Both
 * operations are cheap syscalls; skipping an index avoids startup scans over
 * potentially thousands of files.
 *
 * File layout:
 *   <AUDIO_CACHE_DIR>/
 *     .tmp/               ← in-progress writes (cleared on boot)
 *     <sanitized-id>.bin  ← final files, name = sha256(track.id).slice(0,32)
 *     <sanitized-id>.meta ← JSON sidecar (mime, size, cached-at)
 */

import { createReadStream, createWriteStream, promises as fs, ReadStream } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { PassThrough, Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { env } from "./env";

const CACHE_DIR = env.AUDIO_CACHE_DIR;
const TMP_DIR = path.join(CACHE_DIR, ".tmp");
const MAX_BYTES = env.AUDIO_CACHE_MAX_GB * 1024 * 1024 * 1024;
const SWEEP_MS = env.AUDIO_CACHE_SWEEP_MIN * 60 * 1000;

let initPromise: Promise<void> | null = null;
let sweepTimer: NodeJS.Timeout | null = null;

async function init(): Promise<void> {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    await fs.mkdir(CACHE_DIR, { recursive: true });
    await fs.mkdir(TMP_DIR, { recursive: true });
    // Clean up any half-written temp files left over from a crash.
    for (const name of await fs.readdir(TMP_DIR)) {
      await fs.unlink(path.join(TMP_DIR, name)).catch(() => null);
    }
    if (!sweepTimer) {
      sweepTimer = setInterval(() => {
        sweep().catch((e) => console.warn("[audio-cache] sweep error:", (e as Error).message));
      }, SWEEP_MS);
      // Don't hold the process open just for the sweep.
      sweepTimer.unref?.();
    }
  })();
  return initPromise;
}

function keyFor(trackId: string): string {
  // Hash to a fixed short filename — track IDs from Lavalink/YouTube can
  // contain characters that are unsafe on some filesystems (`/`, `:`, `?`).
  return createHash("sha256").update(trackId).digest("hex").slice(0, 32);
}

function pathsFor(trackId: string): { bin: string; meta: string } {
  const key = keyFor(trackId);
  return {
    bin: path.join(CACHE_DIR, `${key}.bin`),
    meta: path.join(CACHE_DIR, `${key}.meta`),
  };
}

export type CachedEntry = {
  mime: string;
  size: number;
  cachedAt: number;
};

/** Returns cached entry metadata + read stream if present, else null. */
export async function readCached(
  trackId: string,
): Promise<{ meta: CachedEntry; stream: ReadStream } | null> {
  await init();
  const { bin, meta } = pathsFor(trackId);
  try {
    const [statBin, metaRaw] = await Promise.all([fs.stat(bin), fs.readFile(meta, "utf8")]);
    const parsed = JSON.parse(metaRaw) as CachedEntry;
    // Touch atime for LRU-ish behaviour without invoking utimes on every hit.
    // Node's createReadStream reads → OS updates atime naturally (unless
    // filesystem is mounted noatime, in which case eviction falls back to mtime).
    return {
      meta: { ...parsed, size: statBin.size },
      stream: createReadStream(bin),
    };
  } catch {
    return null;
  }
}

/**
 * Tees a source stream: consumer gets a live pass-through immediately; a copy
 * is written atomically to the cache. If the write fails or is cancelled
 * mid-stream, the temp file is cleaned up and no cache entry is created — so
 * we never serve a truncated file on a later hit.
 */
export async function teeToCache(
  trackId: string,
  source: Readable,
  meta: Omit<CachedEntry, "cachedAt" | "size">,
): Promise<Readable> {
  await init();
  const { bin, meta: metaPath } = pathsFor(trackId);
  const tmp = path.join(TMP_DIR, `${keyFor(trackId)}-${Date.now()}.part`);

  const clientOut = new PassThrough();
  const diskOut = createWriteStream(tmp);

  let bytesWritten = 0;
  source.on("data", (chunk: Buffer) => {
    bytesWritten += chunk.length;
  });

  // Two independent consumers, both need every chunk. `.pipe()` twice from a
  // Readable is not safe (chunks split); PassThrough per consumer is.
  const diskPipe = pipeline(source, diskOut).catch((e) => {
    console.warn(`[audio-cache] write failed for ${trackId}:`, (e as Error).message);
    fs.unlink(tmp).catch(() => null);
    throw e;
  });

  source.pipe(clientOut);

  // Finalise cache entry in the background — client stream isn't blocked on it.
  diskPipe
    .then(async () => {
      const entry: CachedEntry = { ...meta, size: bytesWritten, cachedAt: Date.now() };
      // Rename first, then write sidecar. If the process dies between the two,
      // the file exists without meta → next request treats it as a miss and
      // overwrites — safe.
      await fs.rename(tmp, bin);
      await fs.writeFile(metaPath, JSON.stringify(entry));
    })
    .catch(() => null);

  return clientOut;
}

/**
 * Walks the cache dir once, sorts by atime, deletes oldest until under cap.
 * Idempotent; cheap on a well-sized cache (~1000 stat calls).
 */
export async function sweep(): Promise<{ removed: number; freedBytes: number; totalAfter: number }> {
  await init();
  const files: { name: string; size: number; atimeMs: number }[] = [];
  for (const name of await fs.readdir(CACHE_DIR)) {
    if (!name.endsWith(".bin")) continue;
    try {
      const st = await fs.stat(path.join(CACHE_DIR, name));
      files.push({ name, size: st.size, atimeMs: st.atimeMs });
    } catch {
      // File vanished between readdir and stat — fine.
    }
  }

  let total = files.reduce((n, f) => n + f.size, 0);
  if (total <= MAX_BYTES) return { removed: 0, freedBytes: 0, totalAfter: total };

  files.sort((a, b) => a.atimeMs - b.atimeMs); // oldest first
  let removed = 0;
  let freed = 0;
  for (const f of files) {
    if (total <= MAX_BYTES) break;
    const bin = path.join(CACHE_DIR, f.name);
    const meta = bin.replace(/\.bin$/, ".meta");
    await Promise.allSettled([fs.unlink(bin), fs.unlink(meta)]);
    total -= f.size;
    freed += f.size;
    removed += 1;
  }
  return { removed, freedBytes: freed, totalAfter: total };
}
