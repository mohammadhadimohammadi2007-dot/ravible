import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { redis } from "@/lib/redis";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

let databaseProbe: Promise<boolean> | undefined;

function checkDatabase() {
  databaseProbe ??= db.execute(sql`SELECT 1`).then(
    () => true,
    () => false,
  ).finally(() => { databaseProbe = undefined; });
  return databaseProbe;
}

export async function GET() {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const database = await Promise.race([
    checkDatabase(),
    new Promise<boolean>((resolve) => { timeout = setTimeout(() => resolve(false), 1500); }),
  ]).finally(() => clearTimeout(timeout));
  const cache = redis ? redis.status === "ready" : null;
  const ok = database && cache !== false;
  return Response.json({ ok, database, cache }, {
    status: ok ? 200 : 503,
    headers: { "Cache-Control": "no-store" },
  });
}
