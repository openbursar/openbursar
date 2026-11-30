// Owner session for Next server code (pages, server actions, route handlers). The Worker entry has already gated the
// request, but every action re-checks here (defence in depth; the cookie is verified again against the owner row).
import { cache } from "react";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { first, sql } from "./db";
import { SESSION_COOKIE, safeNext } from "./auth/core";
import { readSession } from "./auth/session";
import type { AuthEnv } from "./auth/types";
import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";

export type Owner = { id: string };

/** Worker bindings and secrets, from the OpenNext request context. */
export function authEnv(): AuthEnv & { OAUTH_PROVIDER?: OAuthHelpers } {
  return getCloudflareContext().env as unknown as AuthEnv & { OAUTH_PROVIDER?: OAuthHelpers };
}

/** Current signed-in owner, or null. */
export const getOwner = cache(async (): Promise<Owner | null> => {
  // Local UI development without a deployment. Never active in production builds.
  if (process.env.NODE_ENV !== "production" && process.env.DEV_OWNER_BYPASS === "1") return { id: "dev-owner" };
  try {
    const jar = await cookies();
    const value = jar.get(SESSION_COOKIE)?.value;
    if (!value) return null;
    const s = await readSession(`${SESSION_COOKIE}=${value}`, authEnv());
    return s ? { id: s.owner } : null;
  } catch {
    return null; // no database yet, or misconfigured secret: nobody is signed in
  }
});

/** For pages and server actions: redirect to /login unless the owner is signed in. */
export async function requireOwner(next = "/"): Promise<Owner> {
  const o = await getOwner();
  if (!o) redirect(`/login?next=${encodeURIComponent(safeNext(next))}`);
  return o;
}

/** The public origin of this request (https://<host>): the MCP URL, the OAuth issuer and the passkey rpID all derive from it. */
export async function requestOrigin(): Promise<string> {
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost";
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
