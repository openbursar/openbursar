// The data-driven connect forms (F1b): provider `fields` render through the one generic island, the SimpleFIN island is
// gone, Plaid and SnapTrade keep their own UI, and the field shape is the plugin ConfigField (with optional `multiline`).
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { connectCallbackUrl, PROVIDERS, type Provider } from "../../lib/providers";
import { loadPlugins } from "../../lib/plugin/registry";
import { safeRedirect } from "../../src/islands/connect-form";
import { connectFormProps, formProviders, ProviderConnectForm, providerName } from "../../src/ui/provider-forms";

const root = path.resolve(import.meta.dirname, "../..");
const html = async (p: Provider<any> | string): Promise<string> => { // eslint-disable-line @typescript-eslint/no-explicit-any
  const node = ProviderConnectForm({ provider: p });
  return node ? String(await node.toString()) : "";
};
const prov = (over: Partial<Provider<any>>): Provider<any> => ({ // eslint-disable-line @typescript-eslint/no-explicit-any
  id: "rentish", name: "Rentish", description: "d", capabilities: { transactions: false, holdings: false, webhooks: false },
  connect: { kind: "token" }, complete: async () => ({ externalId: "x" }), sync: async () => ({ accounts: [], cursor: null }), ...over,
});

describe("generic connect form", () => {
  test("SimpleFIN declares its setup token as a ConfigField and renders through the ConnectForm island", async () => {
    const sf = PROVIDERS.find((p) => p.id === "simplefin")!;
    assert.deepEqual(sf.fields?.map((f) => f.key), ["setup_token"]);
    const out = await html("simplefin");
    assert.match(out, /data-island="ConnectForm"/);
    assert.match(out, /<label[^>]*>Setup token<\/label>/);
    assert.match(out, /<textarea[^>]*name="setup_token"/, "a multiline field is a textarea");
    assert.match(out, /Connect SimpleFIN/);
    assert.doesNotMatch(out, /SimplefinConnect/);
  });

  test("the SimpleFIN island file and its registration are removed", () => {
    assert.equal(existsSync(path.join(root, "src/islands/simplefin-connect.tsx")), false);
    assert.doesNotMatch(readFileSync(path.join(root, "src/islands/index.ts"), "utf8"), /simplefin-connect/);
    assert.match(readFileSync(path.join(root, "src/islands/index.ts"), "utf8"), /connect-form/);
    for (const f of ["src/ui/setup.tsx", "src/web/pages/settings.tsx"]) assert.doesNotMatch(readFileSync(path.join(root, f), "utf8"), /SimplefinConnect/, f);
  });

  test("Plaid and SnapTrade keep their own UI: no generated form", async () => {
    for (const id of ["plaid", "snaptrade", "csv", "demo"]) {
      assert.equal(connectFormProps(PROVIDERS.find((p) => p.id === id)!), null, id);
      assert.equal(await html(id), "", id);
    }
    assert.match(readFileSync(path.join(root, "src/web/pages/settings.tsx"), "utf8"), /<SnaptradeConnect \/>/);
    assert.deepEqual(formProviders().map((p) => p.id), ["simplefin"]);
  });

  test("secret, plain, required and multiline fields render as password / text / required / textarea", async () => {
    const out = await html(prov({ fields: [
      { key: "api_key", label: "API key", secret: true, required: true, help: "From the dashboard." },
      { key: "addresses", label: "Property addresses", multiline: true, required: true, help: "One per line." },
      { key: "nickname", label: "Nickname" },
    ] }));
    assert.match(out, /<input[^>]*name="api_key"[^>]*type="password"|<input[^>]*type="password"[^>]*name="api_key"/);
    assert.match(out, /<textarea[^>]*name="addresses"/);
    assert.match(out, /<input[^>]*name="nickname"[^>]*type="text"|<input[^>]*type="text"[^>]*name="nickname"/);
    assert.match(out, /From the dashboard\. Stored encrypted\./);
    assert.match(out, /One per line\./);
    assert.match(out, /Connect Rentish/);
    const props = connectFormProps(prov({ fields: [{ key: "api_key", label: "API key", secret: true }, { key: "addresses", label: "A", multiline: true }] }))!;
    assert.equal(props.fields[1].multiline, true);
    assert.equal(props.kind, "token");
  });

  test("a redirect provider gets a form with kind redirect; a provider without fields gets none", async () => {
    const p = prov({ id: "oauthy", name: "Oauthy", connect: { kind: "redirect" }, fields: [{ key: "region", label: "Region" }] });
    assert.equal(connectFormProps(p)!.kind, "redirect");
    assert.equal(await html(prov({ connect: { kind: "redirect" } })), "");
    assert.equal(await html(prov({ connect: { kind: "upload", accept: [".csv"] }, fields: [{ key: "a", label: "A" }] })), "");
  });

  test("display names come from the provider list", () => {
    assert.equal(providerName("simplefin"), "SimpleFIN");
    assert.equal(providerName("csv"), "CSV import");
    assert.equal(providerName("nope"), "nope");
  });

  test("redirect targets must be http(s)", () => {
    assert.equal(safeRedirect("https://bank.example/auth?x=1"), "https://bank.example/auth?x=1");
    for (const bad of ["javascript:alert(1)", "data:text/html,x", "/relative", "", null, 5]) assert.equal(safeRedirect(bad), null, String(bad));
  });

  test("the callback URL is built from the public origin", () => {
    assert.equal(connectCallbackUrl("https://ob.example/", "oauthy"), "https://ob.example/api/connect/oauthy/callback");
  });
});

describe("ConfigField multiline (plugin registry)", () => {
  const plugin = (fields: unknown) => ({ source: "p", module: { default: { id: "demo", version: "1", apiVersion: 1, fields } } });
  test("multiline is optional and kept when set; existing fields are unchanged", () => {
    const r = loadPlugins([plugin([{ key: "api_key", label: "Key", secret: true }, { key: "addresses", label: "Addresses", multiline: true }])]);
    assert.deepEqual(r.errors, []);
    assert.deepEqual(r.plugins[0].fields, [{ key: "api_key", label: "Key", secret: true }, { key: "addresses", label: "Addresses", multiline: true }]);
  });
  test("a non-boolean multiline and a multiline secret are rejected", () => {
    assert.match(loadPlugins([plugin([{ key: "a", label: "A", multiline: "yes" }])]).errors[0].error, /multiline must be true or false/);
    assert.match(loadPlugins([plugin([{ key: "a", label: "A", multiline: true, secret: true }])]).errors[0].error, /cannot be multiline/);
  });
});
