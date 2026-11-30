// Owner session for Next server code (pages, server actions, route handlers). The Worker entry has already gated the
// request, but every action re-checks here (defence in depth; the cookie is verified again against the owner row).
import { cache } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getCloudflareContext } from "@opennextjs/cloudflare";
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
