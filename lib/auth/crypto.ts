import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import { env } from "@/lib/env";

/**
 * Symmetric encryption for secrets that must be readable by the app but must
 * NOT be usable straight out of a database dump.
 *
 * The canonical case is a TOTP shared secret: password hashes are one-way, but
 * a TOTP secret has to be recoverable to verify a code — so if it sits in the
 * row as plaintext, anyone who walks off with a dump can generate valid second
 * factors forever. Encrypting at rest moves the bar from "read the DB" to
 * "read the DB *and* extract SESSION_SECRET from the app environment".
 *
 * Scheme: AES-256-GCM. The key is derived from SESSION_SECRET via HKDF with a
 * fixed info string, so the encryption key is domain-separated from the
 * session-sealing key even though both trace back to the same root secret.
 *
 * Wire format (all base64url, dot-separated, versioned so we can rotate):
 *
 *     v1.<iv>.<authTag>.<ciphertext>
 */

const VERSION = "v1";
const IV_BYTES = 12; // GCM standard
const KEY_BYTES = 32; // AES-256

let cachedKey: Buffer | null = null;

function key(): Buffer {
  if (cachedKey) return cachedKey;
  cachedKey = Buffer.from(
    hkdfSync("sha256", env.SESSION_SECRET, "ravible-at-rest-salt", "ravible:secret-encryption:v1", KEY_BYTES),
  );
  return cachedKey;
}

/** Encrypt a UTF-8 string. Output is safe to store in a text column. */
export function encryptSecret(plaintext: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  const ct = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv.toString("base64url"), tag.toString("base64url"), ct.toString("base64url")].join(".");
}

/**
 * Decrypt a value produced by `encryptSecret`.
 *
 * Returns null rather than throwing when the value is malformed, truncated, or
 * fails the GCM auth tag — a tampered row should read as "no secret", not
 * crash a request handler.
 */
export function decryptSecret(stored: string | null | undefined): string | null {
  if (!stored) return null;
  const parts = stored.split(".");
  if (parts.length !== 4 || parts[0] !== VERSION) return null;
  try {
    const iv = Buffer.from(parts[1], "base64url");
    const tag = Buffer.from(parts[2], "base64url");
    const ct = Buffer.from(parts[3], "base64url");
    if (iv.length !== IV_BYTES || tag.length !== 16) return null;
    const decipher = createDecipheriv("aes-256-gcm", key(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
  } catch {
    // Bad auth tag, wrong key, corrupt payload — all indistinguishable on
    // purpose.
    return null;
  }
}

/** True when the stored value is already in the versioned encrypted format. */
export function isEncrypted(stored: string | null | undefined): boolean {
  return !!stored && stored.startsWith(`${VERSION}.`) && stored.split(".").length === 4;
}

/** Constant-time string comparison for secret material. */
export function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  try {
    return timingSafeEqual(ba, bb);
  } catch {
    return false;
  }
}
