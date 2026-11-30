import { CountryCode, Products, type LinkTokenCreateRequest } from "plaid/legacy";
import { getOwner } from "@/lib/supabase/server";
import { db } from "@/lib/db";
import { decrypt } from "@/lib/crypto";
import { env } from "@/lib/env";
import { plaid, plaidErrorMessage } from "@/lib/plaid";

/**
 * Create a Plaid Link token.
 * body: { kind?: "bank" | "brokerage", item_id?: string }  (item_id => update mode to repair a connection)
 */
export async function POST(req: Request) {
  const owner = await getOwner();
  if (!owner) return Response.json({ error: "unauthorized" }, { status: 401 });
  const body = (await req.json().catch(() => ({}))) as { kind?: "bank" | "brokerage"; item_id?: string };

  const base: LinkTokenCreateRequest = {
    user: { client_user_id: owner.id },
    client_name: "Open Ledger",
    country_codes: (process.env.PLAID_COUNTRY_CODES ?? "US").split(",").map((c) => c.trim() as CountryCode),
    language: "en",
    webhook: `${env.baseUrl}/api/plaid/webhook`,
    ...(process.env.PLAID_REDIRECT_URI ? { redirect_uri: process.env.PLAID_REDIRECT_URI } : {}),
  };

  try {
    if (body.item_id) {
      const [item] = await db()`select access_token_enc from fin.items where id = ${body.item_id}`;
      if (!item) return Response.json({ error: "unknown item" }, { status: 404 });
      const { data } = await plaid().linkTokenCreate({ ...base, access_token: decrypt(String(item.access_token_enc)) });
      return Response.json({ link_token: data.link_token });
    }
    // Banks/cards lead with transactions; brokerages lead with investments. The other is optional.
    const brokerage = body.kind === "brokerage";
    const { data } = await plaid().linkTokenCreate({
      ...base,
      products: [brokerage ? Products.Investments : Products.Transactions],
      optional_products: [brokerage ? Products.Transactions : Products.Investments],
      transactions: { days_requested: 730 },
    });
    return Response.json({ link_token: data.link_token });
  } catch (e) {
    return Response.json({ error: plaidErrorMessage(e) }, { status: 502 });
  }
}
