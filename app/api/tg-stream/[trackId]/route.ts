import type { NextRequest } from "next/server";
import { and, eq, or, sql } from "drizzle-orm";
import { db, tables } from "@/lib/db";
import { currentUser } from "@/lib/auth/user";
import { err } from "@/lib/http";
import {
  dropFilePath,
  fileUrlFor,
  guessContentType,
  resolveFilePath,
  tgFetch,
} from "@/lib/tg-stream";

/**
 * GET /api/tg-stream/:trackId
 *
 * Streams a user-forwarded audio track back to the caller. The bytes
 * live on Telegram's CDN; we resolve `file_id → file_path` (cached,
 * warmed by the list endpoints) and PIPE the response body straight
 * through — nothing is buffered to disk or held in memory, so it's a
 * true live-stream. Range headers are forwarded so the audio element
 * can seek without re-downloading.
 *
 * Access rules:
 *   • Caller must be signed in.
 *   • Allow if caller uploaded the track.
 *   • Otherwise allow only if the track appears in at least one
 *     playlist visible to the caller (public, or owned by them).
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function callerCanAccess(
  trackId: string,
  uploaderId: string | null,
  callerId: string,
): Promise<boolean> {
  if (uploaderId === callerId) return true;
  const rows = await db
    .select({ n: sql<number>`COUNT(*)::int` })
    .from(tables.playlistTracks)
    .innerJoin(tables.playlists, eq(tables.playlists.id, tables.playlistTracks.playlistId))
    .where(
      and(
        eq(tables.playlistTracks.trackId, trackId),
        or(
          eq(tables.playlists.visibility, "public"),
          eq(tables.playlists.ownerId, callerId),
        ),
      ),
    );
  return (rows[0]?.n ?? 0) > 0;
}

export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ trackId: string }> },
) {
  const t0 = Date.now();
  const marks: Record<string, number> = {};
  const mark = (k: string) => { marks[k] = Date.now() - t0; };

  const { trackId } = await ctx.params;
  const range = req.headers.get("range");

  const me = await currentUser();
  mark("auth");
  if (!me) return err(401, "unauthenticated");

  const [row] = await db
    .select({
      id: tables.tracks.id,
      source: tables.tracks.source,
      sourceUri: tables.tracks.sourceUri,
      uploaderId: tables.tracks.uploaderId,
    })
    .from(tables.tracks)
    .where(and(eq(tables.tracks.id, trackId), eq(tables.tracks.source, "tg")))
    .limit(1);
  mark("db");
  if (!row || !row.sourceUri) {
    console.log(`[tg-stream] not_found trackId=${trackId} elapsed=${Date.now() - t0}ms`);
    return err(404, "not_found");
  }
  if (!(await callerCanAccess(row.id, row.uploaderId, me.id))) {
    console.log(`[tg-stream] forbidden trackId=${trackId} caller=${me.id}`);
    return err(403, "forbidden");
  }
  mark("acl");

  const filePath = await resolveFilePath(row.sourceUri);
  mark("resolve");
  if (!filePath) {
    console.log(`[tg-stream] resolve_failed trackId=${trackId} elapsed=${Date.now() - t0}ms`);
    return err(502, "resolve_failed");
  }

  const fileUrl = fileUrlFor(filePath);
  if (!fileUrl) return err(503, "bot_not_configured");

  const upstreamHeaders: Record<string, string> = {};
  if (range) upstreamHeaders["range"] = range;

  let upstream: Response;
  try {
    upstream = await tgFetch(fileUrl, { headers: upstreamHeaders });
  } catch (e) {
    console.log(`[tg-stream] fetch_threw trackId=${trackId} err=${(e as Error).message}`);
    dropFilePath(row.sourceUri);
    return err(502, "fetch_error", (e as Error).message);
  }
  mark("upstream");

  if (upstream.status >= 400 || !upstream.body) {
    console.log(`[tg-stream] upstream_bad trackId=${trackId} status=${upstream.status}`);
    dropFilePath(row.sourceUri);
    return err(502, "upstream", `telegram ${upstream.status}`);
  }

  const contentType = guessContentType(filePath);
  const out = new Headers();
  out.set("Content-Type", contentType);
  out.set("Accept-Ranges", "bytes");
  out.set("Cache-Control", "private, max-age=3600");
  const cl = upstream.headers.get("content-length");
  if (cl) out.set("Content-Length", cl);
  const cr = upstream.headers.get("content-range");
  if (cr) out.set("Content-Range", cr);

  console.log(
    `[tg-stream] ok trackId=${trackId} range=${range ?? "-"} status=${upstream.status} type=${contentType} len=${cl} ` +
    `auth=${marks.auth}ms db=${marks.db - marks.auth}ms acl=${marks.acl - marks.db}ms resolve=${marks.resolve - marks.acl}ms upstream=${marks.upstream - marks.resolve}ms total=${Date.now() - t0}ms`,
  );
  return new Response(upstream.body, {
    status: upstream.status,
    headers: out,
  });
}
