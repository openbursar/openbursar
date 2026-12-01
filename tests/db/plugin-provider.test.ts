// Plugin providers (F1c): examples/plugins/fakebank loaded the way a user installs it (copied into plugins/, registry
// generated), then connected through the owner API's generic form endpoint, synced on a cron tick and disconnected.
import { closeDb, count, resetData, startDb, T, W } from "../helpers/db";
import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Hono } from "hono";
import { ownerApi } from "../../src/web/api";
import { errorResponse } from "../../lib/http";
import { PROVIDERS } from "../../lib/providers";
import { syncAll } from "../../lib/sync";
import { registerPlugins, type PluginModule } from "../../lib/plugin/registry";
import { connectFormProps, formProviders } from "../../src/ui/provider-forms";
import { generatePlugins } from "../../scripts/gen-plugins.mjs";

const root = path.resolve(import.meta.dirname, "../..");
let dir: string;
let skipped: { source: string; error: string }[] = [];
const app = new Hono();
app.onError((e, c) => errorResponse(e, c));
app.route("/", ownerApi);
const post = (p: string, body: unknown) => app.request(p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
async function until(cond: () => Promise<boolean>, what: string) {
  for (let i = 0; i < 100; i++) { if (await cond()) return; await new Promise((r) => setTimeout(r, 50)); }
  assert.fail(`timed out waiting for ${what}`);
}

before(async () => {
  await startDb();
  dir = mkdtempSync(path.join(tmpdir(), "ob-prov-"));
  cpSync(path.join(root, "examples/plugins/fakebank"), path.join(dir, "fakebank"), { recursive: true });
  const bad = (d: string, src: string) => { mkdirSync(path.join(dir, d)); writeFileSync(path.join(dir, d, "index.js"), src); };
  const prov = (id: string, extra = "") => `{ id: "${id}", name: "N", description: "d", capabilities: { transactions: false, holdings: false, webhooks: false }, connect: { kind: "token" }, fields: [{ key: "k", label: "K" }], complete: async () => ({ externalId: "x" }), sync: async () => ({ accounts: [], cursor: null }) ${extra} }`;
  bad("clash", `export default { id: "clash", version: "1", apiVersion: 1, providers: [${prov("plaid")}] };`);
  bad("clash2", `export default { id: "clash2", version: "1", apiVersion: 1, providers: [${prov("simplefin")}] };`);
  bad("nofields", `export default { id: "nofields", version: "1", apiVersion: 1, providers: [{ ...${prov("nofields")}, fields: undefined }] };`);
  await generatePlugins({ pluginsDir: dir });
  const { pluginModules } = (await import(pathToFileURL(path.join(dir, ".registry.ts")).href)) as { pluginModules: PluginModule[] };
  skipped = registerPlugins(pluginModules).errors;
});
after(async () => { registerPlugins([]); rmSync(dir, { recursive: true, force: true }); await closeDb(); });
beforeEach(async () => { await resetData(); await W`delete from fin_data`; });

describe("plugin providers", () => {
  test("a plugin provider id equal to a built-in's is rejected at load; the others still load", () => {
    for (const s of ["plugins/clash", "plugins/clash2"]) {
      const e = skipped.find((x) => x.source === s);
      assert.ok(e, `${s} skipped`);
      assert.match(e.error, /taken by a built-in provider/);
    }
    assert.match(skipped.find((x) => x.source === "plugins/nofields")!.error, /needs fields/);
    assert.equal(PROVIDERS.filter((p) => p.id === "plaid").length, 1);
    assert.equal(PROVIDERS.filter((p) => p.id === "fakebank").length, 1);
  });

  test("the provider appears with its generated connect form (Settings > Data sources)", () => {
    const p = formProviders().find((x) => x.id === "fakebank");
    assert.ok(p, "listed by formProviders");
    const props = connectFormProps(p)!;
    assert.equal(props.kind, "token");
    assert.deepEqual(props.fields.map((f) => [f.key, f.secret]), [["access_token", true]]);
  });

  test("connects through the generic form endpoint, stores the secret encrypted and runs the first sync", async () => {
    const res = await post("/connect/fakebank/complete", { access_token: "tok-abcdef-secret" });
    assert.equal(res.status, 200);
    const { connection_id } = (await res.json()) as { connection_id: string };
    await until(async () => (await count("accounts")) === 1, "first sync");
    const [c] = await T`select provider, secret_enc, institution_name from fin_connections where id = ${connection_id}`;
    assert.equal(c.provider, "fakebank");
    assert.equal(c.institution_name, "Fake Bank");
    assert.ok(c.secret_enc && !String(c.secret_enc).includes("tok-abcdef-secret"), "secret is encrypted at rest");
    assert.equal(await count("transactions"), 1);
    const [d] = await T`select value from agent_data where namespace = 'x_fakebank' and key = 'syncs'`;
    assert.equal(d.value, "1", "the provider got ctx.data from the plugin ctx");
  });

  test("a thrown error from complete reaches the form as a message, not a 500", async () => {
    const res = await post("/connect/fakebank/complete", { access_token: "bad" });
    assert.equal(res.status, 502);
    const body = (await res.json()) as { error: string; code?: string };
    assert.match(body.error, /rejected that token/);
    assert.equal(body.code, "BAD_TOKEN");
    assert.equal(await count("connections"), 0);
  });

  test("syncs on a cron tick and can be disconnected", async () => {
    const res = await post("/connect/fakebank/complete", { access_token: "tok-zzzzzz" });
    const { connection_id } = (await res.json()) as { connection_id: string };
    await until(async () => (await count("accounts")) === 1, "first sync");
    await until(async () => (await T`select 1 from fin_connections where id = ${connection_id} and last_synced_at is not null`).length === 1, "first sync recorded");
    const out = await syncAll("cron");
    assert.equal(out.length, 1);
    assert.deepEqual(out[0].errors, []);
    const [d] = await T`select value from agent_data where namespace = 'x_fakebank' and key = 'syncs'`;
    assert.equal(d.value, "2");
    const [a] = await T`select current_balance_cents from fin_accounts`;
    assert.equal(a.current_balance_cents, 100200);
    const del = await app.request(`/connections/${connection_id}`, { method: "DELETE" });
    assert.ok(del.status < 300, `status ${del.status}`);
    assert.equal(await count("connections"), 0);
    const [g] = await T`select value from agent_data where namespace = 'x_fakebank' and key = 'disconnected'`;
    assert.ok(g, "disconnect() ran with the plugin ctx");
  });
});
