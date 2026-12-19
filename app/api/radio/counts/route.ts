import { json } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Direct stations do not expose listener counts to Ravible. */
export function GET() {
  return json({ counts: {} });
}
