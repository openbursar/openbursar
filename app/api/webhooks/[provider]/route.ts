import { after } from "next/server";
import { db } from "@/lib/db";
import { getProvider, providerCtx } from "@/lib/providers";
import { syncAll } from "@/lib/sync";

export const maxDuration = 300;

/** Incoming provider webhooks. The provider verifies the signature and tells us what to do. */
export async function POST(req: Request, ctx: { params: Promise<{ provider: string }> }) {
  const { provider } = await ctx.params;
  let p;
  try {
    p = getProvider(provider);
  } catch {
    return new Response("unknown provider", { status: 404 });
  }
  if (!p.webhook) return new Response("not supported", { status: 404 });
  const body = await req.text();
  let evt;
  try {
    evt = await p.webhook(await providerCtx(p), req, body);
  } catch {
    evt = null;
  }
  if (!evt) return new Response("ignored", { status: 200 });

  const sql = db();
  const [conn] = await sql`select id from fin.connections where provider = ${provider} and external_id = ${evt.externalId}`;
  if (!conn) return Response.json({ ok: true, ignored: "unknown connection" });
  const id = String(conn.id);
  if (evt.action === "needs_reauth") {
    await sql`update fin.connections set status = 'needs_reauth', error = ${evt.message ?? null} where id = ${id}`;
  } else if (evt.action === "sync") {
    after(() => syncAll("webhook", { connectionId: id }));
  }
  return Response.json({ ok: true });
}
