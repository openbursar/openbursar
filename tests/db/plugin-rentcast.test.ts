// Z1: the RentCast example plugin, loaded exactly as a user installs it (examples/plugins/rentcast copied to plugins/),
// with global fetch stubbed. Connects through the generic form endpoint, syncs into accounts, balance history and net
// worth, keeps to the weekly request budget, surfaces 401/429, and answers x_rentcast_property from stored data.
import { closeDb, count, resetData, startDb, T, W } from "../helpers/db";
import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Hono } from "hono";
import { ownerApi } from "../../src/web/api";
import { errorResponse } from "../../lib/http";
import { buildServer } from "../../lib/mcp";
import { serveMcp } from "../../src/mcp-endpoint";
import { dataFor } from "../../lib/data";
import { syncAll } from "../../lib/sync";
import { registerPlugins, type PluginModule } from "../../lib/plugin/registry";
import { setPluginConfig } from "../../lib/plugin/ctx";
import { connectFormProps, formProviders } from "../../src/ui/provider-forms";
import { generatePlugins } from "../../scripts/gen-plugins.mjs";

const root = path.resolve(import.meta.dirname, "../..");
const realFetch = globalThis.fetch;
const ADDR1 = "5500 Grand Lake Dr, San Antonio, TX 78244";
const ADDR2 = "1 Test Ave, Austin, TX 78701";
let dir: string;
let loaded: PluginModule[];
let calls: { url: URL; key: string | null }[] = [];
let respond: (url: URL) => Response = () => new Response("{}", { status: 500 });

const valueBody = (price: number) => ({ price, priceRangeLow: price - 20000, priceRangeHigh: price + 20000, subjectProperty: {}, comparables: [{ id: "a" }, { id: "b" }, { id: "c" }] });
const okResponder = (price = 300000) => (u: URL) => new Response(JSON.stringify(u.pathname.endsWith("/avm/rent/long-term") ? { rent: 1800, rentRangeLow: 1700, rentRangeHigh: 1900, comparables: [] } : valueBody(price)), { status: 200 });

const app = new Hono();
app.onError((e, c) => errorResponse(e, c));
app.route("/", ownerApi);
const post = (p: string, body: unknown) => app.request(p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
async function until(cond: () => Promise<boolean>, what: string) {
  for (let i = 0; i < 100; i++) { if (await cond()) return; await new Promise((r) => setTimeout(r, 50)); }
  assert.fail(`timed out waiting for ${what}`);
}
async function connect(addresses = ADDR1, key = "rc-key-123") {
  const res = await post("/connect/rentcast/complete", { api_key: key, addresses });
  assert.equal(res.status, 200, await res.clone().text());
  const { connection_id } = (await res.json()) as { connection_id: string };
  await until(async () => (await T`select 1 from fin_connections where id = ${connection_id} and (last_synced_at is not null or status <> 'ok')`).length === 1, "first sync");
  return connection_id;
}

let rid = 0;
async function callTool(name: string, args: Record<string, unknown> = {}) {
  const res = await serveMcp(new Request("http://localhost/api/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rid, method: "tools/call", params: { name, arguments: args } }),
  }), buildServer);
  const { result } = (await res.json()) as { result: { isError?: boolean; content: { text: string }[] } };
  return { isError: !!result.isError, text: result.content[0].text };
}

before(async () => {
  await startDb();
  dir = mkdtempSync(path.join(tmpdir(), "ob-rentcast-"));
  cpSync(path.join(root, "examples/plugins/rentcast"), path.join(dir, "rentcast"), { recursive: true });
  await generatePlugins({ pluginsDir: dir });
  ({ pluginModules: loaded } = (await import(pathToFileURL(path.join(dir, ".registry.ts")).href)) as { pluginModules: PluginModule[] });
  const r = registerPlugins(loaded);
  assert.deepEqual(r.errors, []);
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.hostname !== "api.rentcast.io") return realFetch(input as RequestInfo, init);
    calls.push({ url, key: new Headers(init?.headers).get("x-api-key") });
    return respond(url);
  }) as typeof fetch;
});
after(async () => { globalThis.fetch = realFetch; registerPlugins([]); rmSync(dir, { recursive: true, force: true }); await closeDb(); });
beforeEach(async () => { await resetData(); await W`delete from fin_data`; await W`delete from fin_settings where key like 'plugin:%'`; calls = []; respond = okResponder(); });

describe("RentCast plugin", () => {
  test("loads with no core edits and offers a generated connect form", () => {
    const p = formProviders().find((x) => x.id === "rentcast");
    assert.ok(p);
    const props = connectFormProps(p)!;
    assert.deepEqual(props.fields.map((f) => [f.key, !!f.secret, !!f.multiline]), [["api_key", true, false], ["addresses", false, true]]);
  });

  test("a property connects through the generic form, syncs its value into the account and balance history, and counts in net worth", async () => {
    const id = await connect();
    assert.equal(calls.length, 1, "one request for one property (the key is validated by the first sync)");
    assert.equal(calls[0].url.pathname, "/v1/avm/value");
    assert.equal(calls[0].url.searchParams.get("address"), ADDR1);
    assert.equal(calls[0].key, "rc-key-123");
    const [c] = await T`select provider, status, secret_enc from fin_connections where id = ${id}`;
    assert.equal(c.provider, "rentcast");
    assert.equal(c.status, "ok");
    assert.ok(!String(c.secret_enc).includes("rc-key-123"), "key stored encrypted");
    const [a] = await T`select name, type, subtype, currency, current_balance_cents, id from fin_accounts`;
    assert.deepEqual([a.name, a.type, a.subtype, a.currency, a.current_balance_cents], [ADDR1, "other", "real_estate", "USD", 30000000]);
    const snaps = await T`select current_cents from fin_balance_snapshots where account_id = ${a.id}`;
    assert.deepEqual(snaps.map((s) => s.current_cents), [30000000]);
    const nw = await T`select net_worth from agent_net_worth_daily order by date desc limit 1`;
    assert.equal(Number(nw[0].net_worth), 300000);
    const [d] = await T`select value from agent_data where namespace = 'x_rentcast' and key like 'estimate:%'`;
    assert.ok(String(d.value).length < 4096);
  });

  test("a second sync within 7 days makes no HTTP call; after 7 days it fetches again and the history grows", async () => {
    const id = await connect(ADDR1 + "\n" + ADDR2);
    assert.equal(calls.length, 2);
    const out = await syncAll("cron", { connectionId: id });
    assert.deepEqual(out[0].errors, []);
    assert.equal(calls.length, 2, "no new calls within the week");
    assert.equal(await count("accounts"), 2, "accounts still reported from stored estimates");
    // Age one property past a week and change the price.
    await dataFor("x_rentcast").set("last_sync:" + ADDR1.toLowerCase(), Date.now() - 8 * 86_400_000);
    respond = okResponder(310000);
    await syncAll("refresh", { connectionId: id });
    assert.equal(calls.length, 3, "only the stale property is fetched");
    const [a] = await T`select current_balance_cents from fin_accounts where name = ${ADDR1}`;
    assert.equal(a.current_balance_cents, 31000000);
  });

  test("reconnecting forces a fresh estimate", async () => {
    await connect();
    await post("/connect/rentcast/complete", { api_key: "rc-key-123", addresses: ADDR1 });
    await until(async () => calls.length === 2, "the forced refresh");
  });

  test("rent estimates are fetched only when the plugin setting is on", async () => {
    await connect();
    assert.deepEqual(calls.map((c) => c.url.pathname), ["/v1/avm/value"]);
    await W`delete from fin_data`; await W`delete from fin_connections`; calls = [];
    await setPluginConfig({ id: "rentcast", fields: [{ key: "include_rent", label: "x" }] }, { include_rent: "true" });
    await connect();
    assert.deepEqual(calls.map((c) => c.url.pathname), ["/v1/avm/value", "/v1/avm/rent/long-term"]);
    const r = await callTool("x_rentcast_property", {});
    assert.deepEqual(JSON.parse(r.text)[0].rent, 1800);
  });

  test("401 marks the connection as needing re-authentication", async () => {
    respond = () => new Response(JSON.stringify({ status: 401, error: "unauthorized", message: "bad key" }), { status: 401 });
    const id = await connect(ADDR1, "wrong");
    const [c] = await T`select status, error from fin_connections where id = ${id}`;
    assert.equal(c.status, "needs_reauth");
    assert.match(String(c.error), /rejected the API key/);
  });

  test("429 shows a clear monthly-quota error", async () => {
    respond = () => new Response("{}", { status: 429 });
    const id = await connect();
    const [c] = await T`select status, error from fin_connections where id = ${id}`;
    assert.equal(c.status, "error");
    assert.match(String(c.error), /monthly RentCast quota/);
  });

  test("the form rejects an empty address list without calling RentCast", async () => {
    const res = await post("/connect/rentcast/complete", { api_key: "k", addresses: "" });
    assert.ok(res.status >= 400);
    assert.match(((await res.json()) as { error: string }).error, /at least one property address/);
    assert.equal(calls.length, 0);
    assert.equal(await count("connections"), 0);
  });

  test("x_rentcast_property returns the stored summary without any HTTP call", async () => {
    await connect(ADDR1 + "\n" + ADDR2);
    calls = [];
    const all = await callTool("x_rentcast_property", {});
    assert.equal(all.isError, false, all.text);
    const rows = JSON.parse(all.text) as Record<string, unknown>[];
    assert.equal(rows.length, 2);
    const one = JSON.parse((await callTool("x_rentcast_property", { address: ADDR1 })).text) as Record<string, unknown>[];
    assert.equal(one.length, 1);
    assert.deepEqual(one[0], { address: ADDR1, value: 300000, low: 280000, high: 320000, comparables: 3, as_of: one[0].as_of });
    assert.match(String(one[0].as_of), /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(calls.length, 0);
    const missing = await callTool("x_rentcast_property", { address: "nowhere" });
    assert.equal(missing.isError, true);
  });
});
