/**
 * Innertube feasibility probe.
 *
 * Runs `youtubei.js` end-to-end against a small query list, timing each
 * phase (bootstrap, search, getBasicInfo, chooseFormat, decipher) and
 * reporting per-track outcomes. Nothing goes to the browser; nothing is
 * cached. This script exists ONLY to answer "is Innertube working on
 * this box, and if so, how fast is each phase?".
 *
 * Intended to be executed inside `modify-web` so it inherits the same
 * xray proxy and network as production:
 *
 *   docker exec modify-web sh -c "cd /app && node scripts/innertube-probe.mjs"
 */

import { performance } from "node:perf_hooks";
import * as YT from "youtubei.js";

const AUDIO_PROXY_URL = process.env.AUDIO_PROXY_URL || process.env.TANDEM_STREAM_PROXY_URL || "";

let dispatcher;
async function getDispatcher() {
  if (!AUDIO_PROXY_URL) return undefined;
  if (dispatcher === undefined) {
    const { ProxyAgent } = await import("undici");
    dispatcher = new ProxyAgent(AUDIO_PROXY_URL);
  }
  return { dispatcher };
}

async function timed(label, fn) {
  const t0 = performance.now();
  try {
    const value = await fn();
    return { label, ok: true, ms: performance.now() - t0, value };
  } catch (e) {
    return { label, ok: false, ms: performance.now() - t0, err: e };
  }
}

const QUERIES = [
  "Radiohead No Surprises",
  "Nine Inch Nails Hurt",
  "Grouper Alien Observer",
  "Nils Frahm Says",
  "Talk Talk After the Flood",
];

async function main() {
  console.log(`youtubei.js version: ${YT.default?.VERSION ?? "unknown"}`);
  console.log(`Proxy: ${AUDIO_PROXY_URL || "(direct)"}`);
  console.log("");

  const boot = await timed("bootstrap", () =>
    YT.Innertube.create({
      client_type: YT.ClientType.ANDROID,
      generate_session_locally: true,
      fetch: async (input, init) =>
        fetch(input, { ...init, ...(await getDispatcher()) }),
    }),
  );
  console.log(`bootstrap: ${boot.ok ? "ok" : "FAIL"} ${boot.ms.toFixed(0)}ms`);
  if (!boot.ok) {
    console.error(boot.err);
    process.exit(1);
  }
  const yt = boot.value;
  console.log("");

  for (const q of QUERIES) {
    console.log(`--- ${q}`);
    const search = await timed("search", () => yt.search(q, { type: "video" }));
    if (!search.ok) {
      console.log(`  search: FAIL ${search.ms.toFixed(0)}ms: ${search.err?.message ?? "?"}`);
      continue;
    }
    // Discover any video-like field the search returned. `.videos` is what
    // 17.2.0's shape used; newer versions may have moved it.
    const list =
      search.value.videos ??
      search.value.results ??
      search.value.contents ??
      [];
    const first = list.find((v) => v?.id) ?? list[0];
    if (!first?.id) {
      console.log(`  search: ok ${search.ms.toFixed(0)}ms  but zero video ids — parser mismatch`);
      // Dump keys of the first entry so we can see what CHANGED
      console.log(`  first entry keys: ${JSON.stringify(Object.keys(list[0] ?? {}))}`);
      continue;
    }
    console.log(`  search: ok ${search.ms.toFixed(0)}ms  videoId=${first.id}`);
    const info = await timed("getBasicInfo", () => yt.getBasicInfo(first.id));
    if (!info.ok) {
      console.log(`  getBasicInfo: FAIL ${info.ms.toFixed(0)}ms: ${info.err?.message}`);
      continue;
    }
    console.log(`  getBasicInfo: ok ${info.ms.toFixed(0)}ms`);
    const chose = await timed("chooseFormat", async () => {
      const format = info.value.chooseFormat({ type: "audio", quality: "best", format: "any" });
      return format;
    });
    if (!chose.ok) {
      console.log(`  chooseFormat: FAIL ${chose.ms.toFixed(0)}ms: ${chose.err?.message}`);
      continue;
    }
    console.log(`  chooseFormat: ok ${chose.ms.toFixed(0)}ms  mime=${chose.value.mime_type}`);
    const decode = await timed("decipher", async () => chose.value.decipher(yt.session.player));
    if (!decode.ok) {
      console.log(`  decipher: FAIL ${decode.ms.toFixed(0)}ms: ${decode.err?.message}`);
      continue;
    }
    const url = decode.value;
    console.log(`  decipher: ok ${decode.ms.toFixed(0)}ms  url_len=${url?.length ?? 0}`);
    // Confirm the URL is actually reachable — this is the same probe the route
    // does, so we know if a "successful" Innertube resolve produces something
    // playable on this network.
    const probe = await timed("probe", async () =>
      fetch(url, { headers: { Range: "bytes=0-0" }, signal: AbortSignal.timeout(4000), ...(await getDispatcher()) }),
    );
    if (!probe.ok) {
      console.log(`  probe: FAIL ${probe.ms.toFixed(0)}ms: ${probe.err?.message}`);
      continue;
    }
    console.log(`  probe: status=${probe.value.status} ${probe.ms.toFixed(0)}ms`);
    await probe.value.body?.cancel();
  }
}

main().catch((e) => { console.error(e); process.exit(2); });
