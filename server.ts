/**
 * Custom Next.js server so we can mount Socket.IO on the same HTTP server.
 * Started via `npm run dev` and `npm run start`.
 */
// Env is loaded via `tsx --env-file=.env.local` in package.json scripts.
import { createServer } from "node:http";
import next from "next";
import { parse } from "node:url";
import { env } from "./lib/env";
import { attachSocketServer } from "./lib/socket/server";

const dev = env.NODE_ENV !== "production";
const app = next({ dev, hostname: "0.0.0.0", port: env.PORT });
const handle = app.getRequestHandler();

async function main() {
  await app.prepare();

  const server = createServer((req, res) => {
    // Reject requests with excessively long URLs (cheap DoS defence).
    if ((req.url ?? "").length > 4096) {
      res.statusCode = 414;
      res.end("URI Too Long");
      return;
    }
    const parsedUrl = parse(req.url ?? "/", true);
    handle(req, res, parsedUrl);
  });

  await attachSocketServer(server);

  server.listen(env.PORT, () => {
    const proto = env.APP_URL.startsWith("https") ? "https" : "http";
    // eslint-disable-next-line no-console
    console.log(`▲ Ravible ready on ${proto}://localhost:${env.PORT}`);
  });
}

main().catch((err) => {
  console.error("Fatal server error:", err);
  process.exit(1);
});
