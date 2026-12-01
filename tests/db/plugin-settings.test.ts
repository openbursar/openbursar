// Plugin-level settings (Plugin.fields) in the app: the Settings > Plugins section renders them, the owner-only route
// saves them (secrets encrypted, never echoed back) and the values reach ctx.config.
import { closeDb, resetData, startDb, T, W } from "../helpers/db";
import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Hono } from "hono";
import { errorResponse } from "../../lib/http";
import { pluginConfigApi } from "../../src/web/plugin-config";
import { PluginSettings } from "../../src/ui/plugin-settings";
import { buildServer } from "../../lib/mcp";
import { serveMcp } from "../../src/mcp-endpoint";
import { loadPlugins, registerPlugins, type PluginModule } from "../../lib/plugin/registry";
import { generatePlugins } from "../../scripts/gen-plugins.mjs";

const SECRET = "s3cr3t-value-xyz";
let dir: string;
let owner: unknown = { id: "o" };
const app = new Hono();
app.onError((e, c) => errorResponse(e, c));
app.use("*", async (c, next) => { c.set("owner" as never, owner as never); await next(); });
app.route("/api", pluginConfigApi);
const save = (id: string, b: unknown) => app.request(`/api/plugins/${id}/config`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) });
const html = async () => { const n = await PluginSettings(); return n ? String(await n.toString()) : ""; };

before(async () => {
  await startDb();
  dir = mkdtempSync(path.join(tmpdir(), "ob-pset-"));
  mkdirSync(path.join(dir, "setty"));
  writeFileSync(path.join(dir, "setty/index.js"), `export default { id: "setty", version: "1.2.3", apiVersion: 1,
    fields: [{ key: "api_key", label: "Setty key", secret: true }, { key: "region", label: "Setty region" }, { key: "extras", type: "boolean", label: "Setty extras" }],
    tools: [{ name: "cfg", title: "c", description: "d", params: [], run: (_a, ctx) => ({ ...ctx.config }) }] };`);
  mkdirSync(path.join(dir, "plain"));
  writeFileSync(path.join(dir, "plain/index.js"), `export default { id: "plain", version: "1", apiVersion: 1, tools: [] };`);
  await generatePlugins({ pluginsDir: dir });
  const { pluginModules } = (await import(pathToFileURL(path.join(dir, ".registry.ts")).href)) as { pluginModules: PluginModule[] };
  assert.deepEqual(registerPlugins(pluginModules).errors, []);
});
after(async () => { registerPlugins([]); rmSync(dir, { recursive: true, force: true }); delete process.env.OB_PLUGIN_SETTY_REGION; await closeDb(); });
beforeEach(async () => { await resetData(); await W`delete from fin_settings where key like 'plugin:%'`; owner = { id: "o" }; delete process.env.OB_PLUGIN_SETTY_REGION; });

let rid = 0;
async function cfg(): Promise<Record<string, string>> {
  const res = await serveMcp(new Request("http://localhost/api/mcp", {
    method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rid, method: "tools/call", params: { name: "x_setty_cfg", arguments: {} } }),
  }), buildServer);
  const { result } = (await res.json()) as { result: { content: { text: string }[] } };
  return JSON.parse(result.content[0].text);
}

describe("plugin settings", () => {
  test("a plugin's fields render in Settings (only plugins that declare fields)", async () => {
    const out = await html();
    assert.match(out, /Setty key/); assert.match(out, /Setty region/); assert.match(out, /Setty extras/);
    assert.match(out, /data-island="ConnectForm"/);
    assert.doesNotMatch(out, /plain/);
  });

  test("saving stores the values: the secret encrypted, and they reach ctx.config", async () => {
    const res = await save("setty", { api_key: SECRET, region: "eu", extras: "true" });
    assert.equal(res.status, 200);
    assert.deepEqual(await cfg(), { api_key: SECRET, region: "eu", extras: "true" });
    const rows = await T`select key, value from fin_settings where key like 'plugin:setty%'`;
    assert.equal(rows.length, 2);
    assert.ok(rows.every((r) => !String(r.value).includes(SECRET)), "the secret is not stored in plain text");
    assert.ok(String(rows.find((r) => r.key === "plugin:setty")!.value).includes("eu"));
  });

  test("a saved secret is shown as saved and never echoed; saving without it keeps it; empty clears other values", async () => {
    await save("setty", { api_key: SECRET, region: "eu" });
    const out = await html();
    assert.ok(!out.includes(SECRET));
    assert.match(out, /Leave blank to keep it/);
    assert.match(out, /&quot;initial&quot;:\{[^}]*&quot;region&quot;:&quot;eu&quot;|"initial":\{[^}]*"region":"eu"/);
    await save("setty", { region: "" });
    assert.deepEqual(await cfg(), { api_key: SECRET });
  });

  test("an environment variable overrides and is shown as locked", async () => {
    process.env.OB_PLUGIN_SETTY_REGION = "from-env";
    await save("setty", { region: "stored" });
    assert.equal((await cfg()).region, "from-env");
    assert.match(await html(), /locked/);
  });

  test("the route rejects unknown fields, bad booleans and unknown plugins, and needs the owner", async () => {
    assert.equal((await save("setty", { nope: "x" })).status, 400);
    assert.equal((await save("setty", { extras: "maybe" })).status, 400);
    assert.equal((await save("ghost", { a: "b" })).status, 404);
    owner = null;
    assert.equal((await save("setty", { region: "x" })).status, 401);
    assert.deepEqual(await T`select 1 from fin_settings where key like 'plugin:setty%'`, []);
  });

  test("boolean fields are validated at load: not combinable with secret or multiline", () => {
    const mod = (f: unknown): PluginModule => ({ source: "p", module: { default: { id: "p", version: "1", apiVersion: 1, fields: [f] } } });
    assert.match(loadPlugins([mod({ key: "a", label: "A", type: "boolean", secret: true })]).errors[0].error, /boolean field cannot be secret/);
    assert.match(loadPlugins([mod({ key: "a", label: "A", type: "number" })]).errors[0].error, /type must be/);
    assert.deepEqual(loadPlugins([mod({ key: "a", label: "A", type: "boolean" })]).plugins[0].fields, [{ key: "a", label: "A", type: "boolean" }]);
  });
});
