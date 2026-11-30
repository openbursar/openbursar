import { after } from "next/server";
import { decodeProtectedHeader, importJWK, jwtVerify, type JWK } from "jose";
import { db } from "@/lib/db";
import { safeEqual, sha256hex } from "@/lib/crypto";
import { plaid } from "@/lib/plaid";
import { syncAll } from "@/lib/sync";

export const maxDuration = 300;

const keyCache = new Map<string, CryptoKey | Uint8Array>();

/** Verify Plaid's signed webhook (ES256 JWT over the SHA-256 of the body). */
async function verify(req: Request, body: string): Promise<boolean> {
  const token = req.headers.get("plaid-verification");
  if (!token) return false;
  try {
    const { alg, kid } = decodeProtectedHeader(token);
    if (alg !== "ES256" || !kid) return false;
    if (!/^[\w-]{8,128}$/.test(kid)) return false;
    let key = keyCache.get(kid);
    if (!key) {
      if (keyCache.size > 20) keyCache.clear(); // keys rotate rarely; keep the cache bounded
      const { data } = await plaid().webhookVerificationKeyGet({ key_id: kid });
      key = await importJWK(data.key as unknown as JWK, "ES256");
      keyCache.set(kid, key);
    }
    const { payload } = await jwtVerify(token, key, { maxTokenAge: "5 min" });
    return typeof payload.request_body_sha256 === "string" && safeEqual(payload.request_body_sha256, sha256hex(body));
  } catch {
    return false;
  }
}

export async function POST(req: Request) {
  const body = await req.text();
  if (!(await verify(req, body))) return new Response("invalid signature", { status: 401 });
  const evt = JSON.parse(body) as { webhook_type: string; webhook_code: string; item_id: string; error?: { error_code?: string; error_message?: string } };
  const sql = db();
  const [item] = await sql`select id from fin.items where plaid_item_id = ${evt.item_id}`;
  if (!item) return Response.json({ ok: true, ignored: "unknown item" });
  const itemId = String(item.id);
  const kind = `${evt.webhook_type}:${evt.webhook_code}`;

  switch (kind) {
    case "TRANSACTIONS:SYNC_UPDATES_AVAILABLE":
    case "HOLDINGS:DEFAULT_UPDATE":
    case "INVESTMENTS_TRANSACTIONS:DEFAULT_UPDATE":
      after(() => syncAll("webhook", { itemId }));
      break;
    case "TRANSACTIONS:RECURRING_TRANSACTIONS_UPDATE":
      after(() => syncAll("webhook", { itemId, recurring: true }));
      break;
    case "ITEM:ERROR":
    case "ITEM:PENDING_EXPIRATION":
    case "ITEM:PENDING_DISCONNECT":
      await sql`update fin.items set status = 'login_required',
        error = ${evt.error?.error_message ?? evt.webhook_code} where id = ${itemId}`;
      break;
    case "ITEM:LOGIN_REPAIRED":
      await sql`update fin.items set status = 'ok', error = null where id = ${itemId}`;
      after(() => syncAll("webhook", { itemId }));
      break;
  }
  return Response.json({ ok: true });
}
