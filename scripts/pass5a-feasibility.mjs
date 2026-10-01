/**
 * Pass 5A — Innertube chunked-download feasibility.
 *
 * Read-only measurement. Nothing in this script writes to the disk cache,
 * to Redis, or to any production endpoint. It reaches YouTube through the
 * same xray proxy the app uses, so latency and 403 behaviour reflect what
 * a real request from `modify-web` would see.
 *
 *   docker exec modify-web sh -c "cd /app && node scripts/pass5a-feasibility.mjs"
 *
 * Optional env:
 *   TRACKS=title1|title2|...   — override the 10-track sample
 *   MAX_TRACKS=N               — cap for quick iteration
 */

import { performance } from "node:perf_hooks";
import * as YT from "youtubei.js";
import { ProxyAgent } from "undici";

const PROXY_URL = process.env.AUDIO_PROXY_URL ?? process.env.TANDEM_STREAM_PROXY_URL ?? "";
const dispatcher = PROXY_URL ? new ProxyAgent(PROXY_URL) : undefined;
const dopts = dispatcher ? { dispatcher } : {};

function pfetch(url, init = {}) {
  return fetch(url, { ...init, ...dopts });
}

async function timed(fn) {
  const t = performance.now();
  try {
    const v = await fn();
    return { ok: true, ms: performance.now() - t, v };
  } catch (e) {
    return { ok: false, ms: performance.now() - t, err: e };
  }
}

const TRACKS =
  (process.env.TRACKS && process.env.TRACKS.split("|").map((s) => s.trim()).filter(Boolean)) ||
  [
    "Radiohead No Surprises",
    "Nine Inch Nails Hurt",
    "Grouper Alien Observer",
    "Nils Frahm Says",
    "Angelo Badalamenti Twin Peaks Theme",
    "Talk Talk After the Flood",
    "Boards of Canada Roygbiv",
    "Nujabes Aruarian Dance",
    "Julee Cruise Falling",
    "Sarah Davachi Two Sisters",
  ];
const MAX = process.env.MAX_TRACKS ? Number(process.env.MAX_TRACKS) : TRACKS.length;

console.log("========================================");
console.log("PASS 5A — INNERTUBE CHUNKED FEASIBILITY");
console.log("========================================");
console.log(`youtubei.js: ${YT.default?.VERSION ?? "unknown"} (17.2.0/18.0.0 have the same search-parser bug in ANDROID/IOS/TV_EMBEDDED)`);
console.log(`proxy:       ${PROXY_URL || "(direct)"}`);
console.log(`tracks:      ${Math.min(TRACKS.length, MAX)}`);
console.log("");

/* Two clients, same as production Innertube path. WEB parses search;
   IOS returns pre-signed adaptive-format URLs. */
const proxiedFetch = (i, init) => pfetch(i, init);
const web = await YT.Innertube.create({
  client_type: YT.ClientType.WEB, generate_session_locally: true, fetch: proxiedFetch,
});
const ios = await YT.Innertube.create({
  client_type: YT.ClientType.IOS, generate_session_locally: true, fetch: proxiedFetch,
});

/**
 * Resolve one query. Returns { url, filesize, mime, videoId, searchMs, infoMs, totalResolveMs }.
 * Nothing is fetched from the URL itself; the caller decides how to consume it.
 */
async function resolveTrack(query) {
  const t0 = performance.now();
  const s = await timed(() => web.search(query, { type: "video" }));
  if (!s.ok) throw new Error("search: " + s.err.message);
  const list = s.v.videos ?? s.v.results ?? s.v.contents ?? [];
  const first = list.find((x) => x?.id) ?? list[0];
  if (!first?.id) throw new Error("no video id");
  const i = await timed(() => ios.getBasicInfo(first.id));
  if (!i.ok) throw new Error("info: " + i.err.message);
  const fmts = i.v.streaming_data?.adaptive_formats ?? [];
  const audio = fmts.filter((f) => f.mime_type?.startsWith("audio/") && f.url)
    .sort((a, b) => (b.average_bitrate ?? 0) - (a.average_bitrate ?? 0));
  if (audio.length === 0) throw new Error("no audio url");
  const chosen = audio[0];
  return {
    query,
    videoId: first.id,
    url: chosen.url,
    filesize: Number(chosen.content_length ?? 0),
    mime: chosen.mime_type,
    searchMs: s.ms,
    infoMs: i.ms,
    totalResolveMs: performance.now() - t0,
  };
}

async function rangeFetch(url, start, end, timeoutMs = 6000) {
  const t0 = performance.now();
  const range = end === "" ? `bytes=${start}-` : `bytes=${start}-${end}`;
  try {
    const r = await pfetch(url, {
      headers: { Range: range },
      signal: AbortSignal.timeout(timeoutMs),
    });
    let bytesRead = 0;
    if (r.body && (r.status === 206 || r.status === 200)) {
      for await (const c of r.body) {
        bytesRead += c.length;
      }
    } else {
      await r.body?.cancel();
    }
    return {
      status: r.status,
      cl: r.headers.get("content-length"),
      cr: r.headers.get("content-range"),
      ct: r.headers.get("content-type"),
      ar: r.headers.get("accept-ranges"),
      bytesRead,
      ms: performance.now() - t0,
      range,
    };
  } catch (e) {
    return { status: 0, err: e.message, ms: performance.now() - t0, range };
  }
}

function pct(arr, p) {
  if (arr.length === 0) return NaN;
  const sorted = [...arr].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
}

/* ─── Resolve the sample ─────────────────────────────────────────────── */

console.log("--- Resolving sample tracks ---");
const resolved = [];
for (const q of TRACKS.slice(0, MAX)) {
  try {
    const r = await resolveTrack(q);
    resolved.push(r);
    console.log(`  ${q.padEnd(40)}  size=${r.filesize} search=${r.searchMs.toFixed(0)}ms info=${r.infoMs.toFixed(0)}ms url_len=${r.url.length}`);
  } catch (e) {
    console.log(`  ${q.padEnd(40)}  RESOLVE FAIL: ${e.message}`);
  }
}
if (resolved.length === 0) { console.error("no resolves — aborting"); process.exit(1); }
console.log("");

/* ─── Part 1 — Range matrix, 1 fresh URL per track ────────────────── */

console.log("--- Part 1: Range behaviour matrix (fresh URL per track) ---");
const rangeCases = [
  { name: "0-0",           s: 0, e: 0 },
  { name: "0-65535",       s: 0, e: 65535 },
  { name: "0-131071",      s: 0, e: 131071 },
  { name: "0-262143",      s: 0, e: 262143 },
  { name: "262144-524287", s: 262144, e: 524287 },
  { name: "524288-786431", s: 524288, e: 786431 },
  { name: "mid-64k",       compute: (f) => ({ s: Math.floor(f/2), e: Math.floor(f/2) + 65535 }) },
  { name: "tail-64k",      compute: (f) => ({ s: Math.max(0, f - 65536), e: f - 1 }) },
];
// A separate freshly-resolved URL per row so a prior request can't taint
// the state of a later one.
const part1 = {};
for (const c of rangeCases) part1[c.name] = { ok: 0, status: [], ms: [], details: [] };
for (const t of resolved) {
  for (const c of rangeCases) {
    // Resolve a fresh URL for this cell so the URL is untouched.
    let fresh;
    try { fresh = await resolveTrack(t.query); } catch { part1[c.name].details.push({ q: t.query, err: "reresolve" }); continue; }
    const { s, e } = c.compute ? c.compute(fresh.filesize) : { s: c.s, e: c.e };
    const r = await rangeFetch(fresh.url, s, e);
    part1[c.name].status.push(r.status);
    part1[c.name].ms.push(r.ms);
    if (r.status === 206 || r.status === 200) part1[c.name].ok += 1;
    part1[c.name].details.push({ q: t.query, s, e, status: r.status, cr: r.cr, ms: r.ms.toFixed(0), bytes: r.bytesRead });
  }
}
console.log("");
console.log("range                  ok/total  latency p50/p95");
for (const c of rangeCases) {
  const cell = part1[c.name];
  const p50 = pct(cell.ms, 0.5).toFixed(0);
  const p95 = pct(cell.ms, 0.95).toFixed(0);
  console.log(`  ${c.name.padEnd(20)}   ${cell.ok}/${cell.status.length}      ${p50}ms / ${p95}ms   statuses=${JSON.stringify(cell.status.reduce((a,s)=>{a[s]=(a[s]??0)+1;return a;},{}))}`);
}
console.log("");

/* ─── Part 5 — URL reuse and adjacency ─────────────────────────────── */
// (Runs before Part 2 so the answer informs how we build the chunk loop.)

console.log("--- Part 5: URL reuse / adjacency (fresh URL per test) ---");
async function testCase(label, seq, filesize) {
  console.log(`  ${label}`);
  let ok = 0;
  for (const [i, [s, e]] of seq.entries()) {
    const S = s === "mid" ? Math.floor(filesize / 2) : s;
    const E = e === "mid_end" ? Math.floor(filesize / 2) + 65535 : e;
    const r = await rangeFetch(seq.url ?? label.url, S, E);
    if (r.status === 206 || r.status === 200) ok += 1;
    console.log(`    #${i + 1}  bytes=${S}-${E}  → ${r.status}${r.cr ? ` [${r.cr}]` : ""}  ${r.ms.toFixed(0)}ms  bytes=${r.bytesRead}`);
  }
  return ok;
}
// For each of Tests A, B, C, use ONE fresh URL from the first successfully
// resolved track. We deliberately don't span multiple tracks here — the
// question is per-URL reuse, not per-track variance.
const tRef = resolved[0];
for (const label of ["A: 0-262143 then 262144-524287", "B: 0-262143 twice", "C: 4×65KB adjacent 0-262143"]) {
  const fresh = await resolveTrack(tRef.query);
  console.log(`  --- ${label}  (url_len=${fresh.url.length}, size=${fresh.filesize})`);
  let seq;
  if (label.startsWith("A")) seq = [[0, 262143], [262144, 524287]];
  else if (label.startsWith("B")) seq = [[0, 262143], [0, 262143]];
  else seq = [[0, 65535], [65536, 131071], [131072, 196607], [196608, 262143]];
  let ok = 0;
  for (const [i, [s, e]] of seq.entries()) {
    const r = await rangeFetch(fresh.url, s, e);
    if (r.status === 206 || r.status === 200) ok += 1;
    console.log(`    #${i + 1}  bytes=${s}-${e}  → ${r.status}${r.cr ? ` [${r.cr}]` : ""}  ${r.ms.toFixed(0)}ms  bytes=${r.bytesRead}`);
  }
  console.log(`    → succeeded ${ok}/${seq.length}`);
}
console.log("");

/* ─── Part 2 — Sequential chunk download for every track ─────────── */

console.log("--- Part 2: Sequential 256KB chunks per track (from fresh URL) ---");
const CHUNK = 262144;
const seqResults = [];
for (const t of resolved) {
  let fresh;
  try { fresh = await resolveTrack(t.query); } catch { continue; }
  const size = fresh.filesize;
  if (!size) { console.log(`  ${t.query}: no filesize — skip`); continue; }
  const chunkCount = Math.ceil(size / CHUNK);
  const chunkMs = [];
  let received = 0;
  let failedAt = -1;
  let firstChunkMs = -1;
  const t0 = performance.now();
  for (let i = 0; i < chunkCount; i++) {
    const s = i * CHUNK;
    const e = Math.min(s + CHUNK - 1, size - 1);
    const r = await rangeFetch(fresh.url, s, e, 8000);
    chunkMs.push(r.ms);
    if (i === 0) firstChunkMs = r.ms;
    if (r.status !== 206 && r.status !== 200) { failedAt = i; break; }
    received += r.bytesRead;
  }
  const totalMs = performance.now() - t0;
  const chunks = failedAt === -1 ? chunkCount : failedAt;
  const throughputKB = received / (totalMs / 1000) / 1024;
  seqResults.push({
    query: t.query, size, chunkCount, chunksOk: chunks, failedAt,
    received, totalMs, firstChunkMs, chunkMs,
    resolveMs: t.totalResolveMs, throughputKB,
    ttfaMs: t.totalResolveMs + firstChunkMs, // resolve + first chunk
  });
  const pfail = failedAt === -1 ? "ALL OK" : `FAILED at chunk ${failedAt} bytes=${failedAt * CHUNK}-`;
  console.log(`  ${t.query.padEnd(40)}  size=${size}  chunks=${chunks}/${chunkCount}  firstMs=${firstChunkMs.toFixed(0)}  totalMs=${totalMs.toFixed(0)}  KB/s=${throughputKB.toFixed(0)}  ${pfail}`);
}
console.log("");
if (seqResults.length > 0) {
  const oks = seqResults.filter(r => r.failedAt === -1);
  const firstChunks = seqResults.map(r => r.firstChunkMs);
  const ttfas = seqResults.map(r => r.ttfaMs);
  const throughputs = seqResults.map(r => r.throughputKB);
  console.log(`Summary (n=${seqResults.length}):`);
  console.log(`  full-download ok: ${oks.length}/${seqResults.length}`);
  console.log(`  first-chunk latency  p50=${pct(firstChunks, 0.5).toFixed(0)}ms  p95=${pct(firstChunks, 0.95).toFixed(0)}ms`);
  console.log(`  TTFA (resolve + first chunk)  p50=${pct(ttfas, 0.5).toFixed(0)}ms  p95=${pct(ttfas, 0.95).toFixed(0)}ms`);
  console.log(`  throughput KB/s  p50=${pct(throughputs, 0.5).toFixed(0)}  p95=${pct(throughputs, 0.95).toFixed(0)}`);
}
console.log("");

/* ─── Part 3 — Parallel chunk feasibility ────────────────────────── */

console.log("--- Part 3: Parallel chunks (concurrency 2 and 4) ---");
// Reuses the first-successful-sequential track sample size so we know it
// works serially first. Fresh URL per concurrency level.
async function parallelDownload(url, size, concurrency) {
  const chunkCount = Math.ceil(size / CHUNK);
  const ranges = [];
  for (let i = 0; i < chunkCount; i++) {
    const s = i * CHUNK;
    const e = Math.min(s + CHUNK - 1, size - 1);
    ranges.push([s, e]);
  }
  const t0 = performance.now();
  let firstChunkMs = -1;
  let received = 0;
  let ok = 0;
  const inflight = new Set();
  let idx = 0;
  let failed = false;
  const runOne = async (s, e, i) => {
    const r = await rangeFetch(url, s, e, 8000);
    if (i === 0 && firstChunkMs < 0) firstChunkMs = r.ms;
    if (r.status !== 206 && r.status !== 200) { failed = true; return { i, ok: false, r }; }
    received += r.bytesRead;
    ok += 1;
    return { i, ok: true, r };
  };
  while (idx < ranges.length && !failed) {
    while (inflight.size < concurrency && idx < ranges.length) {
      const my = idx++;
      const [s, e] = ranges[my];
      const p = runOne(s, e, my).then((res) => { inflight.delete(p); return res; });
      inflight.add(p);
    }
    if (inflight.size > 0) await Promise.race(inflight);
  }
  while (inflight.size > 0) await Promise.race(inflight);
  const totalMs = performance.now() - t0;
  return { totalMs, ok, chunkCount, received, firstChunkMs, throughputKB: received / (totalMs / 1000) / 1024 };
}
const targetTrack = seqResults.find(r => r.failedAt === -1) ?? seqResults[0];
if (targetTrack) {
  for (const conc of [1, 2, 4]) {
    const fresh = await resolveTrack(targetTrack.query);
    const p = await parallelDownload(fresh.url, fresh.filesize, conc);
    console.log(`  ${targetTrack.query}  conc=${conc}  chunks_ok=${p.ok}/${p.chunkCount}  first=${p.firstChunkMs.toFixed(0)}ms  total=${p.totalMs.toFixed(0)}ms  KB/s=${p.throughputKB.toFixed(0)}`);
  }
}
console.log("");

/* ─── Part 6 — 206/Content-Range/Type sanity check ────────────────── */

console.log("--- Part 6: 206 / Content-Range / Content-Type on chunks ---");
const fresh6 = await resolveTrack(resolved[0].query);
for (const [s, e] of [[0, 65535], [65536, 131071], [Math.floor(fresh6.filesize / 2), Math.floor(fresh6.filesize / 2) + 65535]]) {
  const r = await rangeFetch(fresh6.url, s, e);
  console.log(`  bytes=${s}-${e}: status=${r.status} ct=${r.ct} cr=${r.cr} ar=${r.ar} cl=${r.cl}`);
}
console.log("");

/* ─── Final decision table ─────────────────────────────────────────── */

console.log("========================================");
console.log("PART 9 — COMPARISON TABLE");
console.log("========================================");
const okSeq = seqResults.filter(r => r.failedAt === -1);
const resolveMs = resolved.map(r => r.totalResolveMs);
const firstChunkAll = seqResults.filter(r => r.firstChunkMs >= 0).map(r => r.firstChunkMs);
const ttfaOk = okSeq.map(r => r.ttfaMs);
const p50TTFA = ttfaOk.length ? pct(ttfaOk, 0.5) : NaN;
const p95TTFA = ttfaOk.length ? pct(ttfaOk, 0.95) : NaN;
const totalChunks = seqResults.reduce((n, r) => n + r.chunkCount, 0);
const okChunks = seqResults.reduce((n, r) => n + r.chunksOk, 0);
const failures = seqResults.reduce((n, r) => n + (r.failedAt === -1 ? 0 : 1), 0);
console.log("");
console.log("Metric                     | yt-dlp (Pass 3) | Innertube isolated | Innertube chunked");
console.log("-------------------------- | --------------- | ------------------ | -----------------");
console.log(`Resolve p50                 | ~5900 ms        | ${pct(resolveMs, 0.5).toFixed(0)} ms             | ${pct(resolveMs, 0.5).toFixed(0)} ms`);
console.log(`First-chunk p50             | N/A             | N/A                | ${pct(firstChunkAll, 0.5).toFixed(0)} ms`);
console.log(`TTFA p50                    | ~7500 ms        | ~1370 ms (single)  | ${isNaN(p50TTFA) ? "n/a" : p50TTFA.toFixed(0) + " ms"}`);
console.log(`TTFA p95                    | ~8700 ms        | ~2200 ms (single)  | ${isNaN(p95TTFA) ? "n/a" : p95TTFA.toFixed(0) + " ms"}`);
console.log(`Full download success       | high            | n/a                | ${okSeq.length}/${seqResults.length}`);
console.log(`Chunk success rate          | n/a             | n/a                | ${okChunks}/${totalChunks} (${((okChunks / (totalChunks || 1)) * 100).toFixed(0)}%)`);
console.log(`Throughput p50 KB/s         | (single-fetch)  | n/a                | ${seqResults.length ? pct(seqResults.map(r => r.throughputKB), 0.5).toFixed(0) : "n/a"}`);
console.log(`403 rate on chunk stream    | n/a             | n/a                | ${failures}/${seqResults.length}`);
console.log(`Samples                     | 5               | 10                 | ${seqResults.length}`);
console.log("");
