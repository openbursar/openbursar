// Shared auth primitives (WebCrypto only: runs in the Worker and in Next server code).
import type { AuthEnv } from "./types";

export const SESSION_COOKIE = "__Host-ob_session";
export const CHALLENGE_COOKIE = "__Host-ob_chal";
/** Idle lifetime: a session that is not used for this long ends. Used sessions are renewed (rolling). */
export const SESSION_TTL = 7 * 86400;
/** Renew when less than this much of the TTL is left (i.e. at most one Set-Cookie per day of activity). */
export const SESSION_RENEW_BELOW = 6 * 86400;
/** Hard cap from the first sign-in, however active the session is. */
export const SESSION_MAX_AGE = 60 * 86400;
export const CHALLENGE_TTL = 300;
export const MIN_PASSPHRASE = 12;

const enc = new TextEncoder();
const dec = new TextDecoder();

export const b64u = (b: ArrayBuffer | Uint8Array): string => {
  const u = b instanceof Uint8Array ? b : new Uint8Array(b);
  let s = "";
  for (const x of u) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
export const unb64u = (s: string): Uint8Array<ArrayBuffer> => {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};
export const sha256hex = async (s: string) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(s)))].map((x) => x.toString(16).padStart(2, "0")).join("");

export class AuthConfigError extends Error {}

export function passphrase(env: Pick<AuthEnv, "OWNER_PASSPHRASE">): string {
  const p = env.OWNER_PASSPHRASE;
  if (!p || p.length < MIN_PASSPHRASE) {
    throw new AuthConfigError(`OWNER_PASSPHRASE is missing or shorter than ${MIN_PASSPHRASE} characters. Set it as a Worker secret.`);
  }
  return p;
}

const keyCache = new Map<string, Promise<CryptoKey>>();
/** HMAC key derived from the deploy secret with HKDF; `info` separates uses ("session", "challenge"). */
export function hmacKey(env: Pick<AuthEnv, "OWNER_PASSPHRASE">, info: string): Promise<CryptoKey> {
  const master = passphrase(env);
  const id = `${info}\0${master}`;
  let k = keyCache.get(id);
  if (!k) {
    k = (async () => {
      const base = await crypto.subtle.importKey("raw", enc.encode(master), "HKDF", false, ["deriveKey"]);
      return crypto.subtle.deriveKey(
        { name: "HKDF", hash: "SHA-256", salt: enc.encode("openbursar"), info: enc.encode(info) },
        base, { name: "HMAC", hash: "SHA-256", length: 256 }, false, ["sign", "verify"]);
    })();
    keyCache.set(id, k);
  }
  return k;
}

/** `base64url(json).base64url(hmac)`. */
export async function sign(env: Pick<AuthEnv, "OWNER_PASSPHRASE">, info: string, payload: object): Promise<string> {
  const body = b64u(enc.encode(JSON.stringify(payload)));
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(env, info), enc.encode(body));
  return `${body}.${b64u(sig)}`;
}

/** Verifies the signature (constant time, via WebCrypto) and the `exp` claim (unix seconds). */
export async function unsign<T extends { exp: number }>(env: Pick<AuthEnv, "OWNER_PASSPHRASE">, info: string, token: string | undefined | null): Promise<T | null> {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  try {
    const ok = await crypto.subtle.verify("HMAC", await hmacKey(env, info), unb64u(parts[1]), enc.encode(parts[0]));
    if (!ok) return null;
    const p = JSON.parse(dec.decode(unb64u(parts[0]))) as T;
    return typeof p.exp === "number" && p.exp * 1000 > Date.now() ? p : null;
  } catch {
    return null;
  }
}

export async function safeEqual(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([crypto.subtle.digest("SHA-256", enc.encode(a)), crypto.subtle.digest("SHA-256", enc.encode(b))]);
  const xa = new Uint8Array(x), ya = new Uint8Array(y);
  let d = 0;
  for (let i = 0; i < xa.length; i++) d |= xa[i] ^ ya[i];
  return d === 0;
}

export function parseCookies(header: string | null | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? "").split(/;\s*/)) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i)] = part.slice(i + 1);
  }
  return out;
}
/**
 * True for a plain-http localhost request (the Node entry rewrites every request to BASE_URL, so this is decided by
 * BASE_URL, never by the Host header). Only then are cookies issued without `__Host-` and `Secure`: browsers reject
 * `Secure` cookies on plain http in some cases (Safari), and `__Host-` requires `Secure`.
 */
export const insecureLocal = (req: Request): boolean => {
  const u = new URL(req.url);
  return u.protocol === "http:" && u.hostname === "localhost";
};
/** The cookie name as sent on this request: `__Host-x` normally, `x` on insecure localhost. */
export const cookieName = (name: string, insecure = false) => (insecure ? name.replace(/^__Host-/, "") : name);
export const readCookie = (header: string | null | undefined, name: string, insecure = false): string | undefined =>
  parseCookies(header)[cookieName(name, insecure)];
export const setCookie = (name: string, value: string, maxAge: number, insecure = false) =>
  `${cookieName(name, insecure)}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly;${insecure ? "" : " Secure;"} SameSite=Lax`;
export const clearCookie = (name: string, insecure = false) => setCookie(name, "", 0, insecure);

/** Only same-site relative paths ("/x", not "//host" or "/\\host"), otherwise "/". */
export function safeNext(next: string | null | undefined): string {
  // eslint-disable-next-line no-control-regex
  if (!next || !next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\") || /[\u0000-\u001f]/.test(next)) return "/";
  return next;
}
