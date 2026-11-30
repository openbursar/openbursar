// Shared types and small helpers for the Hono web layer.
import type { Context } from "hono";
import { runInBackground } from "@/lib/background";
import { checkFreshAuth } from "@/lib/auth/reauth";
import type { AuthEnv } from "@/lib/auth/types";
import type { Owner } from "@/lib/owner";

export type WebEnv = { Variables: { owner: Owner | null } };
export type C = Context<WebEnv>;

/** Query string as a plain record (first value wins). */
export const query = (c: C): Record<string, string | undefined> => c.req.query();

/** Run work after the response is sent (Workers: executionCtx.waitUntil; Node: just left running). */
export function background(c: C, work: () => Promise<unknown>) {
  let ctx: { waitUntil(p: Promise<unknown>): void } | undefined;
  try { ctx = c.executionCtx; } catch { /* no execution context */ }
  runInBackground(ctx, work);
}

/** JSON body of a request, or {} when missing or malformed. */
export const body = async <T = Record<string, unknown>>(c: C): Promise<T> => ((await c.req.json().catch(() => ({}))) ?? {}) as T;

/**
 * Guard for sensitive actions (docs/extensibility.md section 9): returns null when the request has a session and a
 * passkey assertion from the last 5 minutes, otherwise the response to return (403 `{ error: "reauth_required" }`,
 * or 401 without a session). Usage: `const denied = await requireFreshAuth(c); if (denied) return denied;`
 * `now` (unix seconds) is for tests.
 */
export async function requireFreshAuth(c: C, now?: number): Promise<Response | null> {
  const r = await checkFreshAuth(c.req.raw, c.env as unknown as AuthEnv, now);
  if (r === "fresh") return null;
  return c.json({ error: r }, r === "unauthorized" ? 401 : 403);
}
