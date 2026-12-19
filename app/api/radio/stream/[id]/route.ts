import { getStation } from "@/lib/radio";
import { err } from "@/lib/http";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const station = getStation((await params).id);
  if (!station?.streamUrl) return err(404, "unknown_station");

  return new Response(null, {
    status: 307,
    headers: { Location: station.streamUrl, "Cache-Control": "no-store" },
  });
}
