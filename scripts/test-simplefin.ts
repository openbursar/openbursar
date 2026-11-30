// End-to-end test of the SimpleFIN provider against a real Postgres, with fetch stubbed.
//   npx tsx --env-file=.env.local scripts/test-simplefin.ts          (mocked; needs POSTGRES_URL + TOKEN_ENC_KEY)
//   npx tsx --env-file=.env.local scripts/test-simplefin.ts --live   (also hits the public SimpleFIN demo, demo:demo)
import assert from "node:assert/strict";
import { db } from "../lib/db";
import { simplefinProvider } from "../lib/providers/simplefin";
import { createConnection, syncAll } from "../lib/sync";

const sql = db();
const ctx = { config: {} as Record<string, never>, today: "2026-11-30", baseUrl: "http://localhost" };
const realFetch = globalThis.fetch;
const NOW = Math.floor(Date.now() / 1000);
const DAY = 86400;
const midnight = (daysAgo: number) => Math.floor((NOW - daysAgo * DAY) / DAY) * DAY;
const iso = (s: number) => new Date(s * 1000).toISOString().slice(0, 10);

type Call = { method: string; url: URL; auth: string | null };
let calls: Call[] = [];
let handler: (c: Call) => Response = () => new Response("unhandled", { status: 500 });
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input));
  assert.equal(url.username, "", "fetch must not receive credentials in the URL");
  const call = { method: init?.method ?? "GET", url, auth: new Headers(init?.headers).get("authorization") };
  calls.push(call);
  return handler(call);
}) as typeof fetch;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const ACCESS = "https://u123:p%40ss@bridge.example.org/simplefin";
const token = (url: string) => Buffer.from(url).toString("base64");

async function main() {
  await sql`delete from fin.connections where provider = 'simplefin'`;

  // ---- complete(): redirect on claim, then access URL
  handler = (c) =>
    c.url.hostname === "old.example.org" ? new Response(null, { status: 302, headers: { location: "https://bridge.example.org/simplefin/claim/abc" } })
    : c.method === "POST" && c.url.pathname === "/simplefin/claim/abc" ? new Response(ACCESS + "\n")
    : new Response("nope", { status: 404 });
  const connected = await simplefinProvider.complete(ctx, { setup_token: token("https://old.example.org/simplefin/claim/abc") + "\n" });
  assert.equal(connected.secret, ACCESS);
  assert.equal(connected.institution, "SimpleFIN");
  assert.match(connected.externalId, /^[0-9a-f]{32}$/);
  assert.ok(!connected.externalId.includes("u123") && !ACCESS.includes(connected.externalId));
  assert.deepEqual(calls.map((c) => c.method), ["POST", "POST"], "claim must stay a POST across the redirect");
  console.log("ok  complete: claim, redirect, stable non-secret externalId");

  handler = () => new Response("Forbidden", { status: 403 });
  await assert.rejects(simplefinProvider.complete(ctx, { setup_token: token("https://bridge.example.org/simplefin/claim/used") }), (e: Error & { hint?: string }) => /compromised/.test(e.hint ?? ""));
  await assert.rejects(simplefinProvider.complete(ctx, { setup_token: "not a token!!" }), /setup token/);
  await assert.rejects(simplefinProvider.complete(ctx, { setup_token: token("http://bridge.example.org/claim/x") }), /https/);
  await assert.rejects(simplefinProvider.complete(ctx, { setup_token: token("https://169.254.169.254/claim/x") }), /https/);
  await assert.rejects(simplefinProvider.complete(ctx, {}), /setup token/);
  console.log("ok  complete: 403, garbage, http and private-host tokens rejected");

  // ---- first sync (protocol v1 shape, as the live Bridge returns it)
  const org = { name: "Test Bank", domain: "bank.example.org", id: "org1" };
  const posted = midnight(3);
  const pendingId = "PEND-1";
  const v1 = (extra: Partial<{ errors: string[]; pendingTx: boolean; checkingTx: unknown[] }> = {}) => ({
    errors: extra.errors ?? ["Requested date range exceeds recommended range of 45 days. In the future, this may be capped."],
    accounts: [
      {
        id: "chk-1", name: "Everyday Checking", currency: "USD", balance: "1500.25", "available-balance": "1400.25", "balance-date": NOW, org,
        transactions: extra.checkingTx ?? [
          { id: "t1", posted, amount: "-42.10", description: "COFFEE SHOP", payee: "Coffee Shop", transacted_at: posted - DAY },
          { id: "t2", posted: midnight(5), amount: "2500.00", description: "PAYROLL", transacted_at: midnight(5) },
          ...(extra.pendingTx === false ? [] : [{ id: pendingId, posted: 0, amount: "-9.99", description: "STREAMING", pending: true, transacted_at: midnight(1) }]),
        ],
      },
      {
        id: "cc-1", name: "Sapphire Visa Card", currency: "USD", balance: "-320.50", "available-balance": "4679.50", "balance-date": NOW, org,
        transactions: [
          // Same transaction id as the checking account: ids are only unique within an account.
          { id: "t1", posted, amount: "-100.00", description: "GROCERY", transacted_at: posted },
          { id: "t3", posted: midnight(2), amount: "250.00", description: "PAYMENT THANK YOU", transacted_at: midnight(2) },
        ],
      },
    ],
  });
  handler = () => json(v1());
  calls = [];
  const connId = await createConnection("simplefin", connected);
  const [r1] = await syncAll("connect", { connectionId: connId });
  assert.deepEqual(r1.errors, [], "date-range notices must not surface as errors: " + JSON.stringify(r1.errors));
  // First sync backfills ~89 days in windows of <=44 days, newest request last.
  const gets = calls.filter((c) => c.method === "GET");
  assert.equal(gets.length, 3, "89 days => 3 windows of 44 days");
  for (const g of gets) {
    assert.equal(g.url.pathname, "/simplefin/accounts");
    assert.equal(g.url.searchParams.get("pending"), "1");
    assert.equal(g.auth, "Basic " + Buffer.from("u123:p@ss").toString("base64"), "credentials must be URL-decoded into the Authorization header");
  }
  const starts = gets.map((g) => Number(g.url.searchParams.get("start-date")));
  assert.ok(starts[0] >= NOW - 90 * DAY && starts[0] <= NOW - 88 * DAY, "first window starts ~89 days back");
  assert.ok(gets.slice(0, -1).every((g) => g.url.searchParams.has("end-date")) && !gets.at(-1)!.url.searchParams.has("end-date"));
  assert.ok(starts.every((s, i) => i === 0 || s - starts[i - 1] === 44 * DAY));

  const accts = await sql`select external_id, name, official_name, type, subtype, current_balance, available_balance, currency from fin.accounts where connection_id = ${connId} order by external_id`;
  assert.equal(accts.length, 2);
  const [cc, chk] = accts;
  assert.equal(chk.type, "depository"); assert.equal(chk.subtype, "checking"); assert.equal(chk.current_balance, 1500.25);
  assert.equal(cc.type, "credit"); assert.equal(cc.current_balance, 320.5, "credit balance flipped to positive-owed");
  assert.equal(cc.available_balance, 4679.5);
  assert.equal(chk.official_name, "Test Bank", "org name kept as official_name when several accounts");
  const txs = await sql`select t.external_id, a.external_id as acct, t.date, t.authorized_date, t.amount, t.pending, t.description, t.merchant, t.category_provider, t.is_transfer, t.raw
    from fin.transactions t join fin.accounts a on a.id = t.account_id where t.connection_id = ${connId} order by t.external_id`;
  const by = Object.fromEntries(txs.map((t) => [t.external_id, t]));
  // 3 windows each returned the same mock data; dedupe by id means one row each.
  assert.equal(txs.length, 5, JSON.stringify(txs.map((t) => t.external_id)));
  assert.equal(by["chk-1:t1"].amount, -42.1); assert.equal(by["chk-1:t1"].date, iso(posted));
  assert.equal(by["chk-1:t1"].authorized_date, iso(posted - DAY)); assert.equal(by["chk-1:t1"].merchant, "Coffee Shop");
  assert.equal(by["cc-1:t1"].amount, -100, "same tx id in another account is a distinct row");
  assert.equal(by["chk-1:t2"].amount, 2500, "deposits stay positive");
  assert.equal(by["cc-1:t3"].amount, 250, "card payment is a positive inflow");
  assert.equal(by["chk-1:" + pendingId].pending, true);
  assert.equal(by["chk-1:" + pendingId].date, iso(midnight(1)), "pending with posted=0 falls back to transacted_at");
  assert.ok(txs.every((t) => t.category_provider === null && t.is_transfer === false && t.raw));
  const [conn1] = await sql`select cursor, status, institution_name, secret_enc from fin.connections where id = ${connId}`;
  assert.equal(conn1.status, "ok"); assert.equal(conn1.institution_name, "SimpleFIN");
  assert.ok(conn1.cursor.lastStart >= NOW - 5 && conn1.cursor.pending.length === 1);
  assert.ok(conn1.secret_enc && !conn1.secret_enc.includes("u123"), "secret is stored encrypted");
  console.log("ok  first sync: windows, auth header, accounts, credit flip, signs, dates, pending, cursor");

  // ---- second sync: incremental window; the pending row posted under a NEW id and the old one vanished
  handler = () => json(v1({ pendingTx: false, errors: [], checkingTx: [
    { id: "t1", posted, amount: "-42.10", description: "COFFEE SHOP", payee: "Coffee Shop", transacted_at: posted - DAY },
    { id: "POSTED-1", posted: midnight(0), amount: "-9.99", description: "STREAMING", transacted_at: midnight(1) },
  ] }));
  calls = [];
  const [r2] = await syncAll("cron", { connectionId: connId });
  assert.deepEqual(r2.errors, []);
  const gets2 = calls.filter((c) => c.method === "GET");
  assert.equal(gets2.length, 1, "incremental sync is a single request");
  const s2 = Number(gets2[0].url.searchParams.get("start-date"));
  assert.ok(Math.abs(s2 - (conn1.cursor.lastStart - 7 * DAY)) <= 1, "start = lastStart minus 7 days");
  const ids = (await sql`select external_id from fin.transactions where connection_id = ${connId} order by external_id`).map((r) => r.external_id);
  assert.ok(!ids.includes("chk-1:" + pendingId), "stale pending row removed");
  assert.ok(ids.includes("chk-1:POSTED-1"));
  assert.equal(r2.transactions?.removed, 1);
  console.log("ok  second sync: incremental window, stale pending removed");

  // ---- warnings + con.auth (v2 errlist) => needs_reauth, data still applied, nothing removed
  handler = () => json({ errlist: [{ code: "con.auth", msg: "Authentication required for Test Bank", conn_id: "c1" }], connections: [{ conn_id: "c1", name: "Test Bank - Jo" }], accounts: [
    { id: "chk-1", name: "Everyday Checking", conn_id: "c1", currency: "USD", balance: "10.00", "balance-date": NOW, transactions: [] },
  ] });
  const [r3] = await syncAll("cron", { connectionId: connId });
  assert.deepEqual(r3.errors, ["Authentication required for Test Bank"]);
  const [conn3] = await sql`select status, error from fin.connections where id = ${connId}`;
  assert.equal(conn3.status, "needs_reauth");
  console.log("ok  v2 errlist con.auth: surfaced as warning, status needs_reauth");

  // ---- 403 on the access URL => needs_reauth with a plain-language hint
  handler = () => new Response("Forbidden", { status: 403 });
  const [r4] = await syncAll("cron", { connectionId: connId });
  const [conn4] = await sql`select status, error from fin.connections where id = ${connId}`;
  assert.equal(conn4.status, "needs_reauth");
  assert.match(r4.errors[0], /revoked/);
  console.log("ok  403 on access URL: needs_reauth");

  handler = () => new Response("", { status: 402 });
  const [r5] = await syncAll("cron", { connectionId: connId });
  assert.match(r5.errors[0], /payment/i);
  const [conn5] = await sql`select status from fin.connections where id = ${connId}`;
  assert.equal(conn5.status, "error");
  console.log("ok  402: error (not reauth)");

  // ---- type heuristic table
  const { inferType } = await import("../lib/providers/simplefin");
  const cases: [string, number, string][] = [
    ["Chase Freedom Visa", 10, "credit"], ["Premier Checking", -5, "depository"], ["Savings", 5, "depository"],
    ["Joint Debit Card", 5, "depository"], ["Home Mortgage", -200000, "loan"], ["Roth IRA", 100, "investment"],
    ["Mystery", -12, "credit"], ["Mystery", 12, "depository"], ["Credit Union Checking", 10, "depository"],
  ];
  for (const [n, b, t] of cases) assert.equal(inferType(n, b).type, t, `${n} -> ${t}`);
  console.log("ok  account type heuristic");

  await sql`delete from fin.connections where provider = 'simplefin'`;

  if (process.argv.includes("--live")) await live();
}

/** The public demo token has to be claimed once and the demo bridge now refuses re-claims, so use the documented demo access URL. */
async function live() {
  globalThis.fetch = realFetch;
  const secret = "https://demo:demo@beta-bridge.simplefin.org/simplefin";
  const id = await createConnection("simplefin", { externalId: "live-demo", institution: "SimpleFIN", secret });
  const [r] = await syncAll("connect", { connectionId: id });
  console.log("live summary:", JSON.stringify(r));
  const rows = await sql`select a.name, a.type, a.current_balance, count(t.id)::int as tx, min(t.amount) as min_amt, max(t.amount) as max_amt
    from fin.accounts a left join fin.transactions t on t.account_id = a.id where a.connection_id = ${id} group by a.id order by a.name`;
  console.table(rows);
  assert.ok(rows.length >= 2 && rows.some((x) => x.tx > 0), "live demo should return accounts with transactions");
  assert.equal(r.errors.length, 0, "live: " + JSON.stringify(r.errors));
  // The demo's "Demo Savings" account carries one AAPL position (holdings are undocumented; see work/simplefin-holdings.md).
  const hold = await sql`select ticker, quantity, value, cost_basis from agent.holdings`;
  console.table(hold);
  assert.ok(r.holdings && hold.some((h) => h.ticker === "AAPL" && Number(h.quantity) === 550), "live demo should return an AAPL holding");
  await sql`delete from fin.connections where id = ${id}`;
  console.log("ok  live demo sync");
}

try {
  await main();
  console.log("\nall simplefin tests passed");
} catch (e) {
  console.error(e);
  process.exitCode = 1;
} finally {
  globalThis.fetch = realFetch;
  await sql.end();
}
