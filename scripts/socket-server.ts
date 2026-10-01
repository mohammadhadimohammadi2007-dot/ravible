/**
 * Standalone Socket.IO server for the room-listening real-time layer.
 *
 * We run this as a separate process from `next dev` because Next.js's custom
 * server pattern uses AsyncLocalStorage in a way that isn't compatible with
 * `tsx --env-file` module loading. Running the socket layer on its own port
 * keeps Next dev on 3000 unchanged and gives us a clean separation.
 *
 * Dev:  `npm run socket`       → listens on http://localhost:3001
 *        `npm run dev`          → listens on http://localhost:3000 (as before)
 *
 * The browser connects to the socket URL via `NEXT_PUBLIC_SOCKET_URL`
 * (defaults to same origin's port 3001 in dev).
 */
import { createServer } from "node:http";
import { env } from "@/lib/env";
import { attachSocketServer } from "@/lib/socket/server";
import { startRetentionScheduler } from "@/lib/retention-scheduler";
import { startReleasePoller } from "@/lib/release-poller";

const PORT = Number(process.env.SOCKET_PORT || 3001);

async function main() {
  const httpServer = createServer((req, res) => {
    if (req.url === "/health") {
      res.statusCode = 200;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ ok: true, port: PORT }));
      return;
    }
    res.statusCode = 404;
    res.end("not_found");
  });

  await attachSocketServer(httpServer);

  // The socket process is always up, so it's the natural host for the
  // in-app retention sweeps (audit log, DMs, notifications). Adding a
  // separate cron container would work too, but this keeps the deploy
  // to a single always-on process. See lib/retention-scheduler.ts.
  startRetentionScheduler();

  // Background "new release" poller — checks followed artists on iTunes and
  // writes release notifications. Paced/capped so the VPS proxy is never
  // hammered. See lib/release-poller.ts.
  startReleasePoller();

  httpServer.listen(PORT, () => {
    // eslint-disable-next-line no-console
    console.log(`◉ Socket server ready on http://localhost:${PORT} (allowing ${env.APP_URL})`);
  });
}

main().catch((err) => {
  console.error("Fatal socket-server error:", err);
  process.exit(1);
});
