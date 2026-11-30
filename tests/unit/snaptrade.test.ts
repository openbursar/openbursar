// SnapTrade provider: request signing, auth headers, mapping and error handling. No database; fetch is faked.
import { applyTestEnv } from "../env.mjs";
applyTestEnv();

import { test, describe, afterEach } from "node:test";
import assert from "node:assert/strict";
import { canonicalJson, signRequest, signedGet, snaptradeProvider, activityIn, activityType, cashHoldings, positionIn, securityType, SNAPTRADE_BASE } from "../../lib/providers/snaptrade";
import { PROVIDERS, ProviderError } from "../../lib/providers";
import { ACCT_BRK, ACCT_IRA, AAPL, AAPL_CALL, CLIENT_ID, CONSUMER_KEY, baseWorld, installFakeSnaptrade } from "../helpers/fake-snaptrade";

const ctx = { config: {} as Record<string, never>, today: "2026-11-30", baseUrl: "" };
const creds = JSON.stringify({ clientId: CLIENT_ID, consumerKey: CONSUMER_KEY });
let fake: ReturnType<typeof installFakeSnaptrade> | undefined;
afterEach(() => { fake?.restore(); fake = undefined; });

describe("request signing", () => {
  // Expected values were computed independently (python hmac / openssl) from the canonical strings in
  // https://docs.snaptrade.com/docs/request-signatures, key "YOUR_CONSUMER_KEY".
  const KEY = "YOUR_CONSUMER_KEY";
  const Q = "clientId=YOUR_CLIENT_ID&timestamp=1715123456";

  test("canonical JSON sorts keys at every level and has no whitespace", () => {
    assert.equal(canonicalJson({ query: "q", content: { b: 1, a: { d: [3, { y: 1, x: 2 }], c: null } }, path: "/p" }),
      '{"content":{"a":{"c":null,"d":[3,{"x":2,"y":1}]},"b":1},"path":"/p","query":"q"}');
  });
  test("docs example (/symbols with a body) matches the independent HMAC", () => {
    assert.equal(signRequest(KEY, "/symbols", Q, { substring: "AAPL" }), "TIrAXRIywVDtud68tti2kh1fDmzi/2aNdmhABjvabMw=");
  });
  test("GET with no body signs content null", () => {
    assert.equal(signRequest(KEY, "/accounts/all", Q), "Od3Oa3stGTbYkQ+Ex4yeuqIf/1l5v9F6pEUVy5jPRts=");
    assert.equal(signRequest(KEY, "/accounts/all", Q, null), signRequest(KEY, "/accounts/all", Q));
  });
  test("extra query params are part of the signed query string, in the order sent", () => {
    const s = signedGet({ clientId: "YOUR_CLIENT_ID", consumerKey: KEY }, "/accounts/abc-123/transactions", { limit: 1000, offset: 0, startDate: "2026-11-01" }, 1715123456);
    assert.equal(s.url, `${SNAPTRADE_BASE}/accounts/abc-123/transactions?${Q}&limit=1000&offset=0&startDate=2026-11-01`);
    assert.equal(s.headers.Signature, "939rTdCHDgx9/roldr0zxmHB5/dcN11TZaLHdvKeXFc=");
    assert.equal(s.headers.Accept, "application/json");
  });
  test("always https on the fixed SnapTrade host; no userId/userSecret for Personal keys", () => {
    const s = signedGet({ clientId: "c", consumerKey: "k" }, "/accounts/all", {}, 1);
    const u = new URL(s.url);
    assert.equal(u.protocol, "https:");
    assert.equal(u.host, "api.snaptrade.com");
    assert.deepEqual([...u.searchParams.keys()], ["clientId", "timestamp"]);
  });
  test("odd characters are percent-encoded identically in the URL and the signed query", () => {
    const s = signedGet({ clientId: "a b&c'd(e)*!", consumerKey: "k" }, "/accounts/all", {}, 1);
    const q = s.url.split("?")[1];
    assert.equal(q, "clientId=a%20b%26c%27d%28e%29%2A%21&timestamp=1");
    assert.equal(new URL(s.url).search.slice(1), q); // the URL parser doesn't rewrite it
    assert.equal(s.headers.Signature, signRequest("k", "/accounts/all", q));
  });
});

describe("registration", () => {
  test("snaptrade is registered after the existing providers (order unchanged)", () => {
    assert.deepEqual(PROVIDERS.map((p) => p.id).slice(0, 5), ["plaid", "simplefin", "csv", "demo", "snaptrade"]);
    assert.equal(snaptradeProvider.connect.kind, "token");
    assert.equal(snaptradeProvider.capabilities.holdings, true);
    assert.equal(snaptradeProvider.capabilities.transactions, false);
  });
});

describe("mapping", () => {
  test("instrument kinds map onto our asset classes", () => {
    const m: Record<string, string> = {
      stock: "equity", preferred_stock: "equity", adr: "equity", etf: "etf", mutualfund: "mutual fund", bond: "fixed income",
      cash: "cash", crypto: "cryptocurrency", option: "derivative", future: "derivative", future_option: "derivative", cfd: "derivative", other: "other", whatever: "other",
    };
    for (const [k, v] of Object.entries(m)) assert.equal(securityType(k), v, k);
  });

  test("stock position: quantity, price, value and total cost basis (cost_basis is per unit)", () => {
    const m = positionIn("acct", { instrument: AAPL, units: "10", price: "190.5", cost_basis: "150", currency: "USD" }, "USD", "2026-11-30")!;
    assert.deepEqual(m.holding, { accountExternalId: "acct", securityExternalId: "inst-aapl", quantity: 10, price: 190.5, value: 1905, costBasis: 1500, currency: "USD" });
    assert.equal(m.security.externalId, "inst-aapl");
    assert.equal(m.security.ticker, "AAPL");
    assert.equal(m.security.type, "equity");
  });
  test("option positions apply the contract multiplier; missing cost basis stays null", () => {
    const m = positionIn("acct", { instrument: AAPL_CALL, units: "2", price: "3.5", cost_basis: null, currency: "USD" }, "USD")!;
    assert.equal(m.holding.value, 700);
    assert.equal(m.holding.costBasis, null);
    assert.equal(m.security.type, "derivative");
    assert.match(m.security.name!, /AAPL/);
  });
  test("short positions have negative quantity and value", () => {
    const m = positionIn("acct", { instrument: AAPL, units: "-3", price: "100", cost_basis: "90" }, "USD")!;
    assert.equal(m.holding.quantity, -3);
    assert.equal(m.holding.value, -300);
  });
  test("positions without an instrument or units are skipped", () => {
    assert.equal(positionIn("a", { units: "1" }, "USD"), null);
    assert.equal(positionIn("a", { instrument: AAPL, units: null }, "USD"), null);
  });

  test("cash becomes a CUR:<code> position and money market funds are not counted twice", () => {
    const { holdings, securities } = cashHoldings("acct", [{ currency: { code: "USD" }, cash: 2000 }],
      [{ instrument: { kind: "mutualfund", id: "m", symbol: "SPAXX" }, units: "1000", price: "1", cash_equivalent: true, currency: "USD" }], "USD");
    assert.equal(holdings.length, 1);
    assert.deepEqual(holdings[0], { accountExternalId: "acct", securityExternalId: "CUR:USD", quantity: 1000, price: 1, value: 1000, costBasis: 1000, currency: "USD" });
    assert.equal(securities[0].type, "cash");
    assert.equal(securities[0].ticker, "CUR:USD");
  });
  test("multi-currency balances give one cash position each; zero cash gives none; margin debt is negative", () => {
    const r = cashHoldings("a", [{ currency: { code: "USD" }, cash: -250.5 }, { currency: { code: "cad" }, cash: 80 }, { currency: { code: "EUR" }, cash: 0 }], [], "USD");
    assert.deepEqual(r.holdings.map((h) => [h.securityExternalId, h.value]), [["CUR:USD", -250.5], ["CUR:CAD", 80]]);
  });

  test("activity types", () => {
    const t = (x: string) => activityType(x);
    assert.deepEqual(t("BUY"), { type: "buy", subtype: "buy" });
    assert.deepEqual(t("SELL_TO_CLOSE"), { type: "sell", subtype: "sell to close" });
    assert.deepEqual(t("REI"), { type: "buy", subtype: "dividend reinvestment" });
    assert.deepEqual(t("DIVIDEND"), { type: "cash", subtype: "dividend" });
    assert.deepEqual(t("CONTRIBUTION"), { type: "cash", subtype: "contribution" });
    assert.deepEqual(t("WITHDRAWAL"), { type: "cash", subtype: "withdrawal" });
    assert.deepEqual(t("INTEREST"), { type: "cash", subtype: "interest" });
    assert.deepEqual(t("FEE"), { type: "fee", subtype: "fee" });
    assert.deepEqual(t("TAX"), { type: "fee", subtype: "tax" });
    assert.deepEqual(t("TRANSFER"), { type: "transfer", subtype: "transfer" });
    assert.deepEqual(t("SOMETHING_ODD"), { type: "other", subtype: "something odd" });
  });

  const act = (o: Record<string, unknown>) => ({ transaction_id: "x", type: "BUY", date: "2026-11-20T15:42:18.123456Z", description: "d", instrument: AAPL, priced_in: { kind: "cash", code: "usd" }, amount: "-1905", price: "190.5", units: "10", fee: "0", fx_rate: null, ...o });
  test("signs follow our convention without flipping: buy negative, sell and dividend positive", () => {
    const seen = new Map<string, number>();
    const buy = activityIn("a", act({}), seen)!.tx;
    assert.equal(buy.amount, -1905);
    assert.equal(buy.quantity, 10);
    assert.equal(buy.type, "buy");
    const sell = activityIn("a", act({ type: "SELL", amount: "500", units: "-2" }), seen)!.tx;
    assert.equal(sell.amount, 500);
    assert.equal(sell.quantity, -2);
    const div = activityIn("a", act({ transaction_id: "d", type: "DIVIDEND", amount: "12.4", units: "0", price: null }), seen)!.tx;
    assert.equal(div.amount, 12.4);
    assert.equal(div.quantity, null);
    assert.equal(div.price, null);
    assert.equal(div.subtype, "dividend");
  });
  test("date is the UTC date; ids are namespaced by account; currency from priced_in; fees are positive", () => {
    const m = activityIn("acct1", act({ fee: "-1.5" }), new Map())!;
    assert.equal(m.tx.date, "2026-11-20");
    assert.equal(m.tx.externalId, "acct1:x");
    assert.equal(m.tx.currency, "USD");
    assert.equal(m.tx.fees, 1.5);
    assert.equal(m.tx.securityExternalId, "inst-aapl");
    assert.equal(m.security?.ticker, "AAPL");
  });
  test("activities without an instrument (deposits, fees) have no security", () => {
    const m = activityIn("a", act({ instrument: null, type: "CONTRIBUTION", amount: "1000", units: "0" }), new Map())!;
    assert.equal(m.tx.securityExternalId, null);
    assert.equal(m.security, null);
    assert.equal(m.tx.amount, 1000);
  });
  test("missing transaction_id gives a stable id; identical rows get distinct ids", () => {
    const rows = [act({ transaction_id: null }), act({ transaction_id: null })];
    const a = rows.map((r) => activityIn("a", r, new Map())!.tx.externalId);
    assert.equal(a[0], a[1]); // fresh counter: same row, same id (re-sync is idempotent)
    const seen = new Map<string, number>();
    const b = rows.map((r) => activityIn("a", r, seen)!.tx.externalId);
    assert.deepEqual(b.slice(0, 1), [a[0]]);
    assert.notEqual(b[0], b[1]);
  });
  test("a row without a usable date is dropped", () => {
    assert.equal(activityIn("a", act({ date: "nope" }), new Map()), null);
  });
});

describe("complete()", () => {
  test("validates with a real signed call and returns an encrypted-by-core secret and a stable hash id", async () => {
    fake = installFakeSnaptrade(baseWorld());
    const c = await snaptradeProvider.complete(ctx, { client_id: ` ${CLIENT_ID} `, consumer_key: CONSUMER_KEY });
    assert.equal(fake.calls.length, 1);
    assert.equal(fake.calls[0].path, "/accounts/all");
    assert.equal(fake.calls[0].signatureOk, true);
    assert.deepEqual(JSON.parse(c.secret!), { clientId: CLIENT_ID, consumerKey: CONSUMER_KEY });
    assert.match(c.externalId, /^[0-9a-f]{32}$/);
    assert.ok(!c.externalId.includes(CONSUMER_KEY));
    fake.restore();
    fake = installFakeSnaptrade(baseWorld(), { clientId: CLIENT_ID, consumerKey: "other-key" });
    const again = await snaptradeProvider.complete(ctx, { client_id: CLIENT_ID, consumer_key: "other-key" });
    assert.equal(again.externalId, c.externalId); // the same Client ID is the same connection, so rotating the key re-links
  });
  test("wrong credentials: a clear error that never contains the key", async () => {
    fake = installFakeSnaptrade(baseWorld());
    await assert.rejects(snaptradeProvider.complete(ctx, { client_id: CLIENT_ID, consumer_key: "wrong-secret-key" }), (e: unknown) => {
      assert.ok(e instanceof ProviderError);
      assert.equal(e.code, "AUTH");
      assert.ok(e.needsReauth);
      assert.ok(!`${e.message} ${e.hint}`.includes("wrong-secret-key"));
      assert.match(e.hint!, /Client ID and Consumer Key/);
      return true;
    });
  });
  test("missing or odd-looking input is rejected before any request", async () => {
    fake = installFakeSnaptrade(baseWorld());
    for (const p of [{}, { client_id: "x" }, { client_id: "x", consumer_key: "" }, { client_id: "has space", consumer_key: "k" }, { client_id: 5, consumer_key: "k" }]) {
      await assert.rejects(snaptradeProvider.complete(ctx, p as Record<string, unknown>), ProviderError);
    }
    assert.equal(fake.calls.length, 0);
  });
});

describe("sync()", () => {
  const conn = (cursor: unknown = null) => ({ externalId: "x", secret: creds, cursor });

  test("maps accounts, holdings (with cash), securities and activity; every request is validly signed", async () => {
    fake = installFakeSnaptrade(baseWorld());
    const b = await snaptradeProvider.sync(ctx, conn());
    assert.ok(fake.calls.length > 0 && fake.calls.every((c) => c.signatureOk));
    assert.equal(b.status, "ok");
    assert.deepEqual(b.warnings, []);
    assert.equal(b.transactions, undefined);
    // paper and deposit accounts are skipped
    assert.deepEqual(b.accounts.map((a) => a.externalId), [ACCT_BRK, ACCT_IRA]);
    const brk = b.accounts[0];
    assert.deepEqual([brk.type, brk.current, brk.currency, brk.mask, brk.name, brk.officialName], ["investment", 5980, "USD", "5521", "Individual Brokerage", "Individual"]);
    assert.equal(b.accounts[1].name, "ROTH IRA");
    const sum = (id: string) => b.holdings!.filter((h) => h.accountExternalId === id).reduce((t, h) => t + (h.value ?? 0), 0);
    assert.equal(sum(ACCT_BRK), 5980); // allocation adds up to the account total, MMF not double counted
    assert.equal(sum(ACCT_IRA), 6250.5);
    assert.ok(b.holdings!.some((h) => h.securityExternalId === "CUR:USD" && h.accountExternalId === ACCT_IRA && h.value === 250.5));
    const sec = new Map(b.securities!.map((s) => [s.externalId, s]));
    assert.equal(sec.get("CUR:USD")!.type, "cash");
    assert.equal(sec.get("inst-vti")!.type, "etf");
    assert.equal(sec.get("inst-aapl-call")!.type, "derivative");
    assert.equal(b.investmentTransactions!.length, 5);
    assert.deepEqual(b.cursor, { activity: { [ACCT_BRK]: "2026-11-30", [ACCT_IRA]: "2026-11-30" } });
  });

  test("first sync asks for all history; later syncs ask from the last sync minus 7 days", async () => {
    fake = installFakeSnaptrade(baseWorld());
    await snaptradeProvider.sync(ctx, conn());
    const first = fake.calls.filter((c) => c.path.endsWith("/transactions"));
    assert.ok(first.every((c) => !("startDate" in c.params)));
    fake.calls.length = 0;
    const b = await snaptradeProvider.sync(ctx, conn({ activity: { [ACCT_BRK]: "2026-11-25" } }));
    const byAcct = (id: string) => fake!.calls.find((c) => c.path === `/accounts/${id}/transactions`)!;
    assert.equal(byAcct(ACCT_BRK).params.startDate, "2026-11-18");
    assert.equal(byAcct(ACCT_IRA).params.startDate, undefined); // new account: full history
    assert.equal(b.investmentTransactions!.length, 2); // only the 11-20 buy and 11-18 sell are inside the window (from 2026-11-18)
    assert.deepEqual(Object.keys((b.cursor as { activity: object }).activity).sort(), [ACCT_BRK, ACCT_IRA].sort());
  });

  test("activity is paged", async () => {
    const w = baseWorld();
    w.activities[ACCT_BRK] = Array.from({ length: 2300 }, (_, i) => ({
      transaction_id: `p${i}`, type: "INTEREST", date: "2026-10-01T00:00:00Z", description: "i", instrument: null, priced_in: { kind: "cash", code: "USD" }, amount: "0.01", price: null, units: "0", fee: "0", fx_rate: null,
    }));
    fake = installFakeSnaptrade(w);
    const b = await snaptradeProvider.sync(ctx, conn());
    assert.equal(b.investmentTransactions!.length, 2300);
    assert.equal(fake.calls.filter((c) => c.path === `/accounts/${ACCT_BRK}/transactions`).length, 3);
  });

  test("a failing account becomes a warning and keeps its old data; the other account still syncs", async () => {
    const w = baseWorld();
    w.override = (path) => (path === `/accounts/${ACCT_BRK}/positions/all` ? { status: 500, body: { detail: "brokerage down" } } : undefined);
    fake = installFakeSnaptrade(w);
    const b = await snaptradeProvider.sync(ctx, conn());
    assert.deepEqual(b.accounts.map((a) => a.externalId), [ACCT_IRA]);
    assert.equal(b.warnings!.length, 1);
    assert.match(b.warnings![0], /Individual Brokerage \(holdings\).*HTTP 500.*brokerage down/);
    assert.equal(b.status, "ok");
  });

  test("a failing activity fetch is a warning; holdings still sync and the cursor doesn't advance for it", async () => {
    const w = baseWorld();
    w.override = (path) => (path === `/accounts/${ACCT_BRK}/transactions` ? { status: 503, body: { detail: "busy" } } : undefined);
    fake = installFakeSnaptrade(w);
    const b = await snaptradeProvider.sync(ctx, conn({ activity: { [ACCT_BRK]: "2026-11-20" } }));
    assert.equal(b.accounts.length, 2);
    assert.match(b.warnings![0], /activity/);
    assert.equal((b.cursor as { activity: Record<string, string> }).activity[ACCT_BRK], "2026-11-20");
    assert.equal((b.cursor as { activity: Record<string, string> }).activity[ACCT_IRA], "2026-11-30");
  });

  test("a disabled brokerage connection (HTTP 402) is a warning and flags needs_reauth", async () => {
    const w = baseWorld();
    w.override = (path) => (path === `/accounts/${ACCT_IRA}/balances` ? { status: 402, body: { detail: "Unable to sync with brokerage account because the connection is disabled.", code: 3003 } } : undefined);
    fake = installFakeSnaptrade(w);
    const b = await snaptradeProvider.sync(ctx, conn());
    assert.equal(b.status, "needs_reauth");
    assert.match(b.warnings![0], /disabled.*Reconnect this brokerage in your SnapTrade dashboard/);
    assert.deepEqual(b.accounts.map((a) => a.externalId), [ACCT_BRK]);
  });

  test("401 -> needs_reauth error; 429 -> plain rate-limit error", async () => {
    fake = installFakeSnaptrade(baseWorld(), { clientId: CLIENT_ID, consumerKey: "a-different-key" });
    await assert.rejects(snaptradeProvider.sync(ctx, conn()), (e: unknown) => e instanceof ProviderError && e.code === "AUTH" && e.needsReauth && !String(e.message + e.hint).includes(CONSUMER_KEY));
    fake.restore();
    const w = baseWorld();
    w.override = (path) => (path.endsWith("/balances") ? { status: 429, body: { detail: "Request was throttled. Expected available in 7 seconds.", status_code: 429, code: "0000" } } : undefined);
    fake = installFakeSnaptrade(w);
    await assert.rejects(snaptradeProvider.sync(ctx, conn()), (e: unknown) => e instanceof ProviderError && e.code === "RATE_LIMIT" && !e.needsReauth && /rate limit.*7 seconds/.test(e.message));
  });

  test("no investment accounts yet: a helpful warning, not a failure", async () => {
    const w = baseWorld();
    w.accounts = [];
    fake = installFakeSnaptrade(w);
    const b = await snaptradeProvider.sync(ctx, conn());
    assert.deepEqual(b.accounts, []);
    assert.match(b.warnings![0], /Link a brokerage/);
  });

  test("missing stored credentials -> needs_reauth", async () => {
    await assert.rejects(snaptradeProvider.sync(ctx, { externalId: "x", secret: null, cursor: null }), (e: unknown) => e instanceof ProviderError && e.needsReauth);
    await assert.rejects(snaptradeProvider.sync(ctx, { externalId: "x", secret: "not json", cursor: null }), ProviderError);
  });

  test("disconnect is a no-op (it must not delete the user's SnapTrade brokerage connections)", async () => {
    fake = installFakeSnaptrade(baseWorld());
    await snaptradeProvider.disconnect!(ctx, conn());
    assert.equal(fake.calls.length, 0);
  });
});
