import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Master secret, in order of preference:
 *   TOKEN_ENC_KEY (explicit, optional) > SUPABASE_SECRET_KEY > SUPABASE_SERVICE_ROLE_KEY (both injected by the
 *   Vercel Supabase integration). Purpose-specific keys are derived with HKDF, so nothing has to be generated
 *   or backed up by the user. Rotating the source secret means re-entering provider keys and reconnecting.
 * Keep in sync with scripts/migrate.mjs (deriveHex).
 */
export function masterSecret(): { secret: Buffer; source: string } {
  const e = process.env;
  if (e.TOKEN_ENC_KEY) return { secret: Buffer.from(e.TOKEN_ENC_KEY, "utf8"), source: "TOKEN_ENC_KEY" };
  if (e.SUPABASE_SECRET_KEY) return { secret: Buffer.from(e.SUPABASE_SECRET_KEY, "utf8"), source: "SUPABASE_SECRET_KEY" };
  if (e.SUPABASE_SERVICE_ROLE_KEY) return { secret: Buffer.from(e.SUPABASE_SERVICE_ROLE_KEY, "utf8"), source: "SUPABASE_SERVICE_ROLE_KEY" };
  throw new Error("No master secret: set TOKEN_ENC_KEY or connect the Supabase integration (SUPABASE_SECRET_KEY).");
}

export function deriveKey(purpose: string): Buffer {
  return Buffer.from(hkdfSync("sha256", masterSecret().secret, "openbursar", purpose, 32));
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
