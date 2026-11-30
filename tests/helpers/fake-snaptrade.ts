// A fake SnapTrade API for tests: replaces globalThis.fetch, VERIFIES the request signature independently of the
// provider's own signing code (Node crypto, straight from the docs), and serves documented response shapes.
import { createHmac } from "node:crypto";
import { _internals } from "../../lib/providers/snaptrade";

export const CLIENT_ID = "TEST-CLIENT-ID";
export const CONSUMER_KEY = "test-consumer-key-do-not-leak";
export const FIXED_TS = 1_764_460_800; // 2025-11-30T00:00:00Z

export const ACCT_BRK = "11111111-1111-4111-8111-111111111111";
export const ACCT_IRA = "22222222-2222-4222-8222-222222222222";

export type Call = { path: string; query: string; params: Record<string, string>; signatureOk: boolean };
export type Reply = { status: number; body: unknown } | undefined;
type World = {
  accounts: unknown[];
  positions: Record<string, unknown[]>;
  balances: Record<string, unknown[]>;
  activities: Record<string, Record<string, unknown>[]>;
  /** Return a Reply to override the normal answer for a request. */
  override?: (path: string, params: Record<string, string>) => Reply;
};

const inst = (kind: string, id: string, symbol: string, extra: Record<string, unknown> = {}) => ({ kind, id, symbol, raw_symbol: symbol, currency: "USD", ...extra });
export const AAPL = inst("stock", "inst-aapl", "AAPL");
export const VTI = inst("etf", "inst-vti", "VTI");
export const SPAXX = inst("mutualfund", "inst-spaxx", "SPAXX");
export const VXUS = inst("etf", "inst-vxus", "VXUS");
export const AAPL_CALL = {
  kind: "option", id: "inst-aapl-call", symbol: "AAPL  261218C00200000", option_type: "CALL", strike_price: "200",
  expiration_date: "2026-12-18", multiplier: "100", underlying: { symbol: "AAPL" },
};

export function baseWorld(): World {
  return {
    accounts: [
      { kind: "investment", id: ACCT_BRK, connection_id: "c1", status: "open", display_name: "Individual Brokerage", masked_account_number: "****5521", raw_type: "Individual", is_paper: false, cash_or_margin: "margin", sync_status: {}, net_value: { amount: 5980, currency: "USD" } },
      { kind: "investment", id: ACCT_IRA, connection_id: "c2", status: "open", display_name: null, masked_account_number: "****7740", raw_type: "ROTH IRA", is_paper: false, sync_status: {}, net_value: { amount: 6250.5, currency: "USD" } },
      { kind: "investment", id: "33333333-3333-4333-8333-333333333333", connection_id: "c1", status: "open", display_name: "Paper", masked_account_number: "****0001", is_paper: true, sync_status: {}, net_value: { amount: 100000, currency: "USD" } },
      { kind: "deposit", id: "44444444-4444-4444-8444-444444444444", connection_id: "c1", status: "open", display_name: "Cash Management", masked_account_number: "****9999", sync_status: {}, net_value: { amount: 10, currency: "USD" } },
    ],
    positions: {
      [ACCT_BRK]: [
        { instrument: AAPL, units: "10", price: "190.5", cost_basis: "150", currency: "USD" },
        { instrument: VTI, units: "5.5", price: "250", cost_basis: "200", currency: "USD" },
        { instrument: SPAXX, units: "1000", price: "1", cost_basis: "1", currency: "USD", cash_equivalent: true },
        { instrument: AAPL_CALL, units: "2", price: "3.5", cost_basis: "2", currency: "USD" },
      ],
      [ACCT_IRA]: [{ instrument: VXUS, units: "100", price: "60", cost_basis: "50", currency: "USD" }],
    },
    balances: {
      [ACCT_BRK]: [{ currency: { id: "x", code: "USD", name: "US Dollar" }, cash: 2000, buying_power: 2000 }], // includes the 1000 in SPAXX
      [ACCT_IRA]: [{ currency: { code: "USD" }, cash: 250.5, buying_power: 250.5 }],
    },
    activities: {
      [ACCT_BRK]: [
        { transaction_id: "t-buy", type: "BUY", date: "2026-11-20T00:00:00Z", description: "Bought 10 AAPL", instrument: AAPL, priced_in: { kind: "cash", code: "USD" }, amount: "-1905", price: "190.5", units: "10", fee: "0", fx_rate: null },
        { transaction_id: "t-sell", type: "SELL", date: "2026-11-18T00:00:00Z", description: "Sold 2 VTI", instrument: VTI, priced_in: { kind: "cash", code: "USD" }, amount: "500", price: "250", units: "-2", fee: "0.02", fx_rate: null },
        { transaction_id: "t-div", type: "DIVIDEND", date: "2026-11-10T00:00:00Z", description: "VTI dividend", instrument: VTI, priced_in: { kind: "cash", code: "USD" }, amount: "12.4", price: null, units: "0", fee: "0", fx_rate: null },
        { transaction_id: "t-fee", type: "FEE", date: "2026-11-02T00:00:00Z", description: "Account fee", instrument: null, priced_in: { kind: "cash", code: "USD" }, amount: "-1.5", price: null, units: "0", fee: "1.5", fx_rate: null },
        { transaction_id: "t-old", type: "CONTRIBUTION", date: "2024-03-01T00:00:00Z", description: "Deposit", instrument: null, priced_in: { kind: "cash", code: "USD" }, amount: "1000", price: null, units: "0", fee: "0", fx_rate: null },
      ],
      [ACCT_IRA]: [],
    },
  };
}

/** Install the fake. Returns the call log and a restore function. */
export function installFakeSnaptrade(world: World, creds = { clientId: CLIENT_ID, consumerKey: CONSUMER_KEY }) {
  const calls: Call[] = [];
  const realFetch = globalThis.fetch;
  const realNow = _internals.nowSeconds;
  _internals.nowSeconds = () => FIXED_TS;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    const query = url.search.slice(1);
    const headers = new Headers(init?.headers);
    // Independent re-computation of the documented signature: sorted-key compact JSON, HMAC-SHA256, base64.
    const payload = `{"content":null,"path":${JSON.stringify(url.pathname)},"query":${JSON.stringify(query)}}`;
    const expected = createHmac("sha256", creds.consumerKey).update(payload).digest("base64");
    const params = Object.fromEntries(url.searchParams);
    const signatureOk = url.protocol === "https:" && url.host === "api.snaptrade.com" && headers.get("signature") === expected
      && params.clientId === creds.clientId && /^\d+$/.test(params.timestamp ?? "") && !("userId" in params) && !("userSecret" in params)
      && (init?.method ?? "GET") === "GET";
    calls.push({ path: url.pathname, query, params, signatureOk });
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (!signatureOk) return json(401, { detail: "Unable to verify signature sent", code: "1076" });

    const o = world.override?.(url.pathname, params);
    if (o) return json(o.status, o.body);
    if (url.pathname === "/accounts/all") return json(200, { results: world.accounts });
    const m = /^\/accounts\/([^/]+)\/(positions\/all|balances|transactions)$/.exec(url.pathname);
    if (!m) return json(404, { detail: "not found" });
    const [, id, what] = m;
    if (what === "positions/all") return json(200, { results: world.positions[id] ?? [], data_freshness: { as_of: "2026-11-30T14:30:00.000Z" } });
    if (what === "balances") return json(200, world.balances[id] ?? []);
    const all = (world.activities[id] ?? []).filter((a) => !params.startDate || String(a.date).slice(0, 10) >= params.startDate);
    const offset = Number(params.offset ?? 0), limit = Number(params.limit ?? 1000);
    return json(200, { data: all.slice(offset, offset + limit), pagination: { offset, limit, total: all.length } });
  }) as typeof fetch;
  return {
    calls,
    restore() { globalThis.fetch = realFetch; _internals.nowSeconds = realNow; },
  };
}
