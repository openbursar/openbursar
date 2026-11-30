import { after } from "next/server";
import { CountryCode } from "plaid/legacy";
import { getOwner } from "@/lib/supabase/server";
import { db } from "@/lib/db";
import { encrypt } from "@/lib/crypto";
import { plaid, plaidErrorMessage } from "@/lib/plaid";
import { syncAll } from "@/lib/sync";

export const maxDuration = 300;

/**
 * Finish Plaid Link.
 * body: { public_token, institution?: { institution_id, name } }  -> new connection
 *       { item_id }                                              -> update mode finished; resync
 */
export async function POST(req: Request) {
  const owner = await getOwner();
  if (!owner) return Response.json({ error: "unauthorized" }, { status: 401 });
  const body = (await req.json()) as { public_token?: string; item_id?: string; institution?: { institution_id?: string; name?: string } };
  const sql = db();

  if (body.item_id) {
    if (!/^[0-9a-f-]{36}$/i.test(body.item_id)) return Response.json({ error: "invalid item_id" }, { status: 400 });
    await sql`update fin.items set status = 'ok', error = null where id = ${body.item_id}`;
    after(() => syncAll("link", { itemId: body.item_id, recurring: true }));
    return Response.json({ ok: true, item_id: body.item_id });
  }
  if (!body.public_token) return Response.json({ error: "public_token required" }, { status: 400 });

  try {
    const { data } = await plaid().itemPublicTokenExchange({ public_token: body.public_token });
    let institutionId = body.institution?.institution_id ?? null;
    let institutionName = body.institution?.name ?? null;
    if (!institutionName) {
      const item = (await plaid().itemGet({ access_token: data.access_token })).data.item;
      institutionId = item.institution_id ?? null;
      if (institutionId) {
        const inst = await plaid().institutionsGetById({ institution_id: institutionId, country_codes: [CountryCode.Us] });
        institutionName = inst.data.institution.name;
      }
    }
    const [row] = await sql`
      insert into fin.items (plaid_item_id, institution_id, institution_name, access_token_enc)
      values (${data.item_id}, ${institutionId}, ${institutionName}, ${encrypt(data.access_token)})
      on conflict (plaid_item_id) do update set access_token_enc = excluded.access_token_enc, status = 'ok', error = null
      returning id`;
    // Initial sync in the background; transactions may still be "not ready" and will arrive via webhook.
    after(() => syncAll("link", { itemId: String(row.id), recurring: true }));
    return Response.json({ ok: true, item_id: row.id, institution: institutionName });
  } catch (e) {
    return Response.json({ error: plaidErrorMessage(e) }, { status: 502 });
  }
}
