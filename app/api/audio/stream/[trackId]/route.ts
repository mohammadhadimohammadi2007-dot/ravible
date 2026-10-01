import type { NextRequest } from "next/server";
import { currentUser } from "@/lib/auth/user";
import { getCachedTrack } from "@/lib/lavalink";
import { openAudioStream } from "@/lib/audio-bridge";
import { rateLimit, rateLimits } from "@/lib/auth/rate-limit";
import { clientIp, err } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, { params }: { params: Promise<{ trackId: string }> }) {
  const user = await currentUser();
  if (!user) return err(401, "unauthenticated");

  const rl = await rateLimit(`audio:${user.id}`, 60, 60_000);
  if (!rl.ok) return err(429, "rate_limited");

  const { trackId } = await params;
  const track = await getCachedTrack(decodeURIComponent(trackId));
  if (!track) return err(404, "not_found");

  const bridge = await openAudioStream(track);
  if (!bridge) return err(410, "audio_bridge_disabled_or_source_unsupported");

  const clientIpAddr = clientIp(req);
  console.log(`[audio] serving ${track.id} to ${user.handle} (${clientIpAddr})`);

  const headers = new Headers({
    "Content-Type": bridge.mime,
    "Cache-Control": "private, max-age=0, no-store",
    "Accept-Ranges": bridge.seekable ? "bytes" : "none",
    "X-Content-Type-Options": "nosniff",
  });
  if (bridge.length) headers.set("Content-Length", String(bridge.length));

  // Convert Node stream to Web ReadableStream for the Response body.
  const webStream = new ReadableStream({
    start(controller) {
      bridge.stream.on("data", (chunk: Buffer) => controller.enqueue(chunk));
      bridge.stream.on("end", () => controller.close());
      bridge.stream.on("error", (err: Error) => {
        console.warn("[audio] stream error:", err.message);
        controller.error(err);
      });
    },
    cancel() {
      bridge.stream.destroy();
    },
  });

  return new Response(webStream, { headers });
}
