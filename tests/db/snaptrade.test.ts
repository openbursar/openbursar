// SnapTrade end to end: fake API -> snaptradeProvider -> syncAll -> database -> the queries the Investments page uses.
import { closeDb, count, resetData, today } from "../helpers/db";
import { test, describe, beforeEach, afterEach, after } from "node:test";
import assert from "node:assert/strict";
import { db } from "../../lib/db";
import { decrypt } from "../../lib/crypto";
import { snaptradeProvider } from "../../lib/providers/snaptrade";
import { createConnection, disconnectConnection, syncAll } from "../../lib/sync";
import * as q from "../../lib/queries";
import { ACCT_BRK, ACCT_IRA, CLIENT_ID, CONSUMER_KEY, baseWorld, installFakeSnaptrade } from "../helpers/fake-snaptrade";

after(closeDb);
let fake: ReturnType<typeof installFakeSnaptrade>;
let world = baseWorld();
beforeEach(async () => { await resetData(); world = baseWorld(); fake = installFakeSnaptrade(world); });
afterEach(() => fake.restore());

const ctx = () => ({ config: {} as Record<string, never>, today: today(), baseUrl: "" });
async function connect() {
  const c = await snaptradeProvider.complete(ctx(), { client_id: CLIENT_ID, consumer_key: CONSUMER_KEY });
  return createConnection("snaptrade", c);
}
const conn = async (id: string) => (await db()`select * from fin.connections where id = ${id}`)[0];

describe("SnapTrade sync into the database", () => {
  test("first sync writes accounts, holdings (with cash), snapshots and investment activity", async () => {
    const id = await connect();
    const [r] = await syncAll("connect", { connectionId: id });
    assert.deepEqual(r.errors, []);
    assert.equal(r.provider, "snaptrade");
    assert.equal(r.accounts, 2);
    assert.equal(r.transactions, undefined);
    assert.equal(r.investment_transactions, 5);

    // accounts: investment, balance = total value
    const accts = await db()`select name, type, current_balance::float8 as bal, currency, mask from fin.accounts order by name`;
    assert.deepEqual(accts.map((a) => [a.name, a.type, a.bal, a.currency, a.mask]), [
      ["Individual Brokerage", "investment", 5980, "USD", "5521"],
      ["ROTH IRA", "investment", 6250.5, "USD", "7740"],
    ]);

    // agent.holdings: latest positions incl. the cash position, ticker/type/cost basis
    const h = await db()`select account, ticker, security_type, quantity::float8 as qty, price::float8 as price, value::float8 as value, cost_basis::float8 as cost from agent.holdings order by account, ticker`;
    const row = (acct: string, t: string) => h.find((x) => x.account === acct && x.ticker === t)!;
    assert.equal(h.length, 7); // AAPL, VTI, SPAXX, call, CUR:USD | VXUS, CUR:USD
    assert.deepEqual([row("Individual Brokerage", "AAPL").value, row("Individual Brokerage", "AAPL").cost, row("Individual Brokerage", "AAPL").security_type], [1905, 1500, "equity"]);
    assert.equal(row("Individual Brokerage", "VTI").security_type, "etf");
    assert.equal(row("Individual Brokerage", "SPAXX").security_type, "mutual fund");
    assert.equal(row("Individual Brokerage", "AAPL  261218C00200000").value, 700);
    assert.equal(row("Individual Brokerage", "AAPL  261218C00200000").security_type, "derivative");
    assert.deepEqual([row("Individual Brokerage", "CUR:USD").value, row("Individual Brokerage", "CUR:USD").security_type, row("Individual Brokerage", "CUR:USD").price], [1000, "cash", 1]);
    assert.equal(row("ROTH IRA", "CUR:USD").value, 250.5);
    const total = (a: string) => h.filter((x) => x.account === a).reduce((t, x) => t + x.value, 0);
    assert.equal(total("Individual Brokerage"), 5980);
    assert.equal(total("ROTH IRA"), 6250.5);

    // portfolio_value_daily equals the account totals
    const pv = await db()`select account, value::float8 as value, cost_basis::float8 as cost from agent.portfolio_value_daily where date = ${today()} order by account`;
    assert.deepEqual(pv.map((p) => [p.account, p.value]), [["Individual Brokerage", 5980], ["ROTH IRA", 6250.5]]);
    assert.equal(await count("balance_snapshots"), 2);

    // investment transactions: negative = cash out
    const t = await db()`select type, subtype, ticker, quantity::float8 as qty, amount::float8 as amount, fees::float8 as fees, currency, date::text as date from agent.investment_transactions order by date desc`;
    assert.equal(t.length, 5);
    const byType = (ty: string, st?: string) => t.find((x) => x.type === ty && (!st || x.subtype === st))!;
    assert.deepEqual([byType("buy").amount, byType("buy").qty, byType("buy").ticker, byType("buy").date, byType("buy").currency], [-1905, 10, "AAPL", "2026-11-20", "USD"]);
    assert.deepEqual([byType("sell").amount, byType("sell").qty, byType("sell").fees], [500, -2, 0.02]);
    assert.equal(byType("cash", "dividend").amount, 12.4);
    assert.equal(byType("fee").amount, -1.5);
    assert.equal(byType("cash", "contribution").amount, 1000);
    assert.equal(await count("transactions"), 0); // no bank transactions

    const c = await conn(id);
    assert.equal(c.status, "ok");
    assert.equal(c.error, null);
    assert.deepEqual(c.cursor, { activity: { [ACCT_BRK]: today(), [ACCT_IRA]: today() } });
    assert.ok(fake.calls.every((x) => x.signatureOk));
  });

  test("the credentials are stored encrypted and never appear in the sync results", async () => {
    const id = await connect();
    const results = await syncAll("connect", { connectionId: id });
    const c = await conn(id);
    assert.ok(!String(c.secret_enc).includes(CONSUMER_KEY));
    assert.deepEqual(JSON.parse(decrypt(c.secret_enc)), { clientId: CLIENT_ID, consumerKey: CONSUMER_KEY });
    const all = JSON.stringify([results, c.error, await db()`select summary from fin.sync_runs`]);
    assert.ok(!all.includes(CONSUMER_KEY));
  });

  test("the Investments page queries return sane values", async () => {
    await syncAll("connect", { connectionId: await connect() });
    const pos = await q.holdings();
    assert.equal(pos.total_value, 12230.5);
    assert.equal(pos.rows.length, 7);
    assert.ok(pos.rows.every((r) => Number(r.value) !== 0 && r.ticker));
    const pct = pos.rows.reduce((t, r) => t + Number(r.allocation_pct), 0);
    assert.ok(Math.abs(pct - 100) < 0.1, `allocation sums to ${pct}`);
    const byType = await q.holdings({ group_by: "security_type" });
    const m = Object.fromEntries(byType.rows.map((r) => [String(r.key), Number(r.value)]));
    assert.deepEqual(m, { equity: 1905, etf: 1375 + 6000, "mutual fund": 1000, derivative: 700, cash: 1250.5 });
    assert.equal(byType.total_value, 12230.5);
    const hist = await q.portfolioHistory({ interval: "day" });
    assert.equal(hist.series.length, 1);
    assert.equal(Number(hist.series[0].value), 12230.5);
    const act = await q.investmentActivity({});
    assert.equal(act.activity.length, 5);
    const nw = await q.holdings({ account_id: String((await db()`select id from fin.accounts where name = 'ROTH IRA'`)[0].id) });
    assert.equal(nw.total_value, 6250.5);
  });

  test("a second sync is idempotent, picks up changes and fetches only the recent activity window", async () => {
    const id = await connect();
    await syncAll("connect", { connectionId: id });
    fake.calls.length = 0;
    // VTI sold out, a new dividend arrives
    world.positions[ACCT_BRK] = (world.positions[ACCT_BRK] as { instrument: { symbol: string } }[]).filter((p) => p.instrument.symbol !== "VTI");
    world.balances[ACCT_BRK] = [{ currency: { code: "USD" }, cash: 3375 }];
    (world.accounts[0] as { net_value: { amount: number } }).net_value.amount = 5980;
    world.activities[ACCT_BRK].unshift({ transaction_id: "t-div2", type: "DIVIDEND", date: `${today()}T00:00:00Z`, description: "AAPL dividend", instrument: world.positions[ACCT_BRK][0] && (world.positions[ACCT_BRK][0] as { instrument: unknown }).instrument, priced_in: { kind: "cash", code: "USD" }, amount: "2.5", price: null, units: "0", fee: "0", fx_rate: null });
    const [r] = await syncAll("cron");
    assert.deepEqual(r.errors, []);
    assert.equal(await count("investment_transactions"), 6); // 5 + 1 new, no duplicates from the overlap window
    assert.equal(await count("holding_snapshots", `date = '${today()}'`), 6); // today's snapshot replaced, not appended
    const h = await db()`select ticker from agent.holdings where account = 'Individual Brokerage' order by ticker`;
    assert.ok(!h.some((x) => x.ticker === "VTI"));
    const txCalls = fake.calls.filter((c) => c.path.endsWith("/transactions") && c.path.includes(ACCT_BRK));
    const d = new Date(Date.parse(today() + "T00:00:00Z") - 7 * 86400_000).toISOString().slice(0, 10);
    assert.equal(txCalls[0].params.startDate, d);
    assert.equal(await count("sync_runs"), 2);
  });

  test("a rate limit is a plain error: connection status 'error', data untouched", async () => {
    const id = await connect();
    await syncAll("connect", { connectionId: id });
    world.override = () => ({ status: 429, body: { detail: "Request was throttled. Expected available in 30 seconds." } });
    const [r] = await syncAll("cron");
    assert.equal(r.errors.length, 1);
    assert.match(r.errors[0], /rate limit/i);
    const c = await conn(id);
    assert.equal(c.status, "error");
    assert.equal(await count("holding_snapshots"), 7);
    assert.equal(await count("investment_transactions"), 5);
  });

  test("revoked or wrong credentials mark the connection needs_reauth", async () => {
    const id = await connect();
    await syncAll("connect", { connectionId: id });
    fake.restore();
    fake = installFakeSnaptrade(world, { clientId: CLIENT_ID, consumerKey: "rotated-key" });
    const [r] = await syncAll("cron");
    assert.match(r.errors[0], /rejected your API credentials/);
    assert.equal((await conn(id)).status, "needs_reauth");
  });

  test("re-entering credentials for the same Client ID updates the existing connection", async () => {
    const id = await connect();
    fake.restore();
    fake = installFakeSnaptrade(world, { clientId: CLIENT_ID, consumerKey: "new-key" });
    const c = await snaptradeProvider.complete(ctx(), { client_id: CLIENT_ID, consumer_key: "new-key" });
    assert.equal(await createConnection("snaptrade", c), id);
    assert.equal(await count("connections"), 1);
    assert.equal(JSON.parse(decrypt((await conn(id)).secret_enc)).consumerKey, "new-key");
  });

  test("disconnect removes the connection without touching SnapTrade", async () => {
    const id = await connect();
    await syncAll("connect", { connectionId: id });
    fake.calls.length = 0;
    const r = await disconnectConnection(id, { keepHistory: true });
    assert.equal(r.removed, true);
    assert.equal(r.provider_error, null);
    assert.equal(fake.calls.length, 0);
    const c = await conn(id);
    assert.equal(c.status, "disconnected");
    assert.equal(c.secret_enc, null);
    assert.equal(await count("holding_snapshots"), 7); // history kept
  });
});
