// Plugin loader checks (no database): ids, apiVersion, name collisions, fields and params; the generator
// (scripts/gen-plugins.mjs) and the git-ignore of its output; and the Worker size cost of the machinery with zero plugins.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { build } from "esbuild";
import { loadPlugins, type PluginModule } from "../../lib/plugin/registry";
import { generatePlugins, findPlugins } from "../../scripts/gen-plugins.mjs";

const root = path.resolve(import.meta.dirname, "../..");
const ok = (over: Record<string, unknown> = {}) => ({
  id: "demo", version: "1.0.0", apiVersion: 1,
  tools: [{ name: "hello", title: "Hello", description: "d", params: [], run: async () => 1 }],
  ...over,
});
const mod = (source: string, plugin: unknown): PluginModule => ({ source, module: { default: plugin } });
const errorsOf = (...mods: PluginModule[]) => loadPlugins(mods).errors.map((e) => e.error);

describe("plugin load checks", () => {
  test("a valid plugin loads with namespaced tool names", () => {
    const r = loadPlugins([mod("plugins/demo", ok())]);
    assert.deepEqual(r.errors, []);
    assert.equal(r.plugins[0].tools[0].name, "x_demo_hello");
  });
  test("a bare export without default is accepted (the module is the plugin)", () => {
    assert.equal(loadPlugins([{ source: "s", module: ok() }]).plugins.length, 1);
  });
  test("bad ids are skipped with an error: uppercase, leading digit, dash, empty, over 46 chars, missing", () => {
    for (const id of ["Coffee", "9lives", "my-plugin", "", "a".repeat(47), undefined]) {
      const r = loadPlugins([mod("plugins/x", ok({ id }))]);
      assert.equal(r.plugins.length, 0, `id ${String(id)}`);
      assert.match(r.errors[0].error, /Invalid plugin id/);
    }
    assert.equal(loadPlugins([mod("plugins/x", ok({ id: "a".repeat(46) }))]).plugins.length, 1, "46 chars is a valid id");
  });
  test("a wrong or missing apiVersion is skipped", () => {
    assert.match(errorsOf(mod("p", ok({ apiVersion: 2 })))[0], /apiVersion/);
    assert.match(errorsOf(mod("p", ok({ apiVersion: undefined })))[0], /apiVersion/);
    assert.match(errorsOf(mod("p", ok({ apiVersion: "1" })))[0], /apiVersion/);
  });
  test("a colliding tool name is skipped: inside a plugin, across plugins (underscore join), and with reserved names", () => {
    const t = (name: string) => ({ name, title: "t", description: "d", params: [], run: async () => 1 });
    assert.match(errorsOf(mod("p", ok({ tools: [t("a"), t("a")] })))[0], /already taken/);
    // x_a_b_c from both plugin "a" tool "b_c" and plugin "a_b" tool "c"
    const r = loadPlugins([mod("plugins/a", ok({ id: "a", tools: [t("b_c")] })), mod("plugins/a_b", ok({ id: "a_b", tools: [t("c")] }))]);
    assert.deepEqual(r.plugins.map((p) => p.id), ["a"]);
    assert.match(r.errors[0].error, /x_a_b_c is already taken/);
    const reserved = loadPlugins([mod("p", ok())], { reservedTools: ["x_demo_hello"] });
    assert.equal(reserved.plugins.length, 0);
  });
  test("a skipped plugin does not reserve its names, and the others still load", () => {
    const t = (name: string) => ({ name, title: "t", description: "d", params: [], run: async () => 1 });
    const r = loadPlugins([
      mod("plugins/bad", ok({ id: "bad", apiVersion: 9, tools: [t("x")] })),
      mod("plugins/good", ok({ id: "good", tools: [t("x")] })),
    ]);
    assert.deepEqual(r.plugins.map((p) => p.id), ["good"]);
    assert.equal(r.errors.length, 1);
  });
  test("duplicate plugin ids: the second is skipped", () => {
    const r = loadPlugins([mod("plugins/a", ok()), mod("plugins/b", ok())]);
    assert.equal(r.plugins.length, 1);
    assert.match(r.errors[0].error, /already used/);
  });
  test("tool shape errors: bad name, missing run, bad param, too many params, long names", () => {
    const t = (over: Record<string, unknown>) => mod("p", ok({ tools: [{ name: "n", title: "t", description: "d", params: [], run: async () => 1, ...over }] }));
    assert.match(errorsOf(t({ name: "Bad-Name" }))[0], /name must match/);
    assert.match(errorsOf(t({ run: undefined }))[0], /run must be a function/);
    assert.match(errorsOf(t({ params: [{ name: "x", type: "boolean" }] }))[0], /type must be/);
    assert.match(errorsOf(t({ params: Array.from({ length: 9 }, (_, i) => ({ name: `p${i}`, type: "text" })) }))[0], /At most 8/);
    assert.match(errorsOf(t({ title: "" }))[0], /title and description/);
    assert.match(errorsOf(t({ name: "n".repeat(60) }))[0], /longer than 64/);
  });
  test("fields are validated: key format, duplicates; flags are kept", () => {
    assert.match(errorsOf(mod("p", ok({ fields: [{ key: "API Key", label: "k" }] })))[0], /key must match/);
    assert.match(errorsOf(mod("p", ok({ fields: [{ key: "a", label: "k" }, { key: "a", label: "k" }] })))[0], /used twice/);
    const r = loadPlugins([mod("p", ok({ fields: [{ key: "api_key", label: "API key", secret: true, required: true, help: "h" }] }))]);
    assert.deepEqual(r.plugins[0].fields, [{ key: "api_key", label: "API key", secret: true, required: true, help: "h" }]);
  });
  test("providers are validated and kept; on is accepted for a later milestone", () => {
    const prov = { id: "x", name: "X", description: "d", capabilities: { transactions: false, holdings: false, webhooks: false }, connect: { kind: "token" }, fields: [{ key: "k", label: "K" }], complete: async () => ({ externalId: "x" }), sync: async () => ({ accounts: [], cursor: null }) };
    assert.match(errorsOf(mod("p", ok({ providers: [{ id: "x" }] })))[0], /providers\[0\]/);
    const r = loadPlugins([mod("p", ok({ providers: [prov], on: { "sync.completed": async () => {} } }))]);
    assert.equal(r.plugins.length, 1);
    assert.equal((r.plugins[0].plugin.providers ?? []).length, 1);
    assert.match(errorsOf(mod("p", ok({ providers: "nope" })))[0], /providers must be a list/);
  });
  test("a module that is not an object is skipped; the loader never throws", () => {
    for (const m of [null, 5, "x", undefined]) assert.equal(loadPlugins([{ source: "p", module: m }]).errors.length, 1);
  });
});

describe("plugins/.registry.ts generator", () => {
  const tmp = () => mkdtempSync(path.join(tmpdir(), "ob-plugins-"));
  test("imports every plugins/*/index.{ts,js}, sorted, ignoring dot/underscore dirs and folders without an index", async () => {
    const dir = tmp();
    try {
      for (const [d, f] of [["b", "index.js"], ["a", "index.ts"], [".hidden", "index.js"], ["_off", "index.js"], ["empty", "other.js"]]) {
        mkdirSync(path.join(dir, d), { recursive: true });
        writeFileSync(path.join(dir, d, f), "export default {};\n");
      }
      writeFileSync(path.join(dir, "README.md"), "x");
      const found = await generatePlugins({ pluginsDir: dir });
      assert.deepEqual(found.map((p: { dir: string }) => p.dir), ["a", "b"]);
      const text = readFileSync(path.join(dir, ".registry.ts"), "utf8");
      assert.match(text, /import \* as p0 from "\.\/a\/index";/);
      assert.match(text, /import \* as p1 from "\.\/b\/index\.js";/);
      assert.match(text, /source: "plugins\/b", module: p1/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  test("zero plugins produce an empty, valid registry; it is regenerated when plugins change and untouched otherwise", async () => {
    const dir = tmp();
    try {
      await generatePlugins({ pluginsDir: dir });
      const file = path.join(dir, ".registry.ts");
      assert.match(readFileSync(file, "utf8"), /pluginModules: .*\[\n\];/);
      cpSync(path.join(root, "examples/plugins/coffee"), path.join(dir, "coffee"), { recursive: true });
      await generatePlugins({ pluginsDir: dir });
      assert.match(readFileSync(file, "utf8"), /plugins\/coffee/);
      rmSync(path.join(dir, "coffee"), { recursive: true });
      await generatePlugins({ pluginsDir: dir });
      assert.doesNotMatch(readFileSync(file, "utf8"), /coffee/);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  test("plugins/.registry.ts is git-ignored, and the repo's own copy is regenerated by the script", () => {
    execFileSync("git", ["check-ignore", "-q", "plugins/.registry.ts"], { cwd: root });
    const file = path.join(root, "plugins/.registry.ts");
    rmSync(file, { force: true });
    execFileSync(process.execPath, ["scripts/gen-plugins.mjs"], { cwd: root });
    assert.match(readFileSync(file, "utf8"), /export const pluginModules/);
    assert.deepEqual(execFileSync("git", ["ls-files", "-co", "--exclude-standard", "plugins"], { cwd: root }).toString().trim().split("\n").filter(Boolean), ["plugins/README.md"]);
  });
  test("findPlugins on a missing directory is empty", () => {
    assert.deepEqual(findPlugins(path.join(tmpdir(), "ob-no-such-dir")), []);
  });
});

describe("Worker bundle cost with zero plugins", () => {
  // Bundles src/worker.ts (minified, workerd conditions) twice: as is, and with lib/plugin/* and the generated registry
  // replaced by no-op stubs. The difference is what the plugin machinery adds when no plugin is installed.
  test("grows by under 5 KiB gzip", async () => {
    const bundle = async (stub: boolean) => {
      const r = await build({
        entryPoints: [path.join(root, "src/worker.ts")], bundle: true, write: false, minify: true, format: "esm", platform: "neutral", target: "es2022",
        conditions: ["workerd", "worker", "browser", "import"], mainFields: ["browser", "module", "main"],
        external: ["node:*", "cloudflare:*"], logLevel: "silent", jsx: "automatic", jsxImportSource: "hono/jsx",
        define: { "process.env.NODE_ENV": '"production"' }, tsconfig: path.join(root, "tsconfig.json"),
        plugins: stub ? [{
          name: "no-plugins",
          setup(b) {
            const noop = "export const registerPlugins=()=>{};export const getPluginRegistry=()=>({plugins:[],errors:[]});export const runPluginTool=async()=>'null';export const pluginModules=[];";
            b.onResolve({ filter: /plugin\/registry$|plugins\/\.registry$/ }, (a) => ({ path: a.path, namespace: "noplug" }));
            b.onLoad({ filter: /.*/, namespace: "noplug" }, () => ({ contents: noop, loader: "js" }));
          },
        }] : [],
      });
      return gzipSync(r.outputFiles[0].contents).length;
    };
    const [without, withIt] = [await bundle(true), await bundle(false)];
    const growth = withIt - without;
    console.log(`worker bundle (esbuild, gzip): ${(without / 1024).toFixed(1)} KiB -> ${(withIt / 1024).toFixed(1)} KiB, +${(growth / 1024).toFixed(2)} KiB`);
    assert.ok(growth < 5 * 1024, `plugin machinery adds ${growth} bytes gzip (limit 5120)`);
  });
});
