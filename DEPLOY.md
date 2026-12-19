# Deploying Ravible

Configure production environment variables for the application URL, session secret, database, Redis, and optional SMTP. Store them in an untracked `.env.production` file. See `.env.example` for names and placeholder values.

Use a Docker Compose deployment with PostgreSQL, Redis, the Next.js web service, and the Socket.IO service. Place the application behind an HTTPS reverse proxy that supports WebSocket upgrades. Initialize the schema with `npm run db:push` on a new database. For an existing installation, review and back up the database before applying schema changes.

Full-length tracks use the public Audius API. The web service needs outbound HTTPS access to Audius for track lookup. Clients connect directly to provider media URLs. The base app can run with only the web, socket, PostgreSQL, and Redis services. Configure Lavalink only when using SoundCloud playlist metadata import. Telegram bot configuration is separate from music playback.

Check `/api/health` and `/api/ready` after deployment. Test sign-in, a full-length Audius track, an unavailable track, and a shared listening room. For Windows builds, see the [desktop build guide](ravible-windows/README.md).
