import { proxyJson } from "@/lib/proxy-fetch";

type ProviderResult = Record<string, unknown>;
const TTL_MS = 60_000;
const MAX_CACHE_ENTRIES = 256;
const MAX_ACTIVE = 6;
const MAX_WAITING = 24;
const MAX_QUEUE_WAIT_MS = 1500;

function createGate(maxActive: number, maxWaiting: number, maxWaitMs: number) {
  const waiting: Array<() => void> = [];
  let active = 0;
  return function schedule<T>(load: () => Promise<T | null>): Promise<T | null> {
    if (active >= maxActive && waiting.length >= maxWaiting) return Promise.resolve(null);
    return new Promise(resolve => {
      let deadline: ReturnType<typeof setTimeout> | undefined;
      const run = () => {
        clearTimeout(deadline);
        active++;
        void Promise.resolve().then(load).then(resolve, () => resolve(null)).finally(() => {
          active--;
          waiting.shift()?.();
        });
      };
      if (active < maxActive) {
        run();
      } else {
        waiting.push(run);
        deadline = setTimeout(() => {
          const index = waiting.indexOf(run);
          if (index >= 0) waiting.splice(index, 1);
          resolve(null);
        }, maxWaitMs);
      }
    });
  };
}

type SearchWork = {
  cache: Map<string, { value: ProviderResult; expires: number }>;
  inFlight: Map<string, Promise<ProviderResult | null>>;
  scheduleRemote: ReturnType<typeof createGate>;
  scheduleSongs: ReturnType<typeof createGate>;
  scheduleDatabase: ReturnType<typeof createGate>;
};

const state = globalThis as typeof globalThis & { ravibleSearchWork?: SearchWork };
const workState = state.ravibleSearchWork ??= {
  cache: new Map(),
  inFlight: new Map(),
  scheduleRemote: createGate(MAX_ACTIVE, MAX_WAITING, MAX_QUEUE_WAIT_MS),
  scheduleSongs: createGate(4, 12, 3000),
  scheduleDatabase: createGate(6, 24, 500),
};
const { cache, inFlight, scheduleRemote, scheduleDatabase } = workState;
const scheduleSongs = workState.scheduleSongs ??= createGate(4, 12, 3000);

async function fetchCatalogue<T extends ProviderResult>(url: URL): Promise<T | null> {
  if (url.hostname !== "itunes.apple.com") return proxyJson<T>(url.href, { timeoutMs: 3500 });
  try {
    const response = await fetch(url, {
      cache: "no-store",
      signal: AbortSignal.timeout(3500),
      headers: { Accept: "application/json", "User-Agent": "RavibleMusic/1.0" },
    });
    if (response.ok) return await response.json() as T;
  } catch {
    // The local catalogue and other providers can still answer.
  }
  return null;
}

/** Cache only public upstream catalogue data. Never retain failed or skipped requests. */
export async function searchProvider<T extends ProviderResult>(url: URL): Promise<T | null> {
  const key = url.href;
  const cached = cache.get(key);
  if (cached && cached.expires > Date.now()) return cached.value as T;
  cache.delete(key);
  const pending = inFlight.get(key);
  if (pending) return (await pending) as T | null;
  const schedule = url.searchParams.get("entity") === "song" || url.hostname === "api.deezer.com"
    ? scheduleSongs
    : scheduleRemote;
  const work = schedule(() => fetchCatalogue<T>(url))
    .then(value => {
      if (value) {
        if (cache.size >= MAX_CACHE_ENTRIES) {
          const oldest = cache.keys().next().value;
          if (oldest) cache.delete(oldest);
        }
        cache.set(key, { value, expires: Date.now() + TTL_MS });
      }
      return value;
    })
    .finally(() => inFlight.delete(key));
  inFlight.set(key, work);
  return work;
}

/** Keep search from filling the process's shared PostgreSQL pool. */
export async function searchDatabase<T>(load: () => Promise<T>, fallback: T): Promise<T> {
  return (await scheduleDatabase(load)) ?? fallback;
}
