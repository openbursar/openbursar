// Code-plugin tools end to end (lib/plugin/*, lib/mcp.ts, scripts/gen-plugins.mjs): the example plugin is copied into a
// temp plugins/ directory, the generator writes its registry, and the tools are called through the MCP endpoint
// (src/mcp-endpoint.ts serveMcp) on demo data. Runs on D1 (npm test) and node:sqlite (test:node).
import { closeDb, seedDemo, startDb, T, W } from "../helpers/db";
import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { buildServer } from "../../lib/mcp";
import { serveMcp } from "../../src/mcp-endpoint";
import { getPluginRegistry, registerPlugins, type PluginModule } from "../../lib/plugin/registry";
import { getPluginConfig, setPluginConfig } from "../../lib/plugin/ctx";
import { generatePlugins } from "../../scripts/gen-plugins.mjs";

const root = path.resolve(import.meta.dirname, "../..");
let dir: string;
let pluginModules: PluginModule[] = [];

const probe = `
export default {
  id: "probe", version: "2.0.0", apiVersion: 1,
  fields: [{ key: "api_key", label: "API key", secret: true }, { key: "region", label: "Region" }],
  tools: [
    { name: "remember", title: "Remember", description: "Writes owner data.",
      params: [{ name: "value", type: "text", required: true }],
      run: async ({ value }, ctx) => { await ctx.data.set("note", value); await ctx.data.set("n", 42); return { saved: await ctx.data.get("note") }; } },
    { name: "forget", title: "Forget", description: "Deletes owner data.", params: [],
      run: async (_a, ctx) => { await ctx.data.set("note", null); return await ctx.data.get("note") ?? null; } },
    { name: "config", title: "Config", description: "Echoes config.", params: [],
      run: async (_a, ctx) => ({ ...ctx.config, id: ctx.id, today: ctx.today, hasBase: typeof ctx.baseUrl === "string" }) },
    { name: "args", title: "Args", description: "Echoes args.",
      params: [{ name: "n", type: "number", default: 3 }, { name: "d", type: "date", default: "today" }, { name: "s", type: "text" }],
      run: async (a) => a },
    { name: "boom", title: "Boom", description: "Throws.", params: [], run: async () => { throw new Error("kaboom"); } },
    { name: "hang", title: "Hang", description: "Never resolves.", params: [], run: () => new Promise(() => {}) },
    { name: "write", title: "Write", description: "Tries to write through ctx.query.", params: [],
      run: (_a, ctx) => ctx.query("delete from agent_data") },
    { name: "bound", title: "Bound", description: "Binds params.", params: [],
      run: (_a, ctx) => ctx.query("select $1 as a, $2 as b, $3 as c", ["x", 2, null]) },
    { name: "big", title: "Big", description: "Returns too much.", params: [], run: async () => "x".repeat(2_000_000) },
  ],
};`;

before(async () => {
  await startDb();
  await seedDemo();
  dir = mkdtempSync(path.join(tmpdir(), "ob-plugins-"));
  cpSync(path.join(root, "examples/plugins/coffee"), path.join(dir, "coffee"), { recursive: true });
  mkdirSync(path.join(dir, "probe")); writeFileSync(path.join(dir, "probe/index.js"), probe);
  const bad = (d: string, src: string) => { mkdirSync(path.join(dir, d)); writeFileSync(path.join(dir, d, "index.js"), src); };
  bad("badid", `export default { id: "Bad-Id", version: "1", apiVersion: 1, tools: [] };`);
  bad("badapi", `export default { id: "badapi", version: "1", apiVersion: 2, tools: [] };`);
  const t = (name: string) => `{ name: "${name}", title: "t", description: "d", params: [], run: async () => 1 }`;
  // Both would register the tool x_ab_c_d: the second plugin (by folder order) is skipped, the first keeps it.
  bad("ab", `export default { id: "ab", version: "1", apiVersion: 1, tools: [${t("c_d")}] };`);
  bad("ab_c", `export default { id: "ab_c", version: "1", apiVersion: 1, tools: [${t("d")}] };`);
  bad("dupid", `export default { id: "coffee", version: "1", apiVersion: 1, tools: [${t("habit")}] };`);
  bad("empty", `export default {};`);
  await generatePlugins({ pluginsDir: dir });
  ({ pluginModules } = (await import(pathToFileURL(path.join(dir, ".registry.ts")).href)) as { pluginModules: PluginModule[] });
  registerPlugins(pluginModules);
});
after(async () => { registerPlugins([]); rmSync(dir, { recursive: true, force: true }); await closeDb(); });
beforeEach(async () => { await W`delete from fin_data`; await W`delete from fin_settings where key like 'plugin:%'`; delete process.env.OB_PLUGIN_PROBE_API_KEY; });

let rid = 0;
async function rpc(method: string, params: unknown = {}) {
  const res = await serveMcp(new Request("http://localhost/api/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rid, method, params }),
  }), buildServer);
  const body = (await res.json()) as { result?: any; error?: any };
  assert.equal(res.status, 200, JSON.stringify(body));
  return body;
}
const call = async (name: string, args: Record<string, unknown> = {}) => {
  const { result, error } = await rpc("tools/call", { name, arguments: args });
  assert.ok(result, JSON.stringify(error));
  const text = result.content[0].text as string;
  return { isError: !!result.isError, text, json: result.isError ? undefined : JSON.parse(text) };
};

describe("plugin tools over the MCP endpoint", () => {
  test("x_coffee_habit is listed with plugin hints and returns rows on demo data", async () => {
    const { result } = await rpc("tools/list");
    const tool = result.tools.find((t: any) => t.name === "x_coffee_habit");
    assert.ok(tool, "x_coffee_habit listed");
    assert.equal(tool.annotations.readOnlyHint, true);
    assert.equal(tool.annotations.openWorldHint, true);
    assert.ok(tool.inputSchema.properties.weeks, "params become the input schema");
    const names = result.tools.map((t: any) => t.name);
    assert.ok(names.indexOf("x_coffee_habit") > names.indexOf("query_sql"), "registered after the built-in tools");
    const r = await call("x_coffee_habit", { weeks: 26 });
    assert.equal(r.isError, false, r.text);
    assert.ok(Array.isArray(r.json) && r.json.length > 0, "demo data has coffee");
    assert.ok(r.json.every((row: any) => typeof row.week === "string" && row.spent > 0));
  });

  test("the default for weeks applies when it is omitted", async () => {
    const r = await call("x_coffee_habit");
    assert.equal(r.isError, false, r.text);
    assert.ok(r.json.length <= 9);
  });

  test("a bad id, a wrong apiVersion and a colliding tool name are each skipped while the app serves", async () => {
    const reg = getPluginRegistry();
    const loaded = reg.plugins.map((p) => p.id).sort();
    assert.deepEqual(loaded, ["ab", "coffee", "probe"]);
    const errs = Object.fromEntries(reg.errors.map((e) => [e.source, e.error]));
    assert.match(errs["plugins/badid"], /Invalid plugin id/);
    assert.match(errs["plugins/badapi"], /apiVersion/);
    assert.match(errs["plugins/ab_c"], /Tool name x_ab_c_d is already taken/);
    assert.match(errs["plugins/dupid"], /already used by another plugin/);
    assert.match(errs["plugins/empty"], /Invalid plugin id/);
    assert.equal(reg.errors.length, 5);
    const { result } = await rpc("tools/list");
    assert.ok(result.tools.some((t: any) => t.name === "overview"), "built-in tools still served");
    assert.ok(result.tools.some((t: any) => t.name === "x_coffee_habit"));
    assert.equal(result.tools.filter((t: any) => t.name === "x_ab_c_d").length, 1);
    assert.equal((await call("overview")).isError, false);
  });

  test("ctx.data.set is visible in agent_data under x_probe, numbers are numeric, null deletes", async () => {
    assert.deepEqual((await call("x_probe_remember", { value: "hello" })).json, { saved: "hello" });
    const rows = (await call("query_sql", { sql: "select key, value, number from agent_data where namespace = 'x_probe' order by key" })).json.rows;
    assert.deepEqual(rows, [{ key: "n", value: "42", number: 42 }, { key: "note", value: "hello", number: null }]);
    const raw = await T`select namespace, key from fin_data order by key`;
    assert.deepEqual(raw.map((r) => r.namespace), ["x_probe", "x_probe"]);
    assert.equal((await call("x_probe_forget")).json, null);
    assert.equal((await T`select count(*) as n from fin_data where key = 'note'`)[0].n, 0);
  });

  test("ctx.config: secrets are stored encrypted and decrypted for the plugin; the env variable overrides", async () => {
    const probeP = getPluginRegistry().plugins.find((p) => p.id === "probe")!;
    await setPluginConfig(probeP, { api_key: "sk-super-secret-123", region: "eu" });
    const stored = await T`select key, value, secret_enc from fin_settings where key like 'plugin:probe%' order by key`;
    assert.equal(stored.length, 2);
    assert.ok(!JSON.stringify(stored).includes("sk-super-secret-123"), "secret never stored in clear");
    const secretRow = stored.find((r) => r.key === "plugin:probe:secret")!;
    assert.ok(secretRow.secret_enc && !secretRow.value);
    const plainRow = stored.find((r) => r.key === "plugin:probe")!;
    assert.ok(plainRow.value.includes("eu") && !plainRow.secret_enc);
    let r = (await call("x_probe_config")).json;
    assert.equal(r.api_key, "sk-super-secret-123"); assert.equal(r.region, "eu"); assert.equal(r.id, "probe");
    assert.match(r.today, /^\d{4}-\d{2}-\d{2}$/); assert.equal(r.hasBase, true);
    process.env.OB_PLUGIN_PROBE_API_KEY = "from-env";
    r = (await call("x_probe_config")).json;
    assert.equal(r.api_key, "from-env");
    assert.equal((await getPluginConfig(probeP)).region, "eu");
    await setPluginConfig(probeP, { api_key: "", region: undefined });
    delete process.env.OB_PLUGIN_PROBE_API_KEY;
    assert.deepEqual((await call("x_probe_config")).json.api_key, undefined);
    assert.equal((await T`select count(*) as n from fin_settings where key like 'plugin:%'`)[0].n, 0, "cleared values leave no rows");
    await assert.rejects(() => setPluginConfig(probeP, { nope: "x" }), /no field/);
  });

  test("parameters: defaults (including date tokens), coercion and required checks go through the shared binder", async () => {
    const r = (await call("x_probe_args")).json;
    assert.equal(r.n, 3); assert.match(r.d, /^\d{4}-\d{2}-\d{2}$/); assert.equal(r.s, null);
    assert.equal((await call("x_probe_args", { n: 7, s: "q" })).json.n, 7);
    const { result } = await rpc("tools/call", { name: "x_probe_remember", arguments: {} });
    assert.ok(result.isError, "missing required parameter is an error");
  });

  test("ctx.query is the read-only sandbox: writes are rejected and parameters bind as $1..$n", async () => {
    const w = await call("x_probe_write");
    assert.equal(w.isError, true);
    assert.match(w.text, /Plugin tool error/);
    const b = await call("x_probe_bound");
    assert.deepEqual(b.json, [{ a: "x", b: 2, c: null }]);
  });

  test("a plugin that throws, one that never resolves, and an oversized result leave other tools working; errors are recorded", async () => {
    registerPlugins(pluginModules, { timeoutMs: 300 });
    try {
      const boom = await call("x_probe_boom");
      assert.equal(boom.isError, true);
      assert.match(boom.text, /Plugin tool error: kaboom/);
      const started = Date.now();
      const hang = await call("x_probe_hang");
      assert.equal(hang.isError, true);
      assert.match(hang.text, /timed out/);
      assert.ok(Date.now() - started < 5000);
      const big = await call("x_probe_big");
      assert.equal(big.isError, true);
      assert.match(big.text, /larger than/);
      const p = getPluginRegistry().plugins.find((x) => x.id === "probe")!;
      assert.ok(p.lastErrors.some((e) => /kaboom/.test(e)) && p.lastErrors.some((e) => /timed out/.test(e)));
      assert.ok(p.lastErrors.length <= 10);
    } finally {
      registerPlugins(pluginModules);
    }
    assert.equal((await call("x_coffee_habit")).isError, false);
    assert.equal((await call("list_accounts")).isError, false);
  });

  test("with no plugins registered nothing x_* is listed and the built-in tools are unchanged", async () => {
    registerPlugins([]);
    try {
      const { result } = await rpc("tools/list");
      assert.equal(result.tools.filter((t: any) => t.name.startsWith("x_")).length, 0);
      assert.ok(result.tools.some((t: any) => t.name === "query_sql"));
    } finally {
      registerPlugins(pluginModules);
    }
  });
});
