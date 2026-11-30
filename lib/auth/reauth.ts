// Fresh-auth gate: a short-lived signed marker cookie, set after a WebAuthn assertion with user verification, that
// sensitive actions (create endpoint, rotate ingest token, ...) require on top of the session cookie.
// The marker is bound to the owner id, so RESET_OWNER (a new owner id) invalidates every old marker.
import { insecureLocal, readCookie, setCookie, sign, unsign } from "./core";
import { sessionFromRequest } from "./session";
import { ownerId } from "./store";
import type { AuthEnv } from "./types";

export const REAUTH_COOKIE = "__Host-ob_fresh";
/** How long a verified assertion counts as fresh. */
export const REAUTH_TTL = 300;

type Marker = { sub: string; iat: number; exp: number };

const nowSec = () => Math.floor(Date.now() / 1000);

/** Set-Cookie value for a marker issued at `now` (unix seconds) for `owner`. */
export async function reauthCookie(env: AuthEnv, owner: string, now = nowSec(), insecure = false): Promise<string> {
  return setCookie(REAUTH_COOKIE, await sign(env, "reauth", { sub: owner, iat: now, exp: now + REAUTH_TTL } satisfies Marker), REAUTH_TTL, insecure);
}

export type FreshResult = "fresh" | "reauth_required" | "unauthorized";

/**
 * `fresh` only when the request has a valid session AND a marker for the same, still-current owner that was issued
 * within the last REAUTH_TTL seconds. `now` (unix seconds) is injectable for tests; it defaults to the real clock.
 */
export async function checkFreshAuth(req: Request, env: AuthEnv, now = nowSec()): Promise<FreshResult> {
  const cookies = req.headers.get("cookie");
  const sess = await sessionFromRequest(req, env);
  if (!sess) return "unauthorized";
  const m = await unsign<Marker>(env, "reauth", readCookie(cookies, REAUTH_COOKIE, insecureLocal(req)));
  if (!m || typeof m.sub !== "string" || typeof m.iat !== "number") return "reauth_required";
  if (m.sub !== sess.owner || m.sub !== (await ownerId(env.DB))) return "reauth_required";
  if (m.iat > now + 60 || now - m.iat >= REAUTH_TTL) return "reauth_required";
  return "fresh";
}
