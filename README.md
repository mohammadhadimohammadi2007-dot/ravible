# Ravible

Ravible is a social music application that brings music discovery and synchronized listening rooms into a shared experience. It combines a Next.js web application, a Windows desktop client, and a Socket.IO service for real-time room state.

## Project highlights

- Synchronized listening rooms with host controls, shared queues, and chat.
- Music and podcast discovery, personal playlists, and playback resume.
- A Windows client that resolves supported music directly on the listener's device.
- PostgreSQL for application data and Redis for real-time coordination and rate limiting.

## Playback policy

Full-length on-demand music uses the official [Audius API](https://docs.audius.co/api/). Ravible matches track and artist information, checks duration when available, and selects eligible tracks that Audius marks as streamable. Playback is unavailable when there is no eligible match. The Windows client offers downloads only for tracks Audius marks as downloadable without access conditions.

Radio uses the stations' published streams. Podcasts use publisher-provided audio. Catalog metadata can describe tracks that are unavailable for full playback.

## Local development

Prerequisites include Node.js 20, npm, Docker, and Docker Compose.

```bash
docker compose up -d postgres redis
cp .env.example .env.local
npm ci
npm run db:push
npm run dev
```

Set `SESSION_SECRET` and the database and Redis connection values in `.env.local` before starting. Start the real-time service in a second terminal with `npm run dev:socket`. The app uses `http://localhost:3000` by default. See the [Windows build guide](ravible-windows/README.md) for desktop packaging.
