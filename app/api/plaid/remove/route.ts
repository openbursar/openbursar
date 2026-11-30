import { getOwner } from "@/lib/supabase/server";
import { removeConnection } from "@/lib/sync";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Disconnect a bank: revokes it at Plaid (stops billing). body: { item_id, keep_history?: boolean } */
export async function POST(req: Request) {
  const owner = await getOwner();
  if (!owner) return Response.json({ error: "unauthorized" }, { status: 401 });
  const body = (await req.json().catch(() => ({}))) as { item_id?: string; keep_history?: boolean };
  if (!body.item_id || !UUID.test(body.item_id)) return Response.json({ error: "valid item_id required" }, { status: 400 });
  return Response.json(await removeConnection(body.item_id, { keepHistory: body.keep_history }));
}
