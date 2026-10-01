import "server-only";
import { clientIp } from "@/lib/http";

/**
 * Audience region for content tailoring. Kept intentionally coarse — the
 * home page only needs to know "is this a Persian-audience visitor or an
 * international one" to pick which song / artist suggestion pool to show.
 *
 *   "ir"   → Iran / Persian audience (Persian pools)
 *   "tr"   → Turkey / Turkish audience (Turkish pools)
 *   "intl" → everyone else (international / English pools)
 */
export type Region = "ir" | "tr" | "intl";

/**
 * Country detection layers, in priority order:
 *
 *   1. An explicit country header set by the edge. If we later enable
 *      nginx's geoip2 module it sets `X-Country`; a CDN might set
 *      `CF-IPCountry`. Either is trusted first — it's the cheapest and
 *      most accurate signal when present.
 *   2. An in-process MaxMind lookup on the real client IP (recovered by
 *      `clientIp`, which already unwraps the CDN → nginx chain). This is
 *      fully offline — no outbound request, which matters on the Iranian
 *      VPS where most GeoIP web APIs are blocked. It only runs if the
 *      `maxmind` package is installed AND the `.mmdb` file is present at
 *      `GEOIP_DB_PATH`; otherwise it's skipped silently.
 *   3. `Accept-Language` — a `fa` / `fa-IR` browser is treated as Persian
 *      audience. This is the zero-infra fallback, and for music taste it's
 *      arguably the strongest signal of all: a Persian speaker abroad
 *      still wants Persian suggestions.
 *
 * Anything unresolved falls through to "intl".
 */

// Lazily-opened reader, cached for the life of the process. `null` means
// "tried and unavailable" so we don't re-attempt the import/open on every
// request.
type CountryReader = { get: (ip: string) => { country?: { iso_code?: string } } | null };
let mmdbReader: CountryReader | null = null;
let mmdbTried = false;

async function countryFromIp(ip: string): Promise<string | null> {
  if (!ip || ip === "0.0.0.0") return null;
  if (!mmdbTried) {
    mmdbTried = true;
    const path =
      process.env.GEOIP_DB_PATH || "/data/geoip/GeoLite2-Country.mmdb";
    try {
      // Dynamic import so a missing dependency / file never breaks the
      // build or the request — GeoIP is an enhancement, not a requirement.
      const mod = (await import("maxmind")) as unknown as {
        open: (p: string) => Promise<CountryReader>;
        default?: { open: (p: string) => Promise<CountryReader> };
      };
      const opener = mod.open ?? mod.default?.open;
      mmdbReader = opener ? await opener(path) : null;
    } catch {
      mmdbReader = null;
    }
  }
  if (!mmdbReader) return null;
  try {
    return mmdbReader.get(ip)?.country?.iso_code ?? null;
  } catch {
    return null;
  }
}

export async function detectRegion(headers: Headers): Promise<Region> {
  // 1. Edge-provided country header.
  const hdr = (
    headers.get("x-country") ||
    headers.get("cf-ipcountry") ||
    ""
  )
    .trim()
    .toUpperCase();
  let country: string | null = hdr && hdr !== "XX" && hdr.length === 2 ? hdr : null;

  // 2. Offline MaxMind lookup on the real client IP.
  if (!country) {
    // clientIp only reads `req.headers`, so a bare {headers} object is enough.
    const ip = clientIp({ headers } as unknown as Request);
    country = await countryFromIp(ip);
  }

  if (country === "IR") return "ir";
  if (country === "TR") return "tr";
  if (country) return "intl"; // a known, non-Iran/Turkey country — trust it

  // 3. Accept-Language fallback. A `fa`/`fa-IR` browser is Persian audience,
  //    a `tr`/`tr-TR` browser is Turkish — for music taste the UI language is
  //    a strong signal even for a listener abroad.
  const al = (headers.get("accept-language") || "").toLowerCase();
  if (/(^|[,\s])fa\b|fa-ir|persian|farsi/.test(al)) return "ir";
  if (/(^|[,\s])tr\b|tr-tr|turkish/.test(al)) return "tr";

  return "intl";
}
