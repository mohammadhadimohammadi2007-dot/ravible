import { NextRequest } from "next/server";
import { createHash } from "node:crypto";
import { mkdir, writeFile, access } from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import path from "node:path";
import { currentUser } from "@/lib/auth/user";
import { verifyCsrf } from "@/lib/auth/csrf";
import { rateLimit, rateLimits } from "@/lib/auth/rate-limit";
import { err, json } from "@/lib/http";

/**
 * POST /api/dm/upload
 *
 * Accepts a single client-resized JPEG in a multipart form field named
 * `image`, hashes the bytes, writes them to disk, and returns the URL
 * of the stored file. The DM row then carries just that short URL in
 * its body wrapped in the `:image:...:` sentinel — nowhere near the
 * ~2 KB body cap the socket enforces, and no more DB-row bloat than a
 * plain-text message.
 *
 * We deliberately do NOT hold the base64 in Postgres. A photo attached
 * to every fifth DM would double the database over a year, kill the
 * cache utility of `SELECT body`, and make thread-loads slow to a
 * crawl. Disk is the right place; the row is just the pointer.
 */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Client-side resize should land well under this — the cap is here so
// a broken client that skipped the resize does not fill the volume.
const MAX_BYTES = 1_000_000; // 1 MB
const UPLOAD_DIR = process.env.DM_UPLOADS_DIR ?? "/data/audio-cache/dm-uploads";

export async function POST(req: NextRequest) {
  if (!(await verifyCsrf(req.headers.get("x-csrf-token")))) return err(403, "bad_csrf");
  const me = await currentUser();
  if (!me) return err(401, "unauthorized");
  const rl = await rateLimit(`dm-upload:${me.id}`, rateLimits.api.max, rateLimits.api.windowMs);
  if (!rl.ok) return err(429, "rate_limited");

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return err(400, "bad_form");
  }
  const file = form.get("image");
  if (!(file instanceof Blob)) return err(400, "no_image");
  if (file.size === 0) return err(400, "empty");
  if (file.size > MAX_BYTES) return err(413, "too_large");
  if (!file.type.startsWith("image/")) return err(415, "bad_type");

  const bytes = Buffer.from(await file.arrayBuffer());
  const hash = createHash("sha256").update(bytes).digest("hex");
  const filepath = path.join(UPLOAD_DIR, `${hash}.jpg`);

  try {
    await mkdir(UPLOAD_DIR, { recursive: true });
    // Skip the write if the same content is already on disk — hash
    // collisions on SHA-256 are not a threat model, and de-duping
    // saves the disk on repeated shares of the same photo.
    let exists = false;
    try {
      await access(filepath, fsConstants.F_OK);
      exists = true;
    } catch {
      /* not present */
    }
    if (!exists) await writeFile(filepath, bytes);
  } catch (e) {
    console.warn("[dm/upload] write failed", (e as Error).message);
    return err(500, "write_failed");
  }

  return json({ url: `/api/dm/upload/${hash}` });
}
