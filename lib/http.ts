import { ProviderError } from "./providers";
import { getOwner } from "./supabase/server";

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const jsonError = (error: string, status = 400, extra: Record<string, unknown> = {}) =>
  Response.json({ error, ...extra }, { status });

/** Wrap an owner-only JSON route: auth check + ProviderError -> helpful 4xx/5xx. */
export function ownerRoute<P>(fn: (req: Request, params: P) => Promise<Response>) {
  return async (req: Request, ctx: { params: Promise<P> }) => {
    if (!(await getOwner())) return jsonError("unauthorized", 401);
    try {
      return await fn(req, await ctx.params);
    } catch (e) {
      if (e instanceof ProviderError) return jsonError(e.hint ?? e.message, e.code === "NOT_CONFIGURED" ? 409 : 502, { code: e.code });
      console.error(e);
      return jsonError("internal error", 500);
    }
  };
}
