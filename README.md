# Ravible

Same room. Same song. Same second.

Ravible is a full social music platform, not a toy player: real YouTube-backed
playback with sub-2-second cold start, synced listening rooms, DMs with rich
messages, a radio mode, podcasts, curated vibes/collections, playlist import,
recommendations, and a Telegram companion bot — all behind one Next.js app
with its own Postgres/Redis/Socket.IO backend. It runs in production at
**calixam.ir**, serving from Iran over an offshore proxy tunnel since direct
YouTube access is blocked from Iranian IPs.

## What it does

- **Playback** — `/api/tracks/stream` resolves a title+artist query through a
  multi-strategy ladder (Innertube search → yt-dlp fallback chain → Audius →
  SoundCloud) and streams audio straight into the browser. A hybrid path
  stitches an Innertube first-chunk (near-instant first byte) to a yt-dlp tail
  as one continuous response, so cold start is ~1–2s instead of the 5–9s a
  plain yt-dlp resolve takes. Full Range/206 support, disk + Redis caching,
  single-flight de-duplication, and a never-truncate retry loop so a flaky
  upstream never kills a song early.
- **Endless radio** — the queue auto-refills from `recommendForTrack()` so
  playback never runs dry; 4 built-in Icecast stations (laut.fm, SomaFM) play
  with zero YouTube involvement.
- **Rooms** — public listening rooms with host-controlled playback, a shared
  queue, live chat, and presence, all over Socket.IO with a Redis adapter for
  horizontal scaling.
- **Chat / DMs** — a full inbox UI (`/people`) with rich message types (shared
  tracks, images, replies, edits, pins), per-device delete-for-me, mutual
  delete-for-everyone, and blocking.
- **Social** — profiles with banners, followers, mutual-friends, a
  notifications center (desktop popover + mobile page) unifying follows, DMs,
  and release alerts.
- **Discovery** — search with language/mood/year/country filters (iTunes +
  Deezer backed), curated vibes and collections, artist pages, and a
  recommendations engine for "more like this."
- **Library** — liked songs, playlists (with Spotify playlist import), saved
  artists, playback resume across sessions.
- **Auth** — email+password (Argon2id) or Google OAuth (PKCE), email
  verification, password reset, CSRF-protected sessions, audit log.
- **Telegram bot** — a companion bot (`grammy`) for account linking and
  streaming tracks through Telegram.

## Stack

- **Frontend** — Next.js 15 (App Router), React 19, Tailwind CSS, Framer
  Motion, Radix UI, Zustand.
- **API** — Next.js Route Handlers + a custom `server.ts` that mounts
  Socket.IO on the same HTTP server.
- **DB** — PostgreSQL 16 + Drizzle ORM.
- **Real-time** — Socket.IO with a Redis pub/sub adapter.
- **Audio resolution** — `youtubei.js` (Innertube) as the fast path, `yt-dlp`
  as the fallback ladder, Audius and SoundCloud as last resorts. No Lavalink —
  resolution and streaming are both done directly in the Node process.
- **Auth** — `iron-session` cookies, `@node-rs/argon2`, Google OAuth, CSRF
  synchronizer tokens, Redis-backed sliding-window rate limits.
- **Ops** — Docker Compose stack (web, socket, Postgres, Redis, nginx, an
  xray sidecar for the proxy tunnel, a Gradle-based `ytresolver` helper).

## Requirements

- Node.js 20+
- Docker + Docker Compose (or your own Postgres/Redis)
- `yt-dlp` and `deno` available in the runtime environment (used by the
  audio resolution ladder — see the Dockerfile)

## Quick start

```bash
# 1. Bring up Postgres + Redis
docker compose up -d

# 2. Copy the env template and fill in real values
cp .env.example .env.local
# Generate a strong SESSION_SECRET:
#   node -e "console.log(require('crypto').randomBytes(48).toString('base64'))"

# 3. Install deps
npm install

# 4. Apply the schema
npm run db:push

# 5. Seed a demo user + tracks + rooms
npm run db:seed

# 6. Start the app (custom server for Socket.IO) and, in a second terminal,
#    the standalone socket process used in production
npm run dev
npm run dev:socket
```

Then open http://localhost:3000. Sign-up emails print to the server console
when SMTP isn't configured.

## What lives where

```
app/
  (app)/            ← authed shell routes: /, /search, /rooms, /people (chat),
                       /library, /playlists, /radio, /podcasts, /vibes,
                       /collections, /artists, /albums, /cafes, /notifications,
                       /profile, /settings
  (auth)/           ← /sign-in, /sign-up, /verify, /reset
  api/
    auth/           ← register, login, logout, session, csrf, Google OAuth,
                       Telegram WebApp auth, verify/reset
    tracks/         ← stream (the real playback endpoint), preview, report
    rooms/, dm/, people/, notifications/  ← realtime-adjacent REST endpoints
    search/, recommendations/, artists/, albums/, collections/, vibes/,
    playlists/, podcasts/, radio/, lyrics/  ← discovery + content endpoints
lib/
  auth/             ← password, session, tokens, mailer, csrf, user service
  db/               ← Drizzle schema + connection
  socket/           ← events, server handlers, client hook
  yt-innertube-player.ts, yt-music-search.ts  ← Innertube resolution
  recommend.ts      ← Deezer/iTunes-backed recommendations
  redis.ts, env.ts (Zod-validated), audit.ts, validation.ts
components/         ← UI (player, room view, chat, now-playing, queue, auth)
middleware.ts       ← CSP + security headers + protected/auth redirects
server.ts           ← custom Next.js entry that mounts Socket.IO
scripts/            ← seed, backfills, telegram bot, socket server, proxy
                       health check, cookie export for yt-dlp
infra/
  nginx/            ← reverse proxy + rate limiting config
  xray/             ← offshore proxy tunnel templates (real values stay on
                       the server, never in this repo)
  lavalink/         ← legacy config, kept for reference; not on the hot path
drizzle/            ← SQL migrations
```

## Security posture

- Argon2id password hashing (OWASP 2024 params).
- `iron-session` cookies: `httpOnly`, `sameSite=lax`, `secure` in production,
  encrypted with `SESSION_SECRET`; sessions are rows in the DB so they can be
  revoked on password reset or logout.
- CSRF synchronizer token verified with `timingSafeEqual` on every
  state-changing request; the client refetches and retries once on a stale
  token instead of surfacing a hard failure.
- Redis-backed sliding-window rate limits per IP + per user on login,
  register, password reset, chat, and search.
- Account lock after repeated failed logins; password reset always returns
  200 to avoid user enumeration.
- Audit log for auth events, moderation actions, and room lifecycle.
- Drizzle parameterises every query — no raw SQL string interpolation.
- Strict security headers from `middleware.ts` (CSP, HSTS, frame-ancestors,
  nosniff, permissions-policy).
- Socket.IO handshake re-verifies the session cookie and DB session state
  before allowing any realtime traffic.

## Deployment

Runs today as a Docker Compose stack (`docker-compose.prod.yml`) behind
nginx, fronted by a CDN, with an `xray` sidecar tunneling YouTube traffic
through an offshore gateway (the production VPS is in a region where direct
YouTube access is blocked). `.env.production` holds every credential;
nothing server-specific is committed here — `infra/xray/*.json` in this repo
are templates with `REPLACE_WITH_*` placeholders, not the live configs.

## Scripts

```bash
npm run dev            # custom server (Next + Socket.IO)
npm run dev:socket      # standalone socket process (matches production)
npm run build
npm run start
npm run lint
npm run db:generate     # SQL migrations from schema.ts
npm run db:push         # apply schema to configured DB (dev-friendly)
npm run db:studio       # Drizzle Studio
npm run db:seed         # demo user + rooms + tracks
npm run artists:refresh # backfill artist metadata
npm run match:backfill  # backfill track-match cache
npm run lyrics:backfill # backfill synced lyrics
npm run docker:up / docker:down
```
