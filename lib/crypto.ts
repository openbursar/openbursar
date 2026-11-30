import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";
import { tryGetEnv } from "./db";

/**
 * One deploy-time secret: OWNER_PASSPHRASE. It is typed once as the setup code (claiming the instance) and is the
 * root of every derived key. Purpose-specific keys come from HKDF-SHA256 with a distinct `info` string, so the
 * setup code a user types is never the encryption key itself:
 *   "encryption"  AES-256-GCM key for provider credentials stored in D1
 *   "setup-code"  what a typed setup code is compared against
 *   "session"     HMAC key for the owner session cookie
 *   "cron"        bearer used by the cron fan-out and other server-to-self calls
 * Rotating the passphrase invalidates sessions and makes stored provider credentials undecryptable (reconnect).
 */
export const MIN_PASSPHRASE_LENGTH = 12;
export type KeyPurpose = "encryption" | "setup-code" | "session" | "cron";

export function masterSecret(): { secret: Buffer; source: string } {
  const v = tryGetEnv()?.OWNER_PASSPHRASE ?? process.env.OWNER_PASSPHRASE;
  if (!v) throw new Error("No master secret: set the OWNER_PASSPHRASE secret (Cloudflare dashboard > Worker > Settings > Variables and Secrets, or `wrangler secret put OWNER_PASSPHRASE`).");
  if (v.length < MIN_PASSPHRASE_LENGTH) throw new Error(`OWNER_PASSPHRASE is too short (use ${MIN_PASSPHRASE_LENGTH}+ characters, ideally 20+).`);
  return { secret: Buffer.from(v, "utf8"), source: "OWNER_PASSPHRASE" };
}

export function deriveKey(purpose: KeyPurpose): Buffer {
  return Buffer.from(hkdfSync("sha256", masterSecret().secret, "openbursar", purpose, 32));
}

/** True if `candidate` is the owner passphrase (the setup code). Constant time over derived values. */
export function setupCodeMatches(candidate: string): boolean {
  const expected = deriveKey("setup-code");
  const got = Buffer.from(hkdfSync("sha256", Buffer.from(candidate, "utf8"), "openbursar", "setup-code", 32));
  return timingSafeEqual(expected, got);
}

/** AES-256-GCM. Output: base64(iv | tag | ciphertext). */
export function encrypt(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", deriveKey("encryption"), iv);
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64");
}

export function decrypt(enc: string): string {
  const b = Buffer.from(enc, "base64");
  const d = createDecipheriv("aes-256-gcm", deriveKey("encryption"), b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString("utf8");
}

export const sha256hex = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
export const randomToken = (bytes = 32) => randomBytes(bytes).toString("base64url");

export function safeEqual(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a).digest();
  const hb = createHash("sha256").update(b).digest();
  return timingSafeEqual(ha, hb);
}
