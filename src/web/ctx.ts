// Shared types and small helpers for the Hono web layer.
import type { Context } from "hono";
import { runInBackground } from "@/lib/background";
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
