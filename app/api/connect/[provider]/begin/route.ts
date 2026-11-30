import { first, sql } from "@/lib/db";
import { decrypt } from "@/lib/crypto";
import { getProvider, providerCtx } from "@/lib/providers";
import { jsonError, ownerRoute, UUID_RE } from "@/lib/http";

/** Start connecting (widget providers return a token, e.g. a Plaid Link token).
 *  body: { connection_id?: uuid (repair an existing connection), options?: {...} } */
export const POST = ownerRoute<{ provider: string }>(async (req, { provider }) => {
  const p = getProvider(provider);
  if (!p.begin) return jsonError(`${p.name} doesn't need a connect step`);
  const body = (await req.json().catch(() => ({}))) as { connection_id?: string; options?: Record<string, unknown> };
  let connection;
  if (body.connection_id) {
    if (!UUID_RE.test(body.connection_id)) return jsonError("invalid connection_id");
    const c = await first<{ external_id: string; secret_enc: string | null; cursor: string | null }>(sql`select external_id, secret_enc, cursor from fin_connections where id = ${body.connection_id} and provider = ${provider}`);
    if (!c) return jsonError("connection not found", 404);
    connection = { externalId: String(c.external_id), secret: c.secret_enc ? decrypt(String(c.secret_enc)) : null, cursor: c.cursor ? JSON.parse(c.cursor) : null };
  }
  return Response.json(await p.begin(await providerCtx(p), { connection, options: body.options }));
});
