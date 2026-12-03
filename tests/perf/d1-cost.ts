// D1 "rows read" cost report. NOT part of `npm test` (no .test.ts suffix). Run: npm run perf:d1 [-- --detail] [-- --json]
//
// Cloudflare bills D1 by rows read (meta.rows_read), not by statements. This seeds a local D1 (Miniflare) with the
// Demo provider's full import, stretches it to ~2+ years / several thousand transactions with synthetic copies, then
// runs every read path the app uses and prints meta.rows_read per scenario:
//   - per-request: session check (every dashboard request, every MCP call), layout, MCP request overhead
//   - each dashboard page's lib calls (app/(app)/**/page.tsx)
//   - each MCP tool (lib/mcp.ts) with typical args, through a real in-memory MCP client
//   - setup / settings checks, one incremental cron sync
// then a daily estimate for one owner (20 page views, 50 MCP calls, 1 cron sync).
import { closeDb, seedDemo, startDb, today } from "../helpers/db";
import { all, bindEnv, exec, getEnv, raw, sql, type D1Database, type Env } from "../../lib/db";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import * as q from "../../lib/queries";
import { buildServer } from "../../lib/mcp";
import { prefs } from "../../lib/settings";
import { anySyncing, refreshCooldownUntil, syncAll } from "../../lib/sync";
import { listRules } from "../../lib/rules";
import { listSavedQueries, runSavedQuery } from "../../lib/saved-queries";
import { providerConfig } from "../../lib/providers";
import { plaidProvider } from "../../lib/providers/plaid";
import { getMcpUse, ownerId, recordMcpUse, savePasskey, maybeReset } from "../../lib/auth/store";
import { sessionCookie, readSession } from "../../lib/auth/session";
import { rememberOrigin } from "../../lib/settings";
import { infraChecks } from "../../lib/setup";

const DETAIL = process.argv.includes("--detail");
const JSON_OUT = process.argv.includes("--json");
// --dump <file>: also write every read path's RESULT (ids normalised) so a before/after diff proves behaviour is unchanged.
const DUMP = process.argv.includes("--dump") ? process.argv[process.argv.indexOf("--dump") + 1] : null;
const dumped: Record<string, unknown> = {};

// ---------- instrumentation: wrap the D1 binding, attribute every statement's rows_read to the active scenario ----------
type Stmt = { sql: string; rows_read: number; rows_written: number };
let active: Stmt[] | null = null;
const rec = (s: string, meta: { rows_read?: number; rows_written?: number } | undefined) =>
  active?.push({ sql: s.replace(/\s+/g, " ").trim(), rows_read: Number(meta?.rows_read ?? 0), rows_written: Number(meta?.rows_written ?? 0) });

/* eslint-disable @typescript-eslint/no-explicit-any */
function instrument(d: D1Database): D1Database {
  const under = new WeakMap<object, any>();
  const wrap = (st: any, text: string): any => {
    const w: any = {
      bind: (...a: unknown[]) => wrap(st.bind(...a), text),
      all: async () => { const r = await st.all(); rec(text, r.meta); return r; },
      run: async () => { const r = await st.run(); rec(text, r.meta); return r; },
      // first() returns no meta, so run it through all() (same statement, same rows read) to see the counter.
      first: async (col?: string) => { const r = await st.all(); rec(text, r.meta); const row = r.results?.[0] ?? null; return col ? row?.[col] ?? null : row; },
      raw: async (o?: unknown) => { const r = await st.raw(o); return r; },
    };
    under.set(w, { st, text });
    return w;
  };
  return {
    prepare: (t: string) => wrap(d.prepare(t), t),
    batch: async (sts: any[]) => {
      const res = await d.batch(sts.map((s) => under.get(s).st));
      res.forEach((r: any, i: number) => rec(under.get(sts[i]).text, r.meta));
      return res;
    },
    exec: (t: string) => d.exec(t),
  } as unknown as D1Database;
}

type Result = { group: string; name: string; rows_read: number; statements: number; stmts: Stmt[] };
const results: Result[] = [];
async function measure<T>(group: string, name: string, fn: () => Promise<T>): Promise<T> {
  active = [];
  try {
    const out = await fn();
    if (DUMP && group !== "request" && group !== "sync" && !name.startsWith("refresh")) dumped[`${group} | ${name}`] = out;
    return out;
  } finally {
    const stmts = active!;
    active = null;
    results.push({ group, name, rows_read: stmts.reduce((t, s) => t + s.rows_read, 0), statements: stmts.length, stmts });
  }
}

// ---------- seed ----------
async function seed() {
  await startDb();
  const env = getEnv();
  bindEnv({ ...env, DB: instrument(env.DB as D1Database) } satisfies Env);
  const { results: r } = await seedDemo();
  if (r[0].errors.length) throw new Error("demo sync failed: " + r[0].errors.join("; "));
  // Stretch the ~13 months of demo history to ~3 years by copying it back in time (fresh ids / external ids).
  for (const shift of [400, 800, 1200]) {
    await exec(sql`insert into fin_transactions (id, connection_id, external_id, account_id, date, authorized_date, amount_cents, currency, description, merchant, logo_url,
        category_provider, category_detailed, is_transfer, pending, payment_channel, website, updated_at)
      select lower(hex(randomblob(16))), connection_id, external_id || ${"@" + shift}, account_id, date(date, ${`-${shift} days`}), null, amount_cents, currency, description, merchant, logo_url,
        category_provider, category_detailed, is_transfer, 0, payment_channel, website, updated_at
      from fin_transactions where date >= date('now', '-400 days')`);
    await exec(sql`insert or ignore into fin_balance_snapshots (account_id, date, current_cents, available_cents, credit_limit_cents)
      select account_id, date(date, ${`-${shift} days`}), current_cents, available_cents, credit_limit_cents from fin_balance_snapshots where date >= date('now', '-400 days')`);
    await exec(sql`insert or ignore into fin_holding_snapshots (account_id, security_id, date, quantity, price, value_cents, cost_basis_cents, currency)
      select account_id, security_id, date(date, ${`-${shift} days`}), quantity, price, value_cents, cost_basis_cents, currency from fin_holding_snapshots where date >= date('now', '-400 days')`);
    await exec(sql`insert into fin_investment_transactions (id, connection_id, external_id, account_id, security_id, date, description, type, subtype, quantity, price, amount_cents, fees_cents, currency)
      select lower(hex(randomblob(16))), connection_id, external_id || ${"@" + shift}, account_id, security_id, date(date, ${`-${shift} days`}), description, type, subtype, quantity, price, amount_cents, fees_cents, currency
      from fin_investment_transactions where date >= date('now', '-400 days')`);
  }
  // An owner + passkey so the session check has something to find.
  await savePasskey(env.DB as never, "owner-1", { credentialId: "cred-1", publicKey: "pk", counter: 0, transports: [], deviceType: "singleDevice", backedUp: false, label: "t" }, true);
  // A couple of rules so applyBatch's rules pass has work.
  await exec(sql`insert into fin_rules (name, match, action) values ('coffee', '{"merchant_contains":"Blue Bottle"}', '{"category":"FOOD_AND_DRINK"}')`);
}

const tables = ["transactions", "balance_snapshots", "holding_snapshots", "investment_transactions", "accounts", "securities", "recurring_streams", "sync_runs", "settings"];

async function main() {
  await seed();
  const counts: Record<string, number> = {};
  for (const t of tables) counts[t] = Number((await all(sql`select count(*) as n from ${raw("fin_" + t)}`))[0].n);
  const env = getEnv();
  const authEnv = { DB: env.DB as never, OWNER_PASSPHRASE: process.env.OWNER_PASSPHRASE };
  const cookie = (await sessionCookie(authEnv as never, "owner-1")).split(";")[0];

  // ----- per request -----
  await measure("request", "session check (readSession -> ownerId), every dashboard request", () => readSession(cookie, authEnv as never));
  await measure("request", "worker defaultHandler maybeReset (RESET_OWNER set, first call per isolate)", () => maybeReset({ DB: env.DB as never, RESET_OWNER: "x" }));
  delete process.env.BASE_URL;
  await measure("request", "(app)/layout: getOwner + rememberOrigin + conns + plaid config", async () => {
    await readSession(cookie, authEnv as never);
    await rememberOrigin("https://ob.example.workers.dev");
    await all(sql`select status, last_synced_at, coalesce(sync_lease_until > ${Date.now()}, 0) as syncing from fin_connections where status <> 'disconnected'`);
    await providerConfig(plaidProvider);
  });
  await measure("request", "MCP request overhead (ownerId + recordMcpUse + buildServer)", async () => {
    await ownerId(env.DB as never);
    await recordMcpUse(env.DB as never, "client-1", "grant-1", "client-1");
    await buildServer();
  });

  // ----- pages -----
  const t = today();
  const page = async (p: string, name: string, fn: () => Promise<unknown>) => measure("page " + p, name, fn);
  await page("/", "q.connections", () => q.connections());
  await page("/", "prefs + localToday", async () => { await prefs(); await q.localToday(); });
  await page("/", "q.overview", () => q.overview());
  await page("/", "q.listAccounts", () => q.listAccounts());
  await page("/", "q.spendingPace", () => q.spendingPace());
  await page("/", "q.typeSeries(30)", () => q.typeSeries(30));
  await page("/", "q.incomeThisMonth", () => q.incomeThisMonth());
  await page("/", "q.searchTransactions({limit:6})", () => q.searchTransactions({ limit: 6 }));
  await page("/", "refreshCooldownUntil + anySyncing", async () => { await refreshCooldownUntil(); await anySyncing(); });
  await page("/", "q.netWorthSeries({interval:'day'})", () => q.netWorthSeries({ interval: "day" }));
  await page("/", "DashboardQueries (list + run show_on_dashboard)", async () => {
    for (const s of (await listSavedQueries()).filter((x) => x.show_on_dashboard)) await runSavedQuery(s, {}, { maxRows: 20 });
  });
  await page("/transactions", "q.listAccounts(hidden) + q.connections", async () => { await q.listAccounts({ includeHidden: true }); await q.connections(); });
  await page("/transactions", "searchTransactions page 1 (limit 50) + totals, no filter", async () => { await q.searchTransactions({ limit: 50 }); await q.transactionTotals({}); });
  const acct = String((await all(sql`select id from fin_accounts where name = 'Everyday Checking'`))[0].id);
  await page("/transactions", "filtered: last 30d + account + text 'whole'", async () => {
    const f = { start_date: String((await all(sql`select date('now','-30 days') as d`))[0].d), account_id: acct, text: "whole" };
    await q.searchTransactions({ ...f, limit: 50 }); await q.transactionTotals(f);
  });
  await page("/transactions", "filtered: category FOOD_AND_DRINK, direction out, sort amount_asc", async () => {
    const f = { category: "FOOD_AND_DRINK%", direction: "out" as const };
    await q.searchTransactions({ ...f, sort: "amount_asc", limit: 50 }); await q.transactionTotals(f);
  });
  const dago = (n: number) => new Date(Date.now() - n * 86400_000).toISOString().slice(0, 10);
  for (const days of [30, 365]) {
    const opts = { start_date: dago(days - 1), end_date: t, group_by: "category" as const, limit: 20 };
    await page("/spending", `days=${days}: summary by category + previous period + top merchants + recurring`, async () => {
      await q.earliestSpendingMonth(); await q.spendingSummary(opts); await q.previousPeriod(opts);
      await q.spendingSummary({ ...opts, group_by: "merchant", limit: 10 }); await q.recurring({ direction: "outflow" });
      await q.spendingPace(); await q.typicalByCategory(t.slice(0, 7), Number(t.slice(8, 10)));
    });
  }
  await page("/investments", "holdings + holdings by type + portfolioHistory(day)", async () => {
    await q.holdings(); await q.holdings({ group_by: "security_type" }); await q.portfolioHistory({ interval: "day" });
  });
  await page("/settings", "connections + listAccounts + prefs + sync_runs x2 + rules + saved queries", async () => {
    await q.connections(); await q.listAccounts({ includeHidden: true }); await prefs();
    await all(sql`select started_at, ok from fin_sync_runs where kind = 'cron' order by started_at desc limit 1`);
    await all(sql`select started_at from fin_sync_runs where kind = 'webhook' order by started_at desc limit 1`);
    await listRules(); await listSavedQueries();
  });
  await page("/settings", "dataChecks (conns + mcp use + provider configs)", async () => {
    await all(sql`select id, provider, institution_name, status, error, last_synced_at, coalesce(sync_lease_until > ${Date.now()}, 0) as syncing from fin_connections where status <> 'disconnected' order by created_at`);
    await getMcpUse(env.DB as never);
    await providerConfig(plaidProvider);
  });
  await page("/setup", "infraChecks (sqlite_master, canary)", () => infraChecks());

  // ----- MCP tools through a real client -----
  const server = await buildServer();
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "perf", version: "0" });
  await Promise.all([server.connect(st), client.connect(ct)]);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await measure("mcp", name + (Object.keys(args).length ? " " + JSON.stringify(args).slice(0, 70) : ""), () => client.callTool({ name, arguments: args }));
    if ((r as { isError?: boolean }).isError) throw new Error(`${name} failed: ${JSON.stringify(r.content).slice(0, 300)}`);
  };
  const m1 = dago(30), m6 = dago(180);
  await call("overview");
  await call("list_accounts");
  await call("search_transactions", { limit: 50 });
  await call("search_transactions", { text: "coffee", start_date: m6, limit: 50 });
  await call("search_transactions", { account_id: acct, sort: "amount_asc", limit: 20 });
  await call("spending_summary", { group_by: "category" });
  await call("spending_summary", { group_by: "merchant", start_date: m6, end_date: t, compare_previous: true });
  await call("spending_summary", { group_by: "month", start_date: dago(365), end_date: t });
  await call("get_net_worth", { interval: "month" });
  await call("get_net_worth", { interval: "day", start_date: m1 });
  await call("get_holdings");
  await call("get_holdings", { group_by: "account" });
  await call("get_portfolio_history", { interval: "week" });
  await call("get_investment_activity", { limit: 50 });
  await call("find_recurring");
  await call("query_sql", { sql: "select category, sum(-amount) as spent from agent_transactions where amount < 0 and not is_transfer and date >= date('now','-90 days') group by 1 order by 2 desc" });
  await call("list_saved_queries");
  await call("q_monthly_category_spend", {});
  await call("q_largest_merchants", {});
  await call("refresh"); // plain sync: Demo has no network, shows the cost of the sync-from-MCP path

  // ----- one incremental cron sync (the connection already has a cursor, so the demo returns the last few days) -----
  await measure("sync", "cron: syncAll('cron') incremental (demo: last 3 days of transactions + today's snapshots/holdings)", () => syncAll("cron"));
  await measure("sync", "cron: runScheduledSync connection list (+ baseUrl)", async () => { await all(sql`select id from fin_connections where status <> 'disconnected' order by created_at`); });

  await client.close();
  if (DUMP) {
    const { writeFileSync } = await import("node:fs");
    const norm = (v: unknown): unknown => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === "string" ? x.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\b[0-9a-f]{32}\b/g, "<id>") : x)));
    writeFileSync(DUMP, JSON.stringify(norm(dumped), null, 1));
  }
  await closeDb();

  // ---------- report ----------
  const by = (g: string, n: string) => results.find((r) => r.group === g && r.name.startsWith(n))?.rows_read ?? 0;
  const sorted = [...results].sort((a, b) => b.rows_read - a.rows_read);
  const pages = new Map<string, number>();
  for (const r of results) if (r.group.startsWith("page ")) pages.set(r.group, (pages.get(r.group) ?? 0) + r.rows_read);

  // Daily estimate for one owner. A dashboard view = session check + layout (reads the cookie again inside getOwner) + the page.
  const layout = by("request", "(app)/layout");
  const pageCost = (p: string) => pages.get("page " + p) ?? 0;
  // Page mix of 20 views: 8 overview, 5 transactions (unfiltered/filtered mix), 3 spending, 2 investments, 2 settings.
  const txAvg = (results.filter((r) => r.group === "page /transactions" && r.name.startsWith("searchTransactions page 1")).reduce((t, r) => t + r.rows_read, 0)
    + results.filter((r) => r.group === "page /transactions" && r.name.startsWith("q.listAccounts")).reduce((t, r) => t + r.rows_read, 0)
    + results.filter((r) => r.group === "page /transactions" && r.name.startsWith("filtered")).reduce((t, r) => t + r.rows_read, 0) / 2);
  const spendAvg = results.filter((r) => r.group === "page /spending").reduce((t, r) => t + r.rows_read, 0) / 2;
  const settingsCost = pageCost("/settings");
  const overview = pageCost("/");
  const views = 8 * (layout + overview) + 5 * (layout + txAvg) + 3 * (layout + spendAvg) + 2 * (layout + pageCost("/investments")) + 2 * (layout + settingsCost);
  const mcpRows = results.filter((r) => r.group === "mcp" && !r.name.startsWith("refresh"));
  const mcpAvg = mcpRows.reduce((t, r) => t + r.rows_read, 0) / mcpRows.length;
  const mcpOver = by("request", "MCP request overhead");
  const mcpDay = 50 * (mcpAvg + mcpOver);
  const syncDay = results.filter((r) => r.group === "sync").reduce((t, r) => t + r.rows_read, 0);
  const total = views + mcpDay + syncDay;

  if (JSON_OUT) {
    console.log(JSON.stringify({ counts, results: sorted.map(({ stmts, ...r }) => r), daily: { views, mcpDay, syncDay, total } }, null, 1));
    return;
  }
  console.log("\nData set:", Object.entries(counts).map(([k, v]) => `${k}=${v}`).join(" "));
  const pad = (s: string | number, n: number) => String(s).padStart(n);
  console.log("\nrows_read   stmts  scenario");
  for (const r of sorted) {
    console.log(`${pad(r.rows_read, 9)}  ${pad(r.statements, 5)}  [${r.group}] ${r.name}`);
    if (DETAIL) for (const s of [...r.stmts].sort((a, b) => b.rows_read - a.rows_read).filter((s) => s.rows_read > 0).slice(0, 4)) console.log(`${pad(s.rows_read, 18)}      ${s.sql.slice(0, 150)}`);
  }
  console.log("\nPage totals (sum of the lib calls above):");
  for (const [p, n] of [...pages].sort((a, b) => b[1] - a[1])) console.log(`${pad(n, 9)}  ${p}`);
  console.log(`\nDaily estimate, one owner: 20 page views + 50 MCP calls + 1 cron sync`);
  console.log(`  page views  ${views.toLocaleString()}   (8 overview, 5 transactions, 3 spending, 2 investments, 2 settings; each + layout/session ${layout})`);
  console.log(`  MCP calls   ${Math.round(mcpDay).toLocaleString()}   (avg tool ${Math.round(mcpAvg).toLocaleString()} + request overhead ${mcpOver})`);
  console.log(`  cron sync   ${syncDay.toLocaleString()}`);
  console.log(`  TOTAL       ${Math.round(total).toLocaleString()} rows read/day  (free tier 5,000,000/day: ${((total / 5_000_000) * 100).toFixed(1)}%)`);
}

main().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
