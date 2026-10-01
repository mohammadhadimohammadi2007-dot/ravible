# Ravible

Same room. Same song. Same second.

Ravible is a social listening app. Public rooms, live chat, a shared queue, and playback that stays in sync down to the second. This repo is a Next.js 15 app with a self-contained backend: PostgreSQL, Redis, Socket.IO, and a Lavalink audio node with a browser bridge.

## Stack

- **Frontend** — Next.js 15 (App Router), React 19, Tailwind CSS, Framer Motion, Radix UI, Zustand.
- **API** — Next.js Route Handlers + a custom `server.ts` that mounts Socket.IO on the same HTTP server.
- **Auth** — Email + password, Argon2id hashing (`@node-rs/argon2`), iron-session cookies, CSRF synchronizer tokens, sliding-window rate limits, audit log, account lock after 6 failed attempts.
- **DB** — PostgreSQL 16 + Drizzle ORM (TypeScript-native, no runtime engine).
- **Real-time** — Socket.IO with Redis pub/sub adapter (horizontal scaling).
- **Audio** — Lavalink v4 for search + track resolution. A Node.js bridge streams the resolved source (currently YouTube via `@distube/ytdl-core`) directly into the browser `<audio>` element, so playback works without Discord.

## Requirements

- Node.js 20+
- Docker + Docker Compose (or your own Postgres/Redis/Lavalink)

## Quick start

```bash
# 1. Bring up Postgres, Redis, Lavalink
docker compose up -d

# 2. Copy the env template and edit the secrets
cp .env.example .env.local
# Generate a strong SESSION_SECRET:
#   node -e "console.log(require('crypto').randomBytes(48).toString('base64'))"

# 3. Install deps
npm install

# 4. Apply the schema
npm run db:push

# 5. Seed a demo user + tracks + rooms
npm run db:seed

# 6. Start the app (custom server for Socket.IO)
npm run dev
```

Then open http://localhost:3000. Log in with the seed account:

- Email: `ada@ravible.local`
- Password: `RavibleDemo!2026`

Sign-up emails print to the server console when SMTP is not configured — the console is where you'll find the verification link in dev.

## What lives where

```
app/
  (app)/           ← authed / shell routes: /, /search, /rooms, /library/*
  (auth)/          ← /sign-in, /sign-up, /verify, /reset
  api/
    auth/          ← register, login, logout, session, csrf, reset, verify-email
    rooms/         ← list, create, single (queue/chat/playback move via sockets)
    songs/         ← search (Lavalink + local DB fallback)
    audio/         ← the ytdl bridge — GET /api/audio/stream/[trackId]
lib/
  auth/            ← password, session, tokens, mailer, csrf, user service, rate-limit
  db/              ← Drizzle schema + connection
  socket/          ← events, server handlers, client hook
  audio-bridge.ts  ← Node stream generator for real audio playback
  lavalink.ts      ← Lavalink v4 REST client + DB cache
  redis.ts         ← ioredis singleton
  env.ts           ← Zod-validated env
  http.ts, audit.ts, validation.ts
components/        ← UI (glass, wave-ribbon, room view, mini-player, auth engine)
middleware.ts      ← CSP + security headers + protected/auth redirects
server.ts          ← custom Next.js entry that mounts Socket.IO
docker-compose.yml
infra/lavalink/application.yml
scripts/seed.ts
drizzle.config.ts
```

## Security posture

Server-side:

- Argon2id password hashing (OWASP 2024 params: 19 MiB memory, t=2, p=1).
- iron-session cookies: `httpOnly`, `sameSite=lax`, `secure` in production, 30-day TTL, encrypted with `SESSION_SECRET`. Session rows in DB let us revoke on password reset.
- CSRF: synchronizer token via `x-csrf-token` header on every state-changing request. Verified with `timingSafeEqual`.
- Rate limits (per IP + per user): login, register, email resend, password reset, chat, search — all sliding-window over Redis, falls back to in-memory in dev.
- Account lock: 6 failed login attempts → 15-minute lock.
- Password reset: single-use tokens, SHA-256 stored, 30-minute TTL, all sessions revoked on completion.
- Email verification: single-use, 24-hour TTL. Auto-sign-in is disabled until verified.
- User enumeration: password reset always returns 200.
- Audit log: every auth event, room creation/deletion, moderation action, with IP + user agent.
- SQL injection: Drizzle parameterises everything. No template SQL in the app.
- Middleware guards protected routes and adds strict headers:
  - `Content-Security-Policy` (script-src excludes `unsafe-eval` in prod)
  - `X-Content-Type-Options: nosniff`
  - `X-Frame-Options: DENY`
  - `Referrer-Policy: strict-origin-when-cross-origin`
  - `Permissions-Policy` (camera=(), microphone=(self))
  - `Strict-Transport-Security` (production only, 2y + preload)
  - `Cross-Origin-Opener-Policy: same-origin`
- Zod validates every request body.
- Long URLs (>4KB) rejected at the HTTP layer as a cheap DoS defence.
- Socket.IO handshake verifies the same iron-session cookie and confirms the DB session hasn't been revoked before allowing WS traffic.

Client-side:

- CSRF token fetched on first API call and reused from memory.
- Session cookie is `HttpOnly` — never accessible from JS.
- `localStorage` only holds volume + last-track — never credentials or tokens.
- All external image domains are allowlisted in `next.config.ts`.

## Lavalink notes

Lavalink is a JVM audio node built for Discord bots. Its native audio path
(Opus/UDP → Discord voice endpoint) is not usable in a browser. Ravible uses
Lavalink for two things:

1. Search resolution (`/v4/loadtracks` — YouTube, SoundCloud, Bandcamp, Twitch, Vimeo).
2. Track metadata caching (artwork, duration, ISRC).

Playback in the browser goes through the audio bridge at
`/api/audio/stream/[trackId]`. This bridge takes the resolved source URI and
re-fetches the audio via a browser-friendly method — for YouTube that's
`@distube/ytdl-core`, which grabs the direct audio stream from YouTube's
own player.

### YouTube ToS

YouTube's ToS prohibit "downloading" via unofficial clients. Personal or
small-group use of ytdl bridges is grey but usually tolerated; a public
commercial product is not. Toggle the bridge off via
`AUDIO_BRIDGE_ENABLED=false` if you want to ship a public build and switch
to previews-only (iTunes / Deezer 30-second clips).

### Lavalink config

The bundled `infra/lavalink/application.yml` enables the YouTube plugin and
LavaSrc. If you want Spotify metadata (recommended for a public product),
add your Spotify Client ID / Secret to `application.yml` under
`plugins.lavasrc.sources.spotify`.

## Real-time contract

Client → server events:

- `room:join(roomId, ack)` — creates a `roomMembers` row, joins the socket to the room, snapshot pushed back.
- `room:leave(roomId)`
- `chat:send(roomId, body, kind)` — rate-limited (40/min per user).
- `voice:toggle(roomId, inVoice, micMuted)`
- `playback:seek | toggle | next` — host-only, verified server-side.
- `queue:add | approve | remove`

Server → client:

- `room:snapshot` — full state on join.
- `room:presence` — members changed.
- `chat:message` — new chat entry.
- `queue:updated` — queue mutated.
- `playback:tick` — playback state changed (host action or auto-advance).
- `toast` / `error`

Every event that mutates state:

1. Verifies the socket has an authenticated `userId`.
2. Verifies the DB session row is still active.
3. Re-checks host permission before host-only actions.

## Scaling notes

- **Postgres**: connection pool capped at 10 per process (`postgres.js`). Bump for higher concurrency.
- **Redis** enables horizontal scaling of Socket.IO. Without it, only single-instance.
- **Audio bridge** streams are heavy — consider putting the `/api/audio/*` routes on a dedicated node process behind the load balancer.
- **Lavalink** node is stateless; you can run multiple and shard by room ID.

## Deployment

Not tied to any provider. Recommended layout:

- One VPS (or Fly.io / Railway VM) running Node + Postgres + Redis + Lavalink via `docker compose`. Suitable up to a few thousand simultaneous listeners.
- For scale: separate Postgres (Neon or self-hosted), Redis (Upstash or self-hosted), Lavalink cluster, and the Node app across multiple instances behind a load balancer with sticky sessions for the Socket.IO polling fallback.

## Scripts

```bash
npm run dev        # custom server (Next + Socket.IO)
npm run dev:next   # plain next dev (no sockets — for pure UI work)
npm run build
npm run start
npm run lint
npm run db:generate   # SQL migrations from schema.ts
npm run db:push       # apply schema to configured DB (dev-friendly)
npm run db:studio     # Drizzle Studio
npm run db:seed       # demo user + rooms + tracks
npm run docker:up     # docker compose up
npm run docker:down
```

## What's still on the punch list

- Frontend for real-time in room detail (currently uses local state; sockets are wired but not yet consumed by the RoomView component).
- MFA (TOTP) — DB columns exist, endpoints and enroll UI are not yet.
- Admin dashboard for moderation / audit review.
- Automated tests (Vitest + Playwright).
- Prometheus metrics endpoint.
