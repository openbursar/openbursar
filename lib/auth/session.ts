// Owner session: a signed cookie bound to the current owner id, with rolling expiry.
import {
  SESSION_COOKIE, SESSION_MAX_AGE, SESSION_RENEW_BELOW, SESSION_TTL, insecureLocal, readCookie, setCookie, sign, unsign,
} from "./core";
import { ownerId } from "./store";
import type { AuthEnv } from "./types";

type Payload = { sub: string; exp: number; iat: number };
export type Session = { owner: string; /** a fresh Set-Cookie value when the session is due for renewal */ renew?: string };

/** `iat` is the first sign-in of this session chain; renewals keep it so MAX_AGE is a hard cap. */
export async function sessionCookie(env: AuthEnv, owner: string, iat = Math.floor(Date.now() / 1000), insecure = false): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const exp = Math.min(now + SESSION_TTL, iat + SESSION_MAX_AGE);
  return setCookie(SESSION_COOKIE, await sign(env, "session", { sub: owner, exp, iat } satisfies Payload), Math.max(exp - now, 0), insecure);
}

/** Verifies the cookie and that its owner still exists (a RESET_OWNER or a new owner invalidates every old session). */
export async function readSession(cookieHeader: string | null | undefined, env: AuthEnv, insecure = false): Promise<Session | null> {
  const token = readCookie(cookieHeader, SESSION_COOKIE, insecure);
  const p = await unsign<Payload>(env, "session", token);
  if (!p || typeof p.sub !== "string") return null;
  const now = Math.floor(Date.now() / 1000);
  const iat = typeof p.iat === "number" ? p.iat : now;
  if (iat + SESSION_MAX_AGE <= now) return null;
  const owner = await ownerId(env.DB);
  if (!owner || owner !== p.sub) return null;
  const s: Session = { owner };
  if (p.exp - now < SESSION_RENEW_BELOW && p.exp < iat + SESSION_MAX_AGE) s.renew = await sessionCookie(env, owner, iat, insecure);
  return s;
}

export const sessionFromRequest = (req: Request, env: AuthEnv) => readSession(req.headers.get("cookie"), env, insecureLocal(req));
