import { hash, verify } from "@node-rs/argon2";

/**
 * Argon2id — OWASP-recommended for password hashing.
 * Parameters follow OWASP 2024 minimums:
 *   memoryCost 19MiB, timeCost 2, parallelism 1
 * `algorithm: 2` is the numeric enum value for Argon2id (Argon2d=0, Argon2i=1).
 */
const OPTS = {
  algorithm: 2,
  memoryCost: 19 * 1024, // KiB
  timeCost: 2,
  outputLen: 32,
  parallelism: 1,
} as const;

export async function hashPassword(pw: string): Promise<string> {
  return hash(pw, OPTS);
}

export async function verifyPassword(hashStr: string, pw: string): Promise<boolean> {
  try {
    return await verify(hashStr, pw);
  } catch {
    return false;
  }
}

/**
 * Basic strength check on top of Zod length rule.
 * Returns null if OK, else a reason string.
 */
export function passwordStrength(pw: string): string | null {
  if (pw.length < 10) return "Use at least 10 characters.";
  const classes = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter((r) => r.test(pw)).length;
  if (classes < 3) return "Mix upper, lower, digits, and a symbol.";
  const common = ["password", "12345", "qwerty", "letmein", "iloveyou", "admin"];
  if (common.some((c) => pw.toLowerCase().includes(c))) {
    return "This looks like a common password — try something unique.";
  }
  return null;
}
