/**
 * Cheap liveness probe used by:
 *   - the docker HEALTHCHECK on the web container
 *   - the nginx upstream healthcheck (implicit — nginx retries on 5xx)
 *   - external monitors (UptimeRobot etc.)
 *
 * Intentionally does NOT hit the DB or Redis. Deeper checks would turn a
 * transient dependency blip into a container-restart storm, and we already
 * surface those failures via Sentry + audit log.
 */
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET() {
  return NextResponse.json({ ok: true, at: Date.now() });
}
