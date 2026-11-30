// Spike-only probes (owner-password gated). They answer platform questions on the real runtime; none ship in the product.
import { Configuration, PlaidApi, PlaidEnvironments } from "plaid/legacy";
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes, timingSafeEqual, createHash } from "node:crypto";

export async function probe(name: string, req: Request, env: { DB: D1Database }): Promise<Response> {
  const url = new URL(req.url);
  switch (name) {
    case "burn": {
      // CPU burn: iteration count (Date.now() is frozen between I/O in workerd, so a time-based loop would not work).
      const n = Number(url.searchParams.get("n") ?? 1e6);
      let x = 1;
      for (let i = 0; i < n; i++) x = (x * 1664525 + 1013904223 + Math.sqrt(i)) % 4294967296;
      return Response.json({ n, x });
    }
    case "subrequests": {
      // How many outbound fetches can one invocation make? (free plan: 50, paid: 10000 [1000 by default earlier])
      const n = Number(url.searchParams.get("n") ?? 10);
      let ok = 0, err: string | null = null;
      for (let i = 0; i < n; i++) {
        try { const r = await fetch(`https://api.cloudflare.com/cdn-cgi/trace?i=${i}`); await r.text(); ok++; } catch (e) { err = String(e); break; }
      }
      return Response.json({ n, ok, err });
    }
    case "d1queries": {
      // Do D1 queries count as subrequests? Run n separate (non-batched) queries.
      const n = Number(url.searchParams.get("n") ?? 10);
      let ok = 0, err: string | null = null;
      for (let i = 0; i < n; i++) {
        try { await env.DB.prepare("select ?1 as i").bind(i).first(); ok++; } catch (e) { err = String(e); break; }
      }
      return Response.json({ n, ok, err });
    }
    case "plaid": {
      // plaid/legacy (axios) on workerd: call a real endpoint with fake credentials; a Plaid JSON error proves the HTTP stack works.
      const cfg = new Configuration({ basePath: PlaidEnvironments.sandbox, baseOptions: { headers: { "PLAID-CLIENT-ID": "x", "PLAID-SECRET": "y" } } });
      const api = new PlaidApi(cfg);
      try {
        const r = await api.institutionsGet({ count: 1, offset: 0, country_codes: ["US" as never] });
        return Response.json({ ok: true, status: r.status });
      } catch (e: any) {
        return Response.json({ threw: true, message: String(e?.message), code: e?.code, httpStatus: e?.response?.status, plaidError: e?.response?.data?.error_code ?? null });
      }
    }
    case "plaidsandbox": {
      // Real Plaid Sandbox round trip through plaid/legacy on workerd. The secret is injected by the dev proxy as a
      // header, so only the placeholder is sent from here (works from local `wrangler dev` only).
      const cfg = new Configuration({ basePath: url.searchParams.get("base") ?? PlaidEnvironments.sandbox, baseOptions: { headers: { "PLAID-CLIENT-ID": "6b0d523f7a73ed000f07d059", "PLAID-SECRET": "proxy-injected" } } });
      const api = new PlaidApi(cfg);
      const t: Record<string, number> = {};
      const time = async <T>(k: string, f: () => Promise<T>) => { const s = Date.now(); try { return await f(); } finally { t[k] = Date.now() - s; } };
      try {
        const pt = await time("public_token_create", () => api.sandboxPublicTokenCreate({ institution_id: "ins_109508", initial_products: ["transactions", "investments"] as never }));
        const ex = await time("token_exchange", () => api.itemPublicTokenExchange({ public_token: pt.data.public_token }));
        const at = ex.data.access_token;
        await new Promise((r) => setTimeout(r, 3000)); // let sandbox generate transactions
        const acc = await time("accounts_get", () => api.accountsGet({ access_token: at }));
        const tx = await time("transactions_sync", () => api.transactionsSync({ access_token: at, count: 500 }));
        const inv = await time("investments_holdings", () => api.investmentsHoldingsGet({ access_token: at }));
        const invtx = await time("investments_transactions", () => api.investmentsTransactionsGet({ access_token: at, start_date: "2026-01-01", end_date: "2026-11-30" }));
        const rec = await time("recurring", () => api.transactionsRecurringGet({ access_token: at, account_ids: acc.data.accounts.map((a) => a.account_id) })).catch((e: any) => ({ data: { error: e?.response?.data?.error_code ?? String(e) } }));
        await api.itemRemove({ access_token: at });
        return Response.json({ ok: true, accounts: acc.data.accounts.length, added: tx.data.added.length, has_more: tx.data.has_more, holdings: inv.data.holdings.length,
          securities: inv.data.securities.length, inv_tx: invtx.data.investment_transactions.length, recurring: rec.data, ms: t, bytes_tx: JSON.stringify(tx.data).length });
      } catch (e: any) {
        return Response.json({ ok: false, message: String(e?.message), status: e?.response?.status, data: e?.response?.data ?? null, ms: t });
      }
    }
    case "crypto": {
      // node:crypto under nodejs_compat: HKDF + AES-256-GCM + timingSafeEqual + sha256, as lib/crypto.ts uses them.
      const key = Buffer.from(hkdfSync("sha256", Buffer.from("master-secret"), "openbursar", "encryption", 32));
      const iv = randomBytes(12);
      const c = createCipheriv("aes-256-gcm", key, iv);
      const ct = Buffer.concat([c.update("plaid-access-token-123", "utf8"), c.final()]);
      const tag = c.getAuthTag();
      const d = createDecipheriv("aes-256-gcm", key, iv);
      d.setAuthTag(tag);
      const pt = Buffer.concat([d.update(ct), d.final()]).toString("utf8");
      const a = createHash("sha256").update("a").digest(), b = createHash("sha256").update("a").digest();
      return Response.json({ roundTrip: pt, keyHex: key.toString("hex").slice(0, 16), timingSafeEqual: timingSafeEqual(a, b), tagLen: tag.length });
    }
    case "raw": {
      // Run raw SQL against D1 with NO validator, to learn what the platform itself allows. mode=plain|pragma|batch
      const sql = await req.text();
      const mode = url.searchParams.get("mode") ?? "plain";
      try {
        if (mode === "pragma") {
          const r = await env.DB.batch([env.DB.prepare("pragma query_only = 1"), env.DB.prepare(sql), env.DB.prepare("pragma query_only = 0")]);
          return Response.json({ ok: true, results: r.map((x) => ({ rows: x.results?.slice(0, 5), meta: x.meta })) });
        }
        if (mode === "exec") { const r = await env.DB.exec(sql); return Response.json({ ok: true, r }); }
        const r = await env.DB.prepare(sql).all();
        return Response.json({ ok: true, rows: r.results?.slice(0, 5), meta: r.meta });
      } catch (e) {
        return Response.json({ ok: false, error: String((e as Error).message) });
      }
    }
  }
  return new Response("unknown probe", { status: 404 });
}
