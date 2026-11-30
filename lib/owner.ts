// Owner session for web code (pages, action routes, API routes). src/app.ts has already gated the request, but the web
// layer re-checks (defence in depth; the cookie is verified again against the owner row). Framework-free: takes a Request.
import { first, getEnv, sql, tryGetEnv } from "./db";
import { SESSION_COOKIE, insecureLocal } from "./auth/core";
import { readSession } from "./auth/session";
import type { AuthEnv } from "./auth/types";
import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";

export type Owner = { id: string };

/** Worker bindings and secrets (bound once per isolate by the entry; see lib/db.ts). */
export function authEnv(): AuthEnv & { OAUTH_PROVIDER?: OAuthHelpers } {
  return getEnv() as unknown as AuthEnv & { OAUTH_PROVIDER?: OAuthHelpers };
}

/** Current signed-in owner for this request, or null. */
export async function ownerFromRequest(req: Request): Promise<Owner | null> {
  // Local UI development without a deployment. Never active when NODE_ENV=production.
  if (process.env.NODE_ENV !== "production" && process.env.DEV_OWNER_BYPASS === "1") return { id: "dev-owner" };
  try {
    if (!tryGetEnv()) return null;
    const s = await readSession(req.headers.get("cookie"), authEnv(), insecureLocal(req));
    return s ? { id: s.owner } : null;
  } catch {
    return null; // no database yet, or misconfigured secret: nobody is signed in
  }
}

/** The public origin of a request (https://<host>): the MCP URL, the OAuth issuer and the passkey rpID all derive from it. */
export function requestOrigin(req: Request): string {
  const h = req.headers;
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? new URL(req.url).host;
  const proto = h.get("x-forwarded-proto") ?? (/^(localhost|127\.0\.0\.1|\[::1\])(:|$)/.test(host) ? "http" : "https");
  return `${proto}://${host}`;
}

/** Has anyone claimed this instance (a row in fin_owner)? */
export async function ownerExists(): Promise<boolean> {
  try {
    return !!(await first(sql`select 1 as x from fin_owner limit 1`));
  } catch {
    return false;
  }
}

export { SESSION_COOKIE };
