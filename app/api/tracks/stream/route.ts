import type { NextRequest } from "next/server";
import { rateLimit, rateLimits } from "@/lib/auth/rate-limit";
import { currentUser } from "@/lib/auth/user";
import { err } from "@/lib/http";
import { resolveAudius } from "../../../../ravible-windows/audius.cjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  const query = params.get("q")?.trim();
  if (!query || query.length > 300) return err(400, "invalid_query");

  const user = await currentUser().catch(() => null);
  if (!user) return err(401, "authentication_required");
  const limit = await rateLimit(`stream:u:${user.id}`, rateLimits.stream.max, rateLimits.stream.windowMs);
  if (!limit.ok) return err(429, "rate_limited");

  try {
    const source = await resolveAudius({
      query,
      title: params.get("title"),
      artist: params.get("artist"),
      duration: Number(params.get("d")),
    });
    if (!source) return err(404, "full_track_unavailable");
    const headers = { "Cache-Control": "private, no-store" };
    if (params.get("warm") === "1") return new Response(null, { status: 204, headers });
    if (params.get("format") === "json") {
      return Response.json({ provider: "audius", url: source.url }, { headers });
    }
    return new Response(null, { status: 307, headers: { ...headers, Location: source.url } });
  } catch {
    return err(502, "audio_provider_unavailable");
  }
}
