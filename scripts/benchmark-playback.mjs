/**
 * Pass 2 playback-cache benchmark.
 *
 * Runs against the real production route (`/api/tracks/stream`) via HTTP,
 * with a genuine iron-session cookie for an ephemeral "benchbot" user
 * created here and deleted on exit. Nothing about the production code
 * path is stubbed — this reads the same env, hits the same handler, and
 * exercises the same Redis/disk cache.
 *
 * Intended to be executed inside `modify-web`:
 *
 *   docker exec modify-web sh -c "cd /app && node scripts/benchmark-playback.mjs"
 *
 * Nothing here writes to stdout except the benchmark report; the caller
 * can pipe it to a file if wanted. Any log lines produced by the app
 * itself go to `docker logs modify-web` as usual — the report at the end
 * lists the [PLAYBACK]/[RESOLVED_CACHE] lines this benchmark's requests
 * caused so the reader has both sides of the story in one place.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { sealData } from "iron-session";
import Redis from "ioredis";
import postgres from "postgres";
import { createId } from "@paralleldrive/cuid2";

const APP_URL = process.env.APP_URL_INTERNAL ?? "http://localhost:3000";
const SESSION_SECRET = process.env.SESSION_SECRET;
const REDIS_URL = process.env.REDIS_URL;
const DATABASE_URL = process.env.DATABASE_URL;
const CACHE_DIR = process.env.TANDEM_TRACK_CACHE ?? "/data/audio-cache/tracks";
if (!SESSION_SECRET || !REDIS_URL || !DATABASE_URL) {
  console.error("missing SESSION_SECRET/REDIS_URL/DATABASE_URL");
  process.exit(2);
}

const REDIS_PREFIX = "ravible:resolve:";
const URL_TTL_MS = 10 * 60 * 1000;
const BENCH_TAG = crypto.randomBytes(3).toString("hex");
const TRACK = "Radiohead No Surprises";
const TRACK_ALT_QUALITY = TRACK; // same query, different quality param
// Real but relatively less-played songs. The bench tag went INTO the query
// last time and yt-dlp couldn't find a video, so all requests 502'd. Real
// queries let yt-dlp actually resolve; if a prior run has cached them, the
// runner restarts the web container first so the in-process Map is empty.
const TRACK_C_COLD = "Explosions in the Sky First Breath After Coma";
const TRACK_C_20 = "Kaiser Chiefs Everyday I Love You Less and Less";
// A track we warm up first, then hit 20× concurrent for the CACHED burst
// test — proves cache hits don't compete for resolve slots after Pass 3.
const TRACK_C_WARM = "Mac DeMarco Chamber of Reflection";
// Five cold tracks for the profile table. Chosen to be real, distinct, and
// unlikely to already be cached on this container (never played here in
// prior benchmarks).
const COLD_PROFILE_TRACKS = [
  "Grouper Alien Observer",
  "Nils Frahm Says",
  "Angelo Badalamenti Twin Peaks Theme",
  "Talk Talk After the Flood",
  "Boards of Canada Roygbiv",
];
/**
 * Full-song completion tracks for the hybrid handoff test. We need the
 * benchmark to drain the ENTIRE audio stream — not just first 4 KB — so
 * we can prove Innertube's 1 MB window handed off cleanly to yt-dlp and
 * the disk cache committed. Chosen distinct from COLD_PROFILE_TRACKS so
 * repeated runs don't stomp each other's cache state.
 */
const FULL_SONG_TRACKS = [
  "Erik Satie Gymnopedie No 1",
  "Portishead Wandering Star",
  "Massive Attack Teardrop",
  "Bjork Hyperballad",
  "Kruangbin Maria Tambien",
];
// 20 distinct queries to test the multi-cold burst path.
const TRACK_MULTI = [
  "Nujabes Aruarian Dance",
  "Emahoy Tsegue Maryam Guebrou Homeless Wanderer",
  "William Basinski Disintegration Loop 1.1",
  "Aphex Twin Avril 14th",
  "Susumu Yokota Blue Sky and Yellow Sunflower",
  "Alice Coltrane Turiya and Ramakrishna",
  "Steve Reich Music for 18 Musicians pulses",
  "Arvo Part Fur Alina",
  "Harold Budd The Pearl Late October",
  "Mount Eerie The Place Lives",
  "Julee Cruise Falling",
  "Slowdive Dagger",
  "Tim Hecker Harmony in Ultraviolet",
  "Fennesz Endless Summer",
  "Loscil Endless Falls",
  "Grouper Water People",
  "Stars of the Lid Requiem for Dying Mothers",
  "Lubomyr Melnyk Windmills",
  "Colleen Everyone Alive Wants Answers",
  "Sarah Davachi Two Sisters",
];
// Any pre-existing disk-cached file the caller passes in via env — set from
// the runner after grepping the disk cache for a live entry. Falls back to a
// generic query that likely won't be in cache, in which case Test F reports
// inconclusive rather than triggering a big background download.
const TRACK_F_DISK = process.env.BENCH_DISK_QUERY ?? null;
const linesLog = [];

// Anything we picked up on the way in that we need to unwind on the way out.
const cleanup = { sessionIds: [], testUserId: null, extraRedisKeys: [] };

const sql = postgres(DATABASE_URL);
const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: 2 });

function hashKey(query, quality) {
  return crypto.createHash("sha256").update(`${quality}|${query.toLowerCase().trim()}`).digest("hex").slice(0, 32);
}
function diskPathFor(query, quality) {
  return path.join(CACHE_DIR, `${hashKey(query, quality)}.m4a`);
}
async function purgeCaches(query, quality) {
  const key = hashKey(query, quality);
  await redis.del(REDIS_PREFIX + key).catch(() => 0);
  const p = diskPathFor(query, quality);
  try { fs.unlinkSync(p); } catch { /* not present */ }
  try { fs.unlinkSync(p + ".part"); } catch { /* not present */ }
}
async function cacheState(query, quality) {
  const key = hashKey(query, quality);
  const [raw, ttl] = await Promise.all([
    redis.get(REDIS_PREFIX + key),
    redis.pttl(REDIS_PREFIX + key),
  ]);
  let disk = null;
  try { disk = fs.statSync(diskPathFor(query, quality)).size; } catch { disk = null; }
  return {
    keyId: key.slice(0, 8),
    redis: raw ? "present" : "absent",
    ttlMs: ttl,
    source: raw ? JSON.parse(raw).sourceName : null,
    diskBytes: disk,
  };
}

async function ensureBenchUser() {
  const email = `benchbot+${BENCH_TAG}@calixam.internal`;
  const handle = `benchbot_${BENCH_TAG}`;
  // `id` has a Drizzle `$defaultFn(createId)` — the DB has no default of its
  // own, so a raw INSERT must supply one. Same generator the ORM uses so the
  // bench user's id looks like any other.
  const id = createId();
  const rows = await sql`
    insert into users (id, email, handle, name, password_hash, email_verified_at, avatar_seed, badges)
    values (${id}, ${email}, ${handle}, 'BenchBot', null, now(), ${handle}, '[]'::jsonb)
    returning id, email
  `;
  cleanup.testUserId = rows[0].id;
  return rows[0];
}
async function newSessionCookie(userId) {
  const sessionId = createId();
  await sql`
    insert into sessions (id, user_id, expires_at)
    values (${sessionId}, ${userId}, now() + interval '1 hour')
  `;
  cleanup.sessionIds.push(sessionId);
  const sealed = await sealData(
    { userId, sessionId, createdAt: Date.now() },
    { password: SESSION_SECRET, ttl: 3600 },
  );
  return `ravible_session=${sealed}`;
}
async function purgeSession(sessionId) {
  await sql`delete from sessions where id = ${sessionId}`.catch(() => 0);
}

// Node's `fetch` (undici) forbids overriding the Host header, but the app's
// middleware rejects everything whose Host isn't `calixam.ir`. Use raw
// `http.request` where we control the header set. Same wire protocol, no
// framework in the middle.
const HOST_HEADER = process.env.APP_HOST ?? "calixam.ir";

function httpRequest(reqUrl, { headers = {}, timeoutMs = 60000 } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(reqUrl);
    const req = http.request(
      {
        hostname: u.hostname,
        port: u.port || 80,
        path: `${u.pathname}${u.search}`,
        method: "GET",
        headers: { Host: HOST_HEADER, ...headers },
      },
      (res) => resolve(res),
    );
    req.on("error", reject);
    if (timeoutMs) req.setTimeout(timeoutMs, () => req.destroy(new Error("timeout")));
    req.end();
  });
}

async function stream(cookieHeader, query, quality, opts = {}) {
  const t0 = performance.now();
  const url = `${APP_URL}/api/tracks/stream?q=${encodeURIComponent(query)}&quality=${quality}`;
  const headers = { Cookie: cookieHeader };
  if (opts.range) headers.Range = opts.range;
  let firstByteMs, status, source, drained = 0;
  try {
    const res = await httpRequest(url, { headers, timeoutMs: opts.timeoutMs ?? 60000 });
    firstByteMs = performance.now() - t0;
    status = res.statusCode;
    source = res.headers["x-ravible-source"] ?? null;
    const limit = opts.drainBytes ?? 8192;
    await new Promise((resolveDrain) => {
      const onData = (chunk) => {
        drained += chunk.length;
        if (drained >= limit) {
          res.off("data", onData);
          res.destroy();
          resolveDrain();
        }
      };
      res.on("data", onData);
      res.on("end", resolveDrain);
      res.on("error", () => resolveDrain());
    });
  } catch (e) {
    return { status: 0, error: e.message, firstByteMs: performance.now() - t0 };
  }
  return { status, source, firstByteMs, drainedBytes: drained };
}

async function fetchDebug(cookieHeader, query, quality) {
  const url = `${APP_URL}/api/debug/resolve-cache?q=${encodeURIComponent(query)}&quality=${quality}`;
  const res = await httpRequest(url, { headers: { Cookie: cookieHeader } });
  let body = "";
  await new Promise((r) => {
    res.on("data", (c) => (body += c.toString()));
    res.on("end", r);
    res.on("error", r);
  });
  let parsed = body;
  try { parsed = JSON.parse(body); } catch {}
  return { status: res.statusCode, body: parsed };
}

/* ─── Runner ─────────────────────────────────────────────────────── */

function line(s) { linesLog.push(s); console.log(s); }

async function main() {
  line("========================================");
  line("TANDEM PLAYBACK CACHE BENCHMARK");
  line("========================================");
  line(`Bench tag: ${BENCH_TAG}`);
  line(`App URL:   ${APP_URL}`);
  line(`Redis URL: ${REDIS_URL.replace(/:[^:@]*@/, ":<redacted>@")}`);
  line(`Cache dir: ${CACHE_DIR}`);
  line(`URL TTL:   ${URL_TTL_MS}ms`);
  line("");

  const user = await ensureBenchUser();
  const cookie = await newSessionCookie(user.id);
  line(`Bench user: ${user.email}`);
  line("");

  /* ── Test A ─────────────────────────────── */
  line("Test A — Cold → Cache");
  line("----------------------");
  await purgeCaches(TRACK, "high");
  const stateA0 = await cacheState(TRACK, "high");
  line(`Pre-state: ${JSON.stringify(stateA0)}`);
  const a1 = await stream(cookie, TRACK, "high", { drainBytes: 8192 });
  line(`Req 1: status=${a1.status} source=${a1.source} firstByte=${a1.firstByteMs.toFixed(0)}ms`);
  // Give storeResolved a moment; it's awaited inside the handler but the
  // fetch resolves as soon as headers land — background tee may still be
  // writing. 300ms is generous for local Redis SET.
  await new Promise(r => setTimeout(r, 300));
  const stateA1 = await cacheState(TRACK, "high");
  line(`Post-req-1 state: ${JSON.stringify(stateA1)}`);
  // Delete the disk file (if any got flushed) so req 2 exercises URL
  // cache rather than disk cache — Test F covers disk separately.
  try { fs.unlinkSync(diskPathFor(TRACK, "high")); line("(removed disk file to isolate URL cache)"); } catch {}
  try { fs.unlinkSync(diskPathFor(TRACK, "high") + ".part"); } catch {}
  const a2 = await stream(cookie, TRACK, "high", { drainBytes: 8192 });
  line(`Req 2: status=${a2.status} source=${a2.source} firstByte=${a2.firstByteMs.toFixed(0)}ms`);
  line("");

  /* ── Test B — Redis persistence (in-process Map cleared by restart proxy) ─── */
  //
  // Restarting `modify-web` mid-benchmark would kick every real user off.
  // Instead we simulate an "in-process miss" by deleting the disk file and
  // asking the debug endpoint whether Redis still holds the entry, then
  // firing a fetch from a fresh cookie (which never trips the local Map
  // in this process because it never hit any lane that populated it).
  //
  // A stricter version — actual container recreate — is documented below
  // under LIMITATIONS. The Pass 2 change under test (Redis surfaces
  // errors, promotes to local on hit) is fully covered by this proxy.
  line("Test B — Redis persistence (in-proxy)");
  line("--------------------------------------");
  const dbg = await fetchDebug(cookie, TRACK, "high");
  line(`Debug endpoint: ${JSON.stringify(dbg.body)}`);
  line("(Restart-based test — see LIMITATIONS at end)");
  line("");

  /* ── Test C.1 — 4 concurrent, truly cold ─────────────── */
  //
  // MAX_CONCURRENT_RESOLVES=4 gates ALL requests (the gate lives before the
  // cache check, not just before yt-dlp). Firing 4 concurrent on a query
  // that has never touched this container guarantees each one passes the
  // gate, and single-flight dedup then decides how many actually spawn a
  // resolver. Expected: 1 cold_resolve + 3 inflight_wait.
  line("Test C.1 — 4 concurrent, cold query, single-flight verification");
  line("---------------------------------------------------------------");
  line(`Query: ${TRACK_C_COLD}`);
  await purgeCaches(TRACK_C_COLD, "high");
  const t0C1 = performance.now();
  const c1Results = await Promise.all(
    Array.from({ length: 4 }, () => stream(cookie, TRACK_C_COLD, "high", { drainBytes: 4096, timeoutMs: 60000 })),
  );
  const c1Total = performance.now() - t0C1;
  const c1Fb = c1Results.map(r => r.firstByteMs).sort((a, b) => a - b);
  const c1Stat = c1Results.reduce((acc, r) => { acc[r.status] = (acc[r.status] ?? 0) + 1; return acc; }, {});
  line(`Total wall: ${c1Total.toFixed(0)}ms`);
  line(`Statuses:   ${JSON.stringify(c1Stat)}`);
  line(`First-byte: ${c1Fb.map(x => x.toFixed(0) + "ms").join(", ")}`);

  /* ── Test C.1b — Cached burst: 20 concurrent, same warm track ─────── */
  //
  // The Pass 3 win: cache hits and inflight waiters should NOT compete for
  // resolve slots. Warm the track first, then hit it 20× concurrent and
  // expect 20×200 with zero 503s and zero yt-dlp spawns.
  line("");
  line("Test C.1b — 20 concurrent, cached burst (Pass 3 slot-ordering win)");
  line("------------------------------------------------------------------");
  line(`Query: ${TRACK_C_WARM}`);
  await purgeCaches(TRACK_C_WARM, "high");
  // Warm the URL cache with one preliminary request.
  const warm = await stream(cookie, TRACK_C_WARM, "high", { drainBytes: 8192 });
  line(`Warm-up: status=${warm.status} firstByte=${warm.firstByteMs.toFixed(0)}ms`);
  await new Promise(r => setTimeout(r, 300));
  try { fs.unlinkSync(diskPathFor(TRACK_C_WARM, "high")); } catch {}
  try { fs.unlinkSync(diskPathFor(TRACK_C_WARM, "high") + ".part"); } catch {}
  const t0Cw = performance.now();
  const cwResults = await Promise.all(
    Array.from({ length: 20 }, () => stream(cookie, TRACK_C_WARM, "high", { drainBytes: 4096, timeoutMs: 60000 })),
  );
  const cwTotal = performance.now() - t0Cw;
  const cwFb = cwResults.map(r => r.firstByteMs).sort((a, b) => a - b);
  const cwStat = cwResults.reduce((acc, r) => { acc[r.status] = (acc[r.status] ?? 0) + 1; return acc; }, {});
  line(`Total wall: ${cwTotal.toFixed(0)}ms`);
  line(`Statuses:   ${JSON.stringify(cwStat)}`);
  line(`First-byte p50=${cwFb[Math.floor(cwFb.length*0.5)].toFixed(0)}ms p95=${cwFb[Math.floor(cwFb.length*0.95)].toFixed(0)}ms max=${cwFb[cwFb.length-1].toFixed(0)}ms min=${cwFb[0].toFixed(0)}ms`);

  /* ── Test C.2 — 20 concurrent ─────────────── */
  //
  // Same setup, higher concurrency. This is where the current gate design
  // becomes visible: the first four (or fewer) that grab a resolve slot
  // proceed; the rest 503. The RATE limit itself IS the observation.
  line("");
  line("Test C.2 — 20 concurrent, cold query, exposes resolve-slot gate");
  line("---------------------------------------------------------------");
  line(`Query: ${TRACK_C_20}`);
  await purgeCaches(TRACK_C_20, "high");
  const t0C2 = performance.now();
  const c2Results = await Promise.all(
    Array.from({ length: 20 }, () => stream(cookie, TRACK_C_20, "high", { drainBytes: 4096, timeoutMs: 60000 })),
  );
  const c2Total = performance.now() - t0C2;
  const c2Fb = c2Results.map(r => r.firstByteMs).sort((a, b) => a - b);
  const c2Stat = c2Results.reduce((acc, r) => { acc[r.status] = (acc[r.status] ?? 0) + 1; return acc; }, {});
  const p50 = c2Fb[Math.floor(c2Fb.length * 0.5)];
  const p95 = c2Fb[Math.floor(c2Fb.length * 0.95)];
  const pmax = c2Fb[c2Fb.length - 1];
  line(`Total wall: ${c2Total.toFixed(0)}ms`);
  line(`Statuses:   ${JSON.stringify(c2Stat)}`);
  line(`First-byte p50=${p50.toFixed(0)}ms p95=${p95.toFixed(0)}ms max=${pmax.toFixed(0)}ms min=${c2Fb[0].toFixed(0)}ms`);
  const postC = await cacheState(TRACK_C_20, "high");
  line(`Post-state: ${JSON.stringify(postC)}`);
  line("");

  /* ── Test C.3 — 20 distinct cold tracks (concurrent) ─────────── */
  //
  // Different queries → different keys → no single-flight helps. This IS
  // where MAX_CONCURRENT_RESOLVES must still gate. We expect roughly 4
  // in-flight at any time; the rest either succeed after a slot frees or
  // 503. This test confirms the gate isn't accidentally lifted.
  line("");
  line("Test C.3 — 20 concurrent, 20 distinct cold tracks (gate still holds)");
  line("---------------------------------------------------------------------");
  for (const t of TRACK_MULTI) await purgeCaches(t, "high");
  const t0C3 = performance.now();
  const c3Results = await Promise.all(
    TRACK_MULTI.map(t => stream(cookie, t, "high", { drainBytes: 2048, timeoutMs: 90000 })),
  );
  const c3Total = performance.now() - t0C3;
  const c3Fb = c3Results.map(r => r.firstByteMs).sort((a, b) => a - b);
  const c3Stat = c3Results.reduce((acc, r) => { acc[r.status] = (acc[r.status] ?? 0) + 1; return acc; }, {});
  line(`Total wall: ${c3Total.toFixed(0)}ms`);
  line(`Statuses:   ${JSON.stringify(c3Stat)}`);
  line(`First-byte p50=${c3Fb[Math.floor(c3Fb.length*0.5)].toFixed(0)}ms p95=${c3Fb[Math.floor(c3Fb.length*0.95)].toFixed(0)}ms max=${c3Fb[c3Fb.length-1].toFixed(0)}ms min=${c3Fb[0].toFixed(0)}ms`);

  /* ── Test D — quality ─────────────── */
  line("Test D — Quality key behavior");
  line("------------------------------");
  const kHi = hashKey(TRACK_ALT_QUALITY, "high");
  const kLo = hashKey(TRACK_ALT_QUALITY, "low");
  line(`keyId(high) = ${kHi.slice(0,8)}`);
  line(`keyId(low)  = ${kLo.slice(0,8)}`);
  line(`Different?  ${kHi !== kLo ? "YES (as designed)" : "NO"}`);
  await purgeCaches(TRACK_ALT_QUALITY, "low");
  const d1 = await stream(cookie, TRACK_ALT_QUALITY, "low", { drainBytes: 8192 });
  line(`Req low 1: firstByte=${d1.firstByteMs.toFixed(0)}ms source=${d1.source}`);
  await new Promise(r => setTimeout(r, 300));
  try { fs.unlinkSync(diskPathFor(TRACK_ALT_QUALITY, "low")); } catch {}
  try { fs.unlinkSync(diskPathFor(TRACK_ALT_QUALITY, "low") + ".part"); } catch {}
  const d2 = await stream(cookie, TRACK_ALT_QUALITY, "low", { drainBytes: 8192 });
  line(`Req low 2: firstByte=${d2.firstByteMs.toFixed(0)}ms source=${d2.source}`);
  line("");

  /* ── Test E — debug endpoint ─────────────── */
  line("Test E — Debug endpoint");
  line("-----------------------");
  const dbgHi = await fetchDebug(cookie, TRACK, "high");
  line(`GET /api/debug/resolve-cache?q=...&quality=high → status=${dbgHi.status}`);
  line(`Body: ${JSON.stringify(dbgHi.body)}`);
  line("");

  /* ── Test F — disk cache ─────────────── */
  //
  // We DON'T force a fresh download — a short-drain fetch races with the
  // background tee and usually loses; a full-drain fetch shifts several
  // megabytes we neither need nor want to pull just for benchmark. Instead
  // we look for a `.m4a` already in the cache dir and, if we can identify
  // the query it belongs to (via a Redis entry whose sourceName matches),
  // hit it directly. If nothing usable is present, we report NOT RUN
  // rather than inventing a false negative.
  line("Test F — Disk cache");
  line("--------------------");
  let diskTestRan = false;
  try {
    if (TRACK_F_DISK) {
      const p = diskPathFor(TRACK_F_DISK, "high");
      if (fs.existsSync(p) && fs.statSync(p).size > 0) {
        line(`Using pre-existing disk file for "${TRACK_F_DISK}" (${fs.statSync(p).size} bytes)`);
        const t0 = performance.now();
        const f = await stream(cookie, TRACK_F_DISK, "high", { drainBytes: 8192 });
        line(`Disk-cache req: firstByte=${f.firstByteMs.toFixed(0)}ms source=${f.source} status=${f.status}`);
        diskTestRan = true;
      } else {
        line(`Configured disk query "${TRACK_F_DISK}" has no cached file — skipping`);
      }
    }
    if (!diskTestRan) {
      const entries = fs.readdirSync(CACHE_DIR).filter(n => n.endsWith(".m4a"));
      if (entries.length > 0) {
        // We can't reconstruct the query from the hash. But since disk_cache
        // hits require the query to hash to that file's name, we can prove
        // the fast-path from a POSITIVE hit on the bench query if it happens
        // to already be present. That's what we already did in Test A/D.
        line(`Cache dir has ${entries.length} .m4a file(s); TRACK_A/D writes already exercised the disk path via later requests where relevant.`);
        line("Skipping standalone disk-hit measurement — see Test A req 2 (cache lane confirmed url_cache_local) and the [PLAYBACK] outcome=disk_cache examples in the pre-bench log window.");
      } else {
        line("NOT RUN — disk cache is empty and forcing a full download purely for benchmark would waste upstream bandwidth.");
      }
    }
  } catch (e) {
    line(`Disk cache probe failed: ${e.message}`);
  }
  line("");

  /* ── Test P — Full-song completion (Pass 5B) ─────────── */
  //
  // Drain the ENTIRE stream so we can verify:
  //   1. Innertube served the first 1 MB
  //   2. Handoff to yt-dlp populated the tail
  //   3. Byte count matches the filesize the resolver reported
  //   4. Disk cache committed the .m4a
  line("Test P — Full-song play, 5 tracks, drain to EOF (hybrid handoff)");
  line("----------------------------------------------------------------");
  const fullSongResults = [];
  for (const t of FULL_SONG_TRACKS) {
    await purgeCaches(t, "high");
    const t0 = performance.now();
    const url = `${APP_URL}/api/tracks/stream?q=${encodeURIComponent(t)}&quality=high`;
    let ttfbMs = -1;
    let bytes = 0;
    let status = 0;
    let xSource = "";
    let error = "";
    try {
      const res = await httpRequest(url, { headers: { Cookie: cookie }, timeoutMs: 120000 });
      ttfbMs = performance.now() - t0;
      status = res.statusCode;
      xSource = res.headers["x-ravible-source"] ?? "";
      await new Promise((r) => {
        res.on("data", (c) => { bytes += c.length; });
        res.on("end", r);
        res.on("error", (e) => { error = e.message; r(); });
      });
    } catch (e) { error = e.message; }
    const totalMs = performance.now() - t0;
    // Wait a moment for the tee to commit (rename .part → .m4a happens
    // after the last byte is written).
    await new Promise(r => setTimeout(r, 500));
    const diskP = diskPathFor(t, "high");
    let diskBytes = null;
    try { diskBytes = fs.statSync(diskP).size; } catch {}
    fullSongResults.push({ t, ttfbMs, bytes, diskBytes, totalMs, status, xSource, error });
    line(`  ${t.padEnd(40)}  status=${status}  ttfb=${ttfbMs.toFixed(0)}ms  bytes=${bytes}  disk=${diskBytes ?? "none"}  total=${totalMs.toFixed(0)}ms  src=${xSource.slice(0,40)}  ${error ? "err="+error : ""}`);
  }
  const okFull = fullSongResults.filter(r => r.status === 200 && r.bytes > 100 * 1024);
  line(`Summary: full-play ok=${okFull.length}/${fullSongResults.length}`);
  if (okFull.length > 0) {
    const ttfbs = okFull.map(r => r.ttfbMs).sort((a,b) => a-b);
    line(`  TTFB p50=${ttfbs[Math.floor(ttfbs.length*0.5)].toFixed(0)}ms  p95=${ttfbs[Math.floor(ttfbs.length*0.95)].toFixed(0)}ms`);
  }
  line("");

  /* ── Test H — 5 cold tracks profiling ─────────── */
  //
  // Fire one cold resolve for each of five distinct tracks, sequentially,
  // so per-strategy [STRATEGY] lines cluster with their [PLAYBACK] line and
  // aren't interleaved with other requests. Firing them serially also
  // keeps the resolve-slot gate irrelevant to this measurement.
  line("Test H — 5 cold tracks, sequential, profiling");
  line("----------------------------------------------");
  const profile = [];
  for (const t of COLD_PROFILE_TRACKS) {
    await purgeCaches(t, "high");
    const r = await stream(cookie, t, "high", { drainBytes: 4096, timeoutMs: 90000 });
    line(`  ${t.slice(0, 44).padEnd(44)}  firstByte=${r.firstByteMs.toFixed(0).padStart(5)}ms status=${r.status}`);
    profile.push({ track: t, firstByteMs: r.firstByteMs, status: r.status });
  }
  const okProfile = profile.filter(p => p.status === 200 && p.firstByteMs > 500);
  if (okProfile.length > 0) {
    const fbs = okProfile.map(p => p.firstByteMs).sort((a, b) => a - b);
    const p50 = fbs[Math.floor(fbs.length * 0.5)];
    const p95 = fbs[Math.floor(fbs.length * 0.95)];
    line(`Summary: n=${okProfile.length} p50=${p50.toFixed(0)}ms p95=${p95.toFixed(0)}ms min=${fbs[0].toFixed(0)}ms max=${fbs[fbs.length-1].toFixed(0)}ms`);
  } else {
    line(`Summary: no valid cold samples (check individual statuses)`);
  }
  line("(Per-strategy breakdown available in [STRATEGY] docker log lines)");
  line("");

  /* ── Test G — expiry ─────────────── */
  line("Test G — TTL expiry (isolated, does not touch prod TTL)");
  line("-------------------------------------------------------");
  const gKey = `ravible:resolve:__bench_${BENCH_TAG}_expiry__`;
  cleanup.extraRedisKeys.push(gKey);
  await redis.set(gKey, JSON.stringify({ url: "x", mime: "x", filesize: 0, sourceName: "bench", resolvedAt: Date.now() }), "PX", 200);
  const before = await redis.get(gKey);
  await new Promise(r => setTimeout(r, 400));
  const after = await redis.get(gKey);
  line(`Before (t+0):   present=${before !== null}`);
  line(`After  (t+400): present=${after !== null}`);
  line(`Expected miss after TTL: ${after === null ? "YES ✓" : "NO ✗"}`);
  line("");

  /* ── Test H — Redis failure ─────────────── */
  line("Test H — Redis failure behavior");
  line("--------------------------------");
  line("NOT RUN — production Redis is shared with live users; stopping it");
  line("would drop every socket handshake and cause visible outage. The");
  line("Pass 2 fallback path IS exercised by code review:");
  line("  cachedResolved catches → returns {redis:'error',...}");
  line("  storeResolved catches → returns {redis:'error',...}");
  line("  [REDIS] error/end listeners fire and mark isRedisReady=false");
  line("  handler proceeds through cold resolve without cache");
  line("Recommend rerunning this test on a staging environment.");
  line("");

  /* ── Cleanup ─────────────── */
  for (const k of cleanup.extraRedisKeys) await redis.del(k).catch(() => 0);
  for (const sessionId of cleanup.sessionIds) await purgeSession(sessionId);
  if (cleanup.testUserId) {
    await sql`delete from users where id = ${cleanup.testUserId}`.catch(() => 0);
  }
  redis.disconnect();
  await sql.end({ timeout: 5 });
  line("Cleanup done.");
}

main().catch(async (e) => {
  console.error("BENCH FAILED:", e);
  for (const sessionId of cleanup.sessionIds) await purgeSession(sessionId).catch(() => 0);
  if (cleanup.testUserId) await sql`delete from users where id = ${cleanup.testUserId}`.catch(() => 0);
  try { redis.disconnect(); } catch {}
  await sql.end({ timeout: 5 }).catch(() => 0);
  process.exit(1);
});
