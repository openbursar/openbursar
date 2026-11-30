// Runs the real Worker code (src/app.ts, lib/auth/*, lib/mcp.ts) inside Miniflare: real workerd, real D1 (SQLite)
// and KV, driven over HTTP like a browser or an MCP client would. Only the Next dashboard and the data layer are stubbed.
//
// Why Miniflare directly rather than @cloudflare/vitest-pool-workers: the repo's unit tests are plain node:test files
// run by scripts/test.mjs. vitest-pool-workers would add vitest and a second runner; it also runs the *test* inside
// workerd, whereas here the tests talk HTTP to the Worker, which is what the contract is (cookies, redirects, OAuth).
import { build } from "esbuild";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Miniflare } from "miniflare";

const root = path.resolve(import.meta.dirname, "../..");
export const ORIGIN = "https://ob.test";
export const PASSPHRASE = "correct horse battery staple";

let bundle: Promise<string> | undefined;
/** Bundles tests/unit/auth/entry.ts once per process. The data-layer modules lib/mcp.ts imports are swapped for stubs. */
export function bundleWorker(): Promise<string> {
  return (bundle ??= (async () => {
    const stubs: Record<string, string> = {
      "db": "db.ts", "sync": "sync.ts", "queries": "queries.ts", "settings": "settings.ts", "saved-queries": "saved-queries.ts", "mcp-deps": "mcp-deps.ts",
    };
    const out = await build({
      entryPoints: [path.join(root, "tests/unit/auth/entry.ts")],
      bundle: true, write: false, format: "esm", platform: "neutral", target: "es2022",
      conditions: ["workerd", "worker", "browser", "import"], mainFields: ["browser", "module", "main"],
      external: ["node:*", "cloudflare:*"], logLevel: "silent",
      plugins: [{
        name: "stub-data-layer",
        setup(b) {
          b.onResolve({ filter: /^\.\/[\w-]+$/ }, (a) => {
            const name = a.path.slice(2);
            if (a.importer.endsWith(path.join("lib", "mcp.ts")) && stubs[name]) return { path: path.join(root, "tests/unit/auth/stubs", stubs[name]) };
            return undefined;
          });
        },
      }],
    });
    return out.outputFiles[0].text;
  })());
}

export type Opts = { bindings?: Record<string, string>; persist?: string; schema?: boolean };

export async function startWorker(opts: Opts = {}) {
  const script = await bundleWorker();
  const persist = opts.persist ?? mkdtempSync(path.join(tmpdir(), "ob-auth-"));
  const mf = new Miniflare({
    modules: true, script, compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat", "global_fetch_strictly_public"],
    d1Databases: { DB: "00000000-0000-4000-8000-000000000001" }, kvNamespaces: ["OAUTH_KV"],
    d1Persist: path.join(persist, "d1"), kvPersist: path.join(persist, "kv"),
    bindings: { OWNER_PASSPHRASE: PASSPHRASE, MCP_TOKEN: "static-test-token-0123456789", ...opts.bindings },
  });
  const db = await mf.getD1Database("DB");
  if (opts.schema !== false) {
    const sql = readFileSync(path.join(root, "tests/unit/auth/schema.sql"), "utf8");
    for (const stmt of sql.split(/;\s*\n/).map((s) => s.replace(/^--.*$/gm, "").trim()).filter(Boolean)) {
      await db.prepare(stmt).run().catch((e: Error) => { if (!/already exists/.test(e.message)) throw e; });
    }
  }
  return {
    mf, db, persist, origin: ORIGIN,
    client: () => new Client(mf),
    async dispose(removePersist = true) { await mf.dispose(); if (removePersist) rmSync(persist, { recursive: true, force: true }); },
    async scheduled() { return (await mf.getWorker()).scheduled(); },
  };
}
export type Harness = Awaited<ReturnType<typeof startWorker>>;

export type Res = { status: number; headers: Headers; text: string; json: any };

/** A tiny browser: cookie jar, manual redirects, Origin header on POSTs. */
export class Client {
  jar = new Map<string, string>();
  constructor(private mf: Miniflare) {}
  get cookie() { return [...this.jar].map(([k, v]) => `${k}=${v}`).join("; "); }
  async req(p: string, init: { method?: string; json?: unknown; form?: Record<string, string>; headers?: Record<string, string>; origin?: string | null; bearer?: string } = {}): Promise<Res> {
    const method = init.method ?? (init.json !== undefined || init.form ? "POST" : "GET");
    const headers: Record<string, string> = { ...init.headers };
    if (this.jar.size) headers.cookie = this.cookie + (headers.cookie ? "; " + headers.cookie : "");
    if (method !== "GET" && init.origin !== null) headers.origin ??= init.origin ?? ORIGIN;
    if (init.bearer) headers.authorization = `Bearer ${init.bearer}`;
    let body: string | undefined;
    if (init.json !== undefined) { body = JSON.stringify(init.json); headers["content-type"] = "application/json"; }
    if (init.form) { body = new URLSearchParams(init.form).toString(); headers["content-type"] = "application/x-www-form-urlencoded"; }
    const r = await this.mf.dispatchFetch(p.startsWith("http") ? p : ORIGIN + p, { method, headers, body, redirect: "manual" });
    for (const c of r.headers.getSetCookie()) {
      const [kv, ...attrs] = c.split(";");
      const i = kv.indexOf("=");
      const k = kv.slice(0, i), v = kv.slice(i + 1);
      if (v === "" || /max-age=0/i.test(attrs.join(";"))) this.jar.delete(k); else this.jar.set(k, v);
    }
    const text = await r.text();
    let json: any; try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: r.status, headers: r.headers as unknown as Headers, text, json };
  }
}
