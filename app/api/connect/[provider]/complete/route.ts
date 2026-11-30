import { exec, sql } from "@/lib/db";
import { runInBackground } from "@/lib/background";
import { getProvider, providerCtx } from "@/lib/providers";
import { createConnection, syncAll } from "@/lib/sync";
import { jsonError, ownerRoute, UUID_RE } from "@/lib/http";

/** Finish connecting. body: provider payload (e.g. { public_token, institution }), or
 *  { connection_id } when a repair (update mode) finished. Starts the first sync in the background. */
export const POST = ownerRoute<{ provider: string }>(async (req, { provider }) => {
  const p = getProvider(provider);
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  if (typeof body.connection_id === "string") {
    if (!UUID_RE.test(body.connection_id)) return jsonError("invalid connection_id");
    await exec(sql`update fin_connections set status = 'ok', error = null where id = ${body.connection_id}`);
    runInBackground(() => syncAll("connect", { connectionId: body.connection_id as string }));
    return Response.json({ ok: true, connection_id: body.connection_id });
  }
  const connected = await p.complete(await providerCtx(p), body);
  const id = await createConnection(p.id, connected);
  runInBackground(() => syncAll("connect", { connectionId: id }));
  return Response.json({ ok: true, connection_id: id, institution: connected.institution ?? null });
});
