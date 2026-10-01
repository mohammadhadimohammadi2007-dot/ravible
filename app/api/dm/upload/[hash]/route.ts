import { NextRequest } from "next/server";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { currentUser } from "@/lib/auth/user";
import { err } from "@/lib/http";

/**
 * GET /api/dm/upload/:hash
 *
 * Streams the JPEG stored under `<hash>.jpg` in the upload directory.
 * The hash itself is the auth token — 64 hex chars of SHA-256 is not
 * something a bystander guesses — but we still require a logged-in
 * session so the store cannot be scraped without a real account.
 *
 * The URL is immutable (content-addressed), so aggressive caching is
 * safe: browsers and Cloudflare can serve the same bytes forever
 * without a revalidation ping.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const UPLOAD_DIR = process.env.DM_UPLOADS_DIR ?? "/data/audio-cache/dm-uploads";
const HASH_RE = /^[a-f0-9]{64}$/;

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ hash: string }> },
) {
  const me = await currentUser();
  if (!me) return err(401, "unauthorized");

  const { hash } = await params;
  if (!HASH_RE.test(hash)) return err(400, "bad_hash");

  const filepath = path.join(UPLOAD_DIR, `${hash}.jpg`);
  let size: number;
  try {
    const s = await stat(filepath);
    if (!s.isFile()) return err(404, "not_found");
    size = s.size;
  } catch {
    return err(404, "not_found");
  }

  const nodeStream = createReadStream(filepath);
  // Node Readable → Web ReadableStream so NextResponse can consume it.
  const webStream = Readable.toWeb(nodeStream) as unknown as ReadableStream;

  return new Response(webStream, {
    status: 200,
    headers: {
      "content-type": "image/jpeg",
      "content-length": String(size),
      "cache-control": "public, max-age=31536000, immutable",
    },
  });
}
