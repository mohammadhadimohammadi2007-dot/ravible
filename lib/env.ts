import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  APP_URL: z.string().url().default("http://localhost:3000"),
  PORT: z.coerce.number().default(3000),

  SESSION_SECRET: z.string().min(32, "SESSION_SECRET must be ≥32 chars"),

  DATABASE_URL: z.string().url().startsWith("postgres"),

  REDIS_URL: z.string().url().optional(),

  // Alpha capacity — reject registration past this. Existing users keep working.
  MAX_USERS: z.coerce.number().int().min(1).default(100),

  // Trust `CF-Connecting-IP` from Cloudflare (only enable if truly behind CF).
  TRUST_CLOUDFLARE: z
    .string()
    .default("false")
    .transform((v) => v === "true"),

  // Comma-separated CIDR-less IPs that may set `X-Forwarded-For`. Empty means
  // no proxies trusted → the socket peer IP is used instead.
  TRUSTED_PROXY_IPS: z
    .string()
    .default("")
    .transform((v) =>
      v
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    ),

  LAVALINK_URL: z.string().url().optional(),
  LAVALINK_PASSWORD: z.string().optional(),
  LAVALINK_SEARCH_PREFIX: z.string().default("ytsearch"),

  // Spotify Web API — client-credentials flow. Only needed for playlist
  // import; leave unset and the import endpoint returns 501. Get creds at
  // https://developer.spotify.com/dashboard.
  SPOTIFY_CLIENT_ID: z.string().optional(),
  SPOTIFY_CLIENT_SECRET: z.string().optional(),

  // Google OAuth — client-side credentials from Google Cloud Console
  // (Web application client). Both empty = the "Continue with Google" button
  // stays hidden and the routes return 501, so a broken/missing configuration
  // never blocks signup with email.
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),

  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().optional(),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  SMTP_FROM: z.string().default("Ravible <no-reply@ravible.local>"),

  AUDIO_BRIDGE_ENABLED: z
    .string()
    .default("true")
    .transform((v) => v === "true"),

  // HTTP proxy through which the audio bridge fetches YouTube. In prod on the
  // Iran server this points at the sidecar Xray container that tunnels to the
  // offshore gateway (`http://xray-client:10809`). Empty = direct connection.
  // Preprocess to `undefined` when unset — Zod's `.url()` rejects the empty
  // string that dotenv gives us for `AUDIO_PROXY_URL=` with no value.
  AUDIO_PROXY_URL: z.preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
    z.string().url().optional(),
  ),

  // Where cached audio files live on disk. In compose this is a bind-mount so
  // the cache survives container rebuilds. Must be writable by the app user.
  AUDIO_CACHE_DIR: z.string().default("/data/audio-cache"),

  // Soft cap in GB for the on-disk cache. Sweep evicts oldest files (by atime)
  // when total exceeds this. 20 GB fits ~5000 typical songs at 128kbps.
  AUDIO_CACHE_MAX_GB: z.coerce.number().positive().default(20),

  // How often the eviction sweep runs (minutes).
  AUDIO_CACHE_SWEEP_MIN: z.coerce.number().positive().default(15),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  console.error("❌ Invalid environment:", parsed.error.flatten().fieldErrors);
  throw new Error("Environment validation failed. Copy .env.example → .env.local");
}
export const env = parsed.data;

export const isDev = env.NODE_ENV === "development";
export const isProd = env.NODE_ENV === "production";
