import type { Context } from "hono";
import { ProviderError } from "./providers";

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const jsonError = (error: string, status = 400, extra: Record<string, unknown> = {}) =>
  Response.json({ error, ...extra }, { status });

/** Map a thrown ProviderError to a helpful 4xx/5xx JSON response (anything else is a 500). Hono's `app.onError` hook. */
export function errorResponse(e: unknown, _c?: Context): Response {
  if (e instanceof ProviderError) return jsonError(e.hint ?? e.message, e.code === "NOT_CONFIGURED" ? 409 : 502, { code: e.code });
  console.error(e);
  return jsonError("internal error", 500);
}
