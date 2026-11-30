// Drives the real route handler in-process with Web Request/Response objects (no server needed).
import { closeDb, daysAgo, resetData, seedDemo, today } from "../helpers/db";
import { test, describe, before, after, mock } from "node:test";
import assert from "node:assert/strict";
import { db } from "../../lib/db";

const TOKEN = process.env.MCP_TOKEN!;
type Route = typeof import("../../app/api/mcp/route");
let route: Route;
let connId = "";

// `after()` only works inside a Next request scope, so stand in for next/server and keep the callbacks to run by hand.
const afterCallbacks: (() => unknown)[] = [];
before(async () => {
  mock.module("next/server", { namedExports: { after: (fn: () => unknown) => { afterCallbacks.push(fn); } } });
  route = await import("../../app/api/mcp/route");
  await resetData();
  connId = (await seedDemo()).id;
});
after(closeDb);

let nextId = 1;
const headers = (token: string | null = TOKEN) => ({
  "content-type": "application/json",
  accept: "application/json, text/event-stream",
  ...(token ? { authorization: `Bearer ${token}` } : {}),
});
const post = (body: unknown, token: string | null = TOKEN) =>
  route.POST(new Request("http://localhost:3000/api/mcp", { method: "POST", headers: headers(token), body: JSON.stringify(body) }));

async function rpc(method: string, params?: unknown) {
  const res = await post({ jsonrpc: "2.0", id: nextId++, method, params });
  assert.equal(res.status, 200, await res.clone().text());
  return (await res.json()) as { result?: any; error?: { code: number; message: string } }; // eslint-disable-line @typescript-eslint/no-explicit-any
}
/** Call a tool; returns the parsed JSON payload (or the raw error text when isError). */
async function tool(name: string, args: Record<string, unknown> = {}) {
  const { result, error } = await rpc("tools/call", { name, arguments: args });
  assert.ok(!error, JSON.stringify(error));
  const text = result.content[0].text as string;
  return { isError: !!result.isError, text, data: result.isError ? undefined : JSON.parse(text) };
}

const TOOLS = ["overview", "list_accounts", "search_transactions", "spending_summary", "get_net_worth", "get_holdings", "get_portfolio_history",
  "get_investment_activity", "find_recurring", "refresh", "query_sql"];

describe("auth", () => {
  test("no token: 401 with a WWW-Authenticate header pointing at the protected-resource metadata", async () => {
    const res = await post({ jsonrpc: "2.0", id: 1, method: "tools/list" }, null);
    assert.equal(res.status, 401);
    assert.equal(res.headers.get("www-authenticate"), 'Bearer resource_metadata="http://localhost:3000/.well-known/oauth-protected-resource"');
    assert.match(res.headers.get("content-type") ?? "", /json/);
    assert.equal(res.headers.get("access-control-allow-origin"), "*");
    assert.deepEqual(await res.json(), { error: "unauthorized" });
  });
  test("wrong static token, wrong scheme, garbage JWT: all 401", async () => {
    for (const h of ["Bearer nope", "Bearer ", `Basic ${TOKEN}`, TOKEN, "Bearer a.b.c", `Bearer ${TOKEN}x`, `Bearer ${TOKEN.slice(0, -1)}`]) {
      const res = await route.POST(new Request("http://localhost:3000/api/mcp", { method: "POST", headers: { ...headers(null), authorization: h }, body: "{}" }));
      assert.equal(res.status, 401, h);
    }
  });
  test("every method is protected, and OPTIONS preflight is open", async () => {
    for (const m of [route.GET, route.DELETE]) assert.equal((await m(new Request("http://localhost:3000/api/mcp"))).status, 401);
    const pre = route.OPTIONS();
    assert.equal(pre.status, 204);
    assert.match(pre.headers.get("access-control-allow-headers") ?? "", /authorization/);
  });
  test("when MCP_TOKEN is unset the static token is not accepted", async () => {
    const keep = process.env.MCP_TOKEN;
    delete process.env.MCP_TOKEN;
    try {
      assert.equal((await post({ jsonrpc: "2.0", id: 1, method: "tools/list" }, "")).status, 401);
      assert.equal((await post({ jsonrpc: "2.0", id: 1, method: "tools/list" }, "undefined")).status, 401);
    } finally { process.env.MCP_TOKEN = keep; }
  });
  test("a valid token works and CORS headers are added", async () => {
    const res = await post({ jsonrpc: "2.0", id: 1, method: "ping" });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("access-control-allow-origin"), "*");
  });
});

describe("protocol", () => {
  test("initialize returns server info, tool capability and instructions", async () => {
    const { result } = await rpc("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "0" } });
    assert.equal(result.serverInfo.name, "openbursar");
    assert.ok(result.capabilities.tools);
    assert.match(result.instructions, /NEGATIVE amount = money out/);
  });
  test("tools/list has the 11 core tools + list_saved_queries; any others are saved-query tools (q_*); reads are annotated read-only", async () => {
    const { result } = await rpc("tools/list");
    const names: string[] = result.tools.map((t: { name: string }) => t.name);
    for (const n of [...TOOLS, "list_saved_queries"]) assert.ok(names.includes(n), `missing ${n}`);
    for (const n of names) assert.ok([...TOOLS, "list_saved_queries"].includes(n) || /^q_[a-z0-9_]+$/.test(n), `unexpected tool ${n}`);
    for (const t of result.tools) {
      assert.ok(t.description.length > 20, t.name);
      assert.equal(t.inputSchema.type, "object", t.name);
      if (t.name !== "refresh") assert.equal(t.annotations.readOnlyHint, true, t.name);
    }
    const refresh = result.tools.find((t: { name: string }) => t.name === "refresh");
    assert.equal(refresh.annotations.readOnlyHint, false);
    assert.equal(refresh.annotations.destructiveHint, false);
    assert.match(result.tools.find((t: { name: string }) => t.name === "query_sql").description, /accounts\(account_id/);
  });
  test("unknown tool and bad arguments produce errors, not crashes", async () => {
    const unknown = await rpc("tools/call", { name: "wire_money", arguments: {} });
    assert.ok(unknown.error || unknown.result?.isError);
    const bad = await rpc("tools/call", { name: "search_transactions", arguments: { start_date: "yesterday" } });
    assert.ok(bad.error || bad.result?.isError);
    const badLimit = await rpc("tools/call", { name: "search_transactions", arguments: { limit: 9999 } });
    assert.ok(badLimit.error || badLimit.result?.isError);
  });
  test("malformed JSON gets a JSON-RPC error", async () => {
    const res = await route.POST(new Request("http://localhost:3000/api/mcp", { method: "POST", headers: headers(), body: "{nope" }));
    assert.equal(res.status, 400);
  });
  test("there is no tool that writes provider data or moves money", async () => {
    const { result } = await rpc("tools/list");
    for (const t of result.tools) assert.doesNotMatch(t.name, /transfer|pay|send|delete|disconnect|connect|update|set_/);
  });
});

describe("tools", () => {
  test("overview", async () => {
    const { data } = await tool("overview");
    assert.equal(data.as_of, today());
    assert.equal(data.net_worth.currency, "USD");
    assert.equal(typeof data.net_worth.net_worth, "number");
    assert.ok(data.net_worth.liabilities > 0);
    assert.ok(data.spending.month_to_date >= 0);
    assert.ok(data.spending.avg_monthly_last_3 > 0);
    assert.ok(Array.isArray(data.spending.top_categories_this_month));
    assert.ok(Array.isArray(data.upcoming_bills_14d));
    assert.ok(Array.isArray(data.largest_purchases_7d));
    assert.equal(data.data.connections.length, 1);
    assert.equal(data.data.connections[0].provider, "demo");
    assert.equal(data.data.connections[0].status, "ok");
    assert.ok(data.data.history_since);
  });

  test("list_accounts (and include_hidden)", async () => {
    const { data } = await tool("list_accounts");
    assert.equal(data.accounts.length, 5);
    assert.deepEqual(Object.keys(data.totals).sort(), ["assets", "currency", "liabilities", "net_worth"]);
    for (const k of ["account_id", "institution", "name", "type", "current_balance", "net_worth_contribution", "in_base_currency", "connection_status"]) assert.ok(k in data.accounts[0], k);
    await db()`update fin.accounts set hidden = true where external_id = 'ira'`;
    try {
      assert.equal((await tool("list_accounts")).data.accounts.length, 4);
      assert.equal((await tool("list_accounts", { include_hidden: true })).data.accounts.length, 5);
    } finally { await db()`update fin.accounts set hidden = false`; }
  });

  test("search_transactions: shape, filters, pagination", async () => {
    const { data } = await tool("search_transactions", { text: "whole foods", limit: 5 });
    assert.equal(data.transactions.length, 5);
    assert.equal(data.truncated, true);
    assert.equal(data.next_offset, 5);
    const t = data.transactions[0];
    for (const k of ["id", "date", "amount", "merchant", "category", "is_transfer", "pending", "account", "institution"]) assert.ok(k in t, k);
    assert.match(t.date, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(t.amount < 0);
    const next = await tool("search_transactions", { text: "whole foods", limit: 5, offset: data.next_offset });
    assert.ok(!next.data.transactions.some((x: { id: string }) => data.transactions.some((y: { id: string }) => y.id === x.id)));
    const big = await tool("search_transactions", { sort: "amount_asc", direction: "out", exclude_transfers: true, limit: 3 });
    assert.ok(big.data.transactions[0].amount <= big.data.transactions[1].amount);
    const none = await tool("search_transactions", { category: "NO_SUCH_CATEGORY" });
    assert.deepEqual(none.data, { transactions: [], truncated: false, next_offset: null });
  });

  test("spending_summary: defaults, grouping, compare_previous", async () => {
    const def = await tool("spending_summary");
    assert.equal(def.data.group_by ?? "category", "category");
    assert.ok(Array.isArray(def.data.groups));
    for (const g of def.data.groups) { assert.ok(g.spent >= 0 && g.received >= 0); assert.ok(g.transactions > 0); }
    for (const by of ["category_detailed", "merchant", "month", "week", "account"]) {
      const r = await tool("spending_summary", { group_by: by, start_date: daysAgo(300), end_date: daysAgo(120) });
      assert.ok(r.data.groups.length > 0, by);
    }
    const cmp = await tool("spending_summary", { start_date: daysAgo(60), end_date: daysAgo(30), compare_previous: true });
    assert.ok(cmp.data.current && cmp.data.previous);
    assert.ok(cmp.data.current.totals.spent > 0 && cmp.data.previous.totals.spent > 0);
  });

  test("get_net_worth", async () => {
    const { data } = await tool("get_net_worth", { interval: "month" });
    assert.equal(data.interval, "month");
    assert.equal(typeof data.current.net_worth, "number");
    assert.ok(data.series.length >= 13);
    for (const k of ["date", "assets", "liabilities", "net_worth"]) assert.ok(k in data.series[0], k);
    const ranged = await tool("get_net_worth", { start_date: daysAgo(30), end_date: daysAgo(1), interval: "day" });
    assert.ok(ranged.data.series.length <= 30 && ranged.data.series.length > 0);
  });

  test("get_holdings: each grouping", async () => {
    const pos = await tool("get_holdings");
    assert.equal(pos.data.group_by, "position");
    assert.equal(pos.data.rows.length, 7);
    assert.ok(pos.data.total_value > 0);
    for (const g of ["security", "account", "security_type"]) {
      const r = await tool("get_holdings", { group_by: g });
      assert.equal(r.data.group_by, g);
      assert.ok(Math.abs(r.data.total_value - pos.data.total_value) < 0.02, g);
    }
    const [acct] = await db()`select id from fin.accounts where external_id = 'ira'`;
    assert.equal((await tool("get_holdings", { account_id: acct.id })).data.rows.length, 2);
  });

  test("get_portfolio_history", async () => {
    const { data } = await tool("get_portfolio_history", { interval: "month" });
    assert.ok(data.series.length >= 13);
    assert.ok(data.series[0].value > 0 && data.series[0].cost_basis > 0);
  });

  test("get_investment_activity", async () => {
    const { data } = await tool("get_investment_activity", { limit: 500 });
    assert.ok(data.activity.length > 20);
    const buys = await tool("get_investment_activity", { type: "buy" });
    assert.ok(buys.data.activity.length > 0 && buys.data.activity.every((a: { amount: number; type: string }) => a.type === "buy" && a.amount < 0));
    const div = await tool("get_investment_activity", { type: "dividend", ticker: "vti" });
    assert.ok(div.data.activity.length > 0 && div.data.activity.every((a: { amount: number }) => a.amount > 0));
  });

  test("find_recurring", async () => {
    const { data } = await tool("find_recurring");
    assert.equal(data.streams.length, 7);
    assert.ok(data.monthly_outflow < 0 && data.monthly_inflow > 0);
    assert.equal((await tool("find_recurring", { direction: "inflow" })).data.streams.length, 1);
    assert.equal((await tool("find_recurring", { direction: "outflow" })).data.streams.length, 6);
    assert.ok("monthly_equivalent" in data.streams[0]);
  });

  test("refresh: syncs, then is rate limited to once per 5 minutes", async () => {
    const first = await tool("refresh", { connection_id: connId });
    assert.equal(first.data.status, "ok");
    assert.equal(first.data.results.length, 1);
    assert.deepEqual(first.data.results[0].errors, []);
    const [run] = await db()`select kind from fin.sync_runs order by id desc limit 1`;
    assert.equal(run.kind, "refresh");
    const again = await tool("refresh");
    assert.equal(again.data.status, "cooldown");
    assert.ok(again.data.last_refresh);
    const bad = await rpc("tools/call", { name: "refresh", arguments: { connection_id: "not-a-uuid" } });
    assert.ok(bad.error || bad.result?.isError);
  });

  test("query_sql: results, errors and sandbox escapes", async () => {
    const ok = await tool("query_sql", { sql: "select name, current_balance from accounts order by name" });
    assert.equal(ok.data.rows.length, 5);
    assert.equal(ok.data.truncated, false);
    for (const sql of ["select * from fin.settings", "drop table fin.accounts", "select 1; select 2", "select set_config('role','postgres',false)", "select nope from accounts"]) {
      const r = await tool("query_sql", { sql });
      assert.equal(r.isError, true, sql);
      assert.match(r.text, /^SQL error: /);
    }
    assert.equal((await db()`select count(*)::int as n from fin.accounts`)[0].n, 5);
    const empty = await rpc("tools/call", { name: "query_sql", arguments: { sql: "" } });
    assert.ok(empty.error || empty.result?.isError);
  });
});

describe("side effects", () => {
  test("a POST schedules the last-used marker (once per minute bucket); GET/other requests do not", async () => {
    await db()`delete from fin.settings where key = 'mcp_last_used'`;
    afterCallbacks.length = 0;
    await post({ jsonrpc: "2.0", id: 99, method: "ping" });
    assert.equal(afterCallbacks.length, 1);
    await afterCallbacks[0]();
    const [row] = await db()`select value from fin.settings where key = 'mcp_last_used'`;
    assert.equal(row.value.client, "static token");
    assert.equal(new Date(row.value.at).getSeconds(), 0, "rounded down to the minute");
    afterCallbacks.length = 0;
    await route.GET(new Request("http://localhost:3000/api/mcp", { headers: { authorization: `Bearer ${TOKEN}`, accept: "text/event-stream" } }));
    assert.equal(afterCallbacks.length, 0);
    await post({ jsonrpc: "2.0", id: 1, method: "ping" }, null);
    assert.equal(afterCallbacks.length, 0, "unauthenticated requests leave no trace");
  });
});
