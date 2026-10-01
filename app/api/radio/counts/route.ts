import { json } from "@/lib/http";
import { listenerCounts } from "@/lib/radio-broadcaster";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Returns { counts: { stationId: N, … } } — how many listeners each
 * station currently has attached. Polled by the sidebar Radio popover
 * every ~10 s so the numbers stay roughly live without hammering.
 */
export function GET() {
  return json({ counts: listenerCounts() });
}
