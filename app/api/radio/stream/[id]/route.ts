import type { NextRequest } from "next/server";
import { PassThrough, Readable } from "node:stream";
import { getBroadcaster } from "@/lib/radio-broadcaster";
import { err } from "@/lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const revalidate = 0;

/**
 * Live-radio stream. The response body is a raw MP3 the broadcaster is
 * fanning out in real time from ffmpeg. Range and cache are meaningless
 * here — we tell the browser that up-front so it doesn't try to seek.
 * When the browser aborts (nav away, pause & switch tabs long enough for
 * OS to close the connection), we detach from the broadcaster and the
 * process idle-timeouts if there's nobody else listening.
 */
export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const { id } = await ctx.params;
  const broadcaster = getBroadcaster(id);
  if (!broadcaster) return err(404, "unknown_station");

  const listener = new PassThrough();
  try {
    await broadcaster.attach(listener);
  } catch (e) {
    console.warn(`[/api/radio/stream/${id}] attach failed:`, (e as Error).message);
    return err(502, "station_unavailable");
  }

  // If the client walks away, drop the listener so ffmpeg can idle-kill.
  const cleanup = () => broadcaster.detach(listener);
  req.signal.addEventListener("abort", cleanup);
  listener.on("close", cleanup);

  return new Response(Readable.toWeb(listener) as ReadableStream, {
    status: 200,
    headers: {
      "Content-Type": "audio/mpeg",
      "Cache-Control": "no-store, no-cache, must-revalidate",
      "Accept-Ranges": "none",
      "X-Ravible-Source": `radio:${id}`,
    },
  });
}
