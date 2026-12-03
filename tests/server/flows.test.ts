// The built Node server (dist/server.mjs, bundled by scripts/build-server.mjs) over real HTTP on a temp database and
// port: health, owner claim + passkey login, OAuth (metadata, registration, authorize, token, refresh; all stored in
// SqlKv/fin_kv), MCP with the access token, and the unauthenticated 401 challenge. No Miniflare: this is plain Node.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { VirtualAuthenticator } from "../helpers/virtual-authenticator";

const root = path.resolve(import.meta.dirname, "../..");
const PASSPHRASE = "flows-test-passphrase-0123456789";
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const MCP_HEADERS = { accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" };

let dir: string, dbFile: string, port: number, origin: string, rpId: string, child: ChildProcess, log = "";
const auth = () => authenticator;
let authenticator: VirtualAuthenticator;

const freePort = () => new Promise<number>((res, rej) => {
  const s = createServer();
  s.once("error", rej);
  s.listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => res(p)); });
});

type Res = { status: number; headers: Headers; text: string; json: any };
/** A tiny browser: cookie jar, manual redirects, Origin header on POSTs. */
class Client {
  jar = new Map<string, string>();
  async req(p: string, init: { method?: string; json?: unknown; form?: Record<string, string>; headers?: Record<string, string>; origin?: string | null; bearer?: string } = {}): Promise<Res> {
    const method = init.method ?? (init.json !== undefined || init.form ? "POST" : "GET");
    const headers: Record<string, string> = { ...init.headers };
    if (this.jar.size) headers.cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join("; ");
    if (method !== "GET" && init.origin !== null) headers.origin ??= init.origin ?? origin;
    if (init.bearer) headers.authorization = `Bearer ${init.bearer}`;
    let body: string | undefined;
    if (init.json !== undefined) { body = JSON.stringify(init.json); headers["content-type"] = "application/json"; }
    if (init.form) { body = new URLSearchParams(init.form).toString(); headers["content-type"] = "application/x-www-form-urlencoded"; }
    const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers, body, redirect: "manual" });
    for (const c of r.headers.getSetCookie()) {
      const [kv, ...attrs] = c.split(";");
      const i = kv.indexOf("=");
      const k = kv.slice(0, i), v = kv.slice(i + 1);
      if (v === "" || /max-age=0/i.test(attrs.join(";"))) this.jar.delete(k); else this.jar.set(k, v);
    }
    const text = await r.text();
    let json: any; try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: r.status, headers: r.headers, text, json };
  }
}

const pkce = () => { const v = randomBytes(32).toString("base64url"); return { verifier: v, challenge: createHash("sha256").update(v).digest("base64url") }; };
const escHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const rpc = (token: string | undefined, method: string, params: unknown = {}, id = 1) =>
  new Client().req("/api/mcp", { json: { jsonrpc: "2.0", id, method, params }, headers: MCP_HEADERS, bearer: token, origin: null });

before(async () => {
  const b = spawnSync(process.execPath, ["scripts/build-server.mjs"], { cwd: root, encoding: "utf8" });
  assert.equal(b.status, 0, b.stderr + b.stdout);
  dir = mkdtempSync(path.join(tmpdir(), "ob-server-"));
  dbFile = path.join(dir, "data", "openbursar.db");
  port = await freePort();
  origin = `http://localhost:${port}`;
  rpId = "localhost";
  authenticator = new VirtualAuthenticator(origin, rpId);
  child = spawn(process.execPath, [path.join(root, "dist/server.mjs")], {
    cwd: dir, stdio: ["ignore", "pipe", "pipe"],
    env: { PATH: process.env.PATH, OWNER_PASSPHRASE: PASSPHRASE, BASE_URL: origin, PORT: String(port), OB_DB_PATH: dbFile, HOST: "127.0.0.1", OB_SYNC: "off" },
  });
  child.stdout!.on("data", (d) => { log += d; });
  child.stderr!.on("data", (d) => { log += d; });
  const deadline = Date.now() + 20_000;
  while (!/listening on/.test(log)) {
    if (child.exitCode !== null) throw new Error("server exited early:\n" + log);
    if (Date.now() > deadline) throw new Error("server did not start:\n" + log);
    await new Promise((r) => setTimeout(r, 50));
  }
});
after(async () => {
  if (child && child.exitCode === null) { child.kill("SIGTERM"); await new Promise((r) => child.once("exit", r)); }
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe("node server flows (dist/server.mjs over HTTP)", () => {
  const state: { owner?: Client; clientId?: string; access?: string; refresh?: string } = {};

  it("(1) /healthz answers 200 {ok:true} without a session", async () => {
    const r = await new Client().req("/healthz");
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { ok: true });
  });

  it("(2) claim with the passphrase, register a passkey, sign in with it", async () => {
    const c = new Client();
    assert.equal((await c.req("/login")).status, 200);
    const o = await c.req("/auth/register/options", { json: { setupCode: PASSPHRASE } });
    assert.equal(o.status, 200, o.text);
    const v = await c.req("/auth/register/verify", { json: { label: "Laptop", response: auth().create(o.json) } });
    assert.equal(v.status, 200, v.text);
    // a fresh browser signs in with the passkey
    const s = new Client();
    const lo = await s.req("/auth/login/options", { json: {} });
    assert.equal(lo.status, 200, lo.text);
    const lv = await s.req("/auth/login/verify", { json: { response: auth().get(lo.json) } });
    assert.equal(lv.status, 200, lv.text);
    const page = await s.req("/");
    assert.equal(page.status, 200, "the dashboard renders for a signed-in owner");
    assert.equal((await new Client().req("/")).status, 302, "and redirects an anonymous browser to /login");
    state.owner = s;
  });

  it("(3) OAuth: metadata, dynamic registration, authorize + token exchange, refresh; stored through SqlKv", async () => {
    const meta = await new Client().req("/.well-known/oauth-authorization-server");
    assert.equal(meta.status, 200);
    assert.equal(meta.json.issuer, origin);
    assert.equal(meta.json.registration_endpoint, origin + "/register");
    const rm = await new Client().req("/.well-known/oauth-protected-resource/api/mcp");
    assert.equal(rm.status, 200);
    assert.equal(rm.json.resource, origin + "/api/mcp");

    const reg = await new Client().req("/register", { json: { client_name: "Flows test", redirect_uris: [REDIRECT], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" } });
    assert.equal(reg.status, 201, reg.text);
    const clientId = reg.json.client_id as string;
    state.clientId = clientId;

    const { verifier, challenge } = pkce();
    const q = "/authorize?" + new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256", state: "st-1", scope: "mcp:read", resource: origin + "/api/mcp" });
    const g = await state.owner!.req(q);
    assert.equal(g.status, 200, g.text);
    const handle = /name="handle" value="([^"]+)"/.exec(g.text)?.[1];
    assert.ok(handle, "consent page carries a handle");
    const p = await state.owner!.req("/authorize", { form: { handle: handle!, decision: "allow" } });
    assert.equal(p.status, 302, p.text);
    const loc = new URL(p.headers.get("location")!);
    assert.equal(loc.origin + loc.pathname, REDIRECT);
    assert.equal(loc.searchParams.get("state"), "st-1");
    const code = loc.searchParams.get("code")!;
    assert.ok(code);

    const t = await new Client().req("/token", { form: { grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: clientId, code_verifier: verifier, resource: origin + "/api/mcp" }, origin: null });
    assert.equal(t.status, 200, t.text);
    assert.ok(t.json.access_token && t.json.refresh_token);
    state.access = t.json.access_token; state.refresh = t.json.refresh_token;

    const r = await new Client().req("/token", { form: { grant_type: "refresh_token", refresh_token: state.refresh!, client_id: clientId }, origin: null });
    assert.equal(r.status, 200, r.text);
    assert.ok(r.json.access_token);
    assert.notEqual(r.json.access_token, state.access);
    state.access = r.json.access_token; state.refresh = r.json.refresh_token ?? state.refresh;

    // everything the provider keeps is in fin_kv (SqlKv), in the database file
    const db = new DatabaseSync(dbFile, { readOnly: true });
    try {
      const keys = (db.prepare("select key from fin_kv").all() as { key: string }[]).map((k) => k.key);
      for (const prefix of ["client:", "grant:", "token:"]) assert.ok(keys.some((k) => k.startsWith(prefix)), `fin_kv has a ${prefix}* key (have: ${keys.join(", ")})`);
      assert.ok(keys.some((k) => k === `client:${clientId}`));
    } finally { db.close(); }
  });

  it("(4) MCP tools/list and the overview tool answer 200 with the access token", async () => {
    const list = await rpc(state.access, "tools/list");
    assert.equal(list.status, 200, list.text);
    const names = (list.json.result.tools as { name: string }[]).map((t) => t.name);
    assert.ok(names.includes("overview"), names.join(","));
    const ov = await rpc(state.access, "tools/call", { name: "overview", arguments: {} }, 2);
    assert.equal(ov.status, 200, ov.text);
    assert.ok(!ov.json.error && !ov.json.result.isError, ov.text);
    assert.ok(ov.json.result.content[0].text.length > 0);
  });

  it("(5) /api/mcp without a token is 401 with a WWW-Authenticate challenge", async () => {
    const r = await rpc(undefined, "tools/list");
    assert.equal(r.status, 401);
    const www = r.headers.get("www-authenticate")!;
    assert.match(www, /^Bearer /);
    assert.equal(/resource_metadata="([^"]+)"/.exec(www)![1], origin + "/.well-known/oauth-protected-resource/api/mcp");
    assert.equal((await rpc("not-a-token", "tools/list")).status, 401);
  });

  it("(6) Settings -> Privacy & data: S&P 500 benchmark toggle", async () => {
    const readSetting = (): boolean | undefined => {
      const db = new DatabaseSync(dbFile, { readOnly: true });
      try {
        const row = db.prepare("select value from fin_settings where key = ?").get("benchmark.sp500.enabled") as { value: string } | undefined;
        return row ? JSON.parse(row.value) : undefined;
      } finally { db.close(); }
    };
    const extractForm = (html: string) => {
      const m = /<form[^>]*action="\/actions\/benchmark"[^>]*>([\s\S]*?)<\/form>/.exec(html);
      assert.ok(m, "settings page renders /actions/benchmark form");
      const hidden = /name="on"[^>]*value="([^"]*)"|value="([^"]*)"[^>]*name="on"/.exec(m[1]);
      const checked = /role="switch"[^>]*aria-checked="([^"]*)"|aria-checked="([^"]*)"[^>]*role="switch"/.exec(m[1]);
      return {
        formHtml: m[1],
        hiddenVal: hidden?.[1] ?? hidden?.[2],
        ariaChecked: checked?.[1] ?? checked?.[2],
      };
    };

    // Default: enabled (aria-checked="true", hidden input="0")
    const s0 = await state.owner!.req("/settings");
    assert.equal(s0.status, 200);
    const f0 = extractForm(s0.text);
    assert.equal(f0.ariaChecked, "true");
    assert.equal(f0.hiddenVal, "0");
    assert.match(f0.formHtml, />On</);

    // Signed out: rejected, setting unchanged
    const unauth = await new Client().req("/actions/benchmark", { form: { on: "0" } });
    assert.equal(unauth.status, 401);
    assert.equal(readSetting(), undefined);

    // Wrong or missing Origin: rejected by CSRF check, unchanged
    const badOrigin = await state.owner!.req("/actions/benchmark", { form: { on: "0" }, origin: "https://evil.example" });
    assert.equal(badOrigin.status, 403);
    const noOrigin = await state.owner!.req("/actions/benchmark", { form: { on: "0" }, origin: null });
    assert.equal(noOrigin.status, 403);
    assert.equal(readSetting(), undefined);

    // Signed-in POST on=0 turns it off and redirects 303 to /settings#privacy
    const off = await state.owner!.req("/actions/benchmark", { form: { on: "0" } });
    assert.equal(off.status, 303);
    assert.equal(off.headers.get("location"), "/settings#privacy");
    assert.equal(readSetting(), false);

    // Settings page now renders aria-checked="false" and hidden input="1"
    const s1 = await state.owner!.req("/settings");
    assert.equal(s1.status, 200);
    const f1 = extractForm(s1.text);
    assert.equal(f1.ariaChecked, "false");
    assert.equal(f1.hiddenVal, "1");
    assert.match(f1.formHtml, />Off</);

    // Junk value changes nothing
    const junk = await state.owner!.req("/actions/benchmark", { form: { on: "yes" } });
    assert.equal(junk.status, 303);
    assert.equal(junk.headers.get("location"), "/settings#privacy");
    assert.equal(readSetting(), false);

    // Signed-in POST on=1 turns it back on
    const on = await state.owner!.req("/actions/benchmark", { form: { on: "1" } });
    assert.equal(on.status, 303);
    assert.equal(on.headers.get("location"), "/settings#privacy");
    assert.equal(readSetting(), true);

    const s2 = await state.owner!.req("/settings");
    assert.equal(s2.status, 200);
    const f2 = extractForm(s2.text);
    assert.equal(f2.ariaChecked, "true");
    assert.equal(f2.hiddenVal, "0");
  });

  it("(7) /actions/merchant-category: owner-only, sets & clears override, MCP remains read-only", async () => {
    // Unauthenticated & bad-origin rejected
    const unauth = await new Client().req("/actions/merchant-category", { json: { merchant: "Metro Gym", category: "PERSONAL_CARE" } });
    assert.equal(unauth.status, 401);
    const badOrigin = await state.owner!.req("/actions/merchant-category", { json: { merchant: "Metro Gym", category: "PERSONAL_CARE" }, origin: "https://evil.example" });
    assert.equal(badOrigin.status, 403);

    // Non-string merchant & invalid category return 400 with clean messages
    const badMerchant = await state.owner!.req("/actions/merchant-category", { json: { merchant: 123, category: "PERSONAL_CARE" } });
    assert.equal(badMerchant.status, 400);
    assert.equal(badMerchant.json.error, "Merchant name must be text.");
    const badCat = await state.owner!.req("/actions/merchant-category", { json: { merchant: "Metro Gym", category: "NO_SUCH_CATEGORY" } });
    assert.equal(badCat.status, 400);

    // Owner sets, overwrites, restores via previousCategory, and clears merchant category override
    const setRes = await state.owner!.req("/actions/merchant-category", { json: { merchant: "Metro Gym", category: "PERSONAL_CARE" } });
    assert.equal(setRes.status, 200, setRes.text);
    assert.equal(setRes.json.ok, true);
    assert.equal(setRes.json.previousCategory, null);
    assert.ok(typeof setRes.json.ruleId === "string");

    const db = new DatabaseSync(dbFile, { readOnly: true });
    try {
      const rule = db.prepare("select match, action from fin_rules where id = ?").get(setRes.json.ruleId) as { match: string; action: string } | undefined;
      assert.ok(rule);
      assert.deepEqual(JSON.parse(rule.match), { merchant_exact: "Metro Gym" });
      assert.deepEqual(JSON.parse(rule.action), { category: "PERSONAL_CARE", is_transfer: false });
    } finally { db.close(); }

    const overwriteRes = await state.owner!.req("/actions/merchant-category", { json: { merchant: "Metro Gym", category: "FOOD_AND_DRINK" } });
    assert.equal(overwriteRes.status, 200, overwriteRes.text);
    assert.equal(overwriteRes.json.ok, true);
    assert.equal(overwriteRes.json.previousCategory, "PERSONAL_CARE");

    const restoreRes = await state.owner!.req("/actions/merchant-category", { json: { merchant: "Metro Gym", category: overwriteRes.json.previousCategory } });
    assert.equal(restoreRes.status, 200, restoreRes.text);
    assert.equal(restoreRes.json.ok, true);
    assert.equal(restoreRes.json.previousCategory, "FOOD_AND_DRINK");

    const dbRestored = new DatabaseSync(dbFile, { readOnly: true });
    try {
      const rule = dbRestored.prepare("select action from fin_rules where id = ?").get(restoreRes.json.ruleId) as { action: string } | undefined;
      assert.ok(rule);
      assert.deepEqual(JSON.parse(rule.action), { category: "PERSONAL_CARE", is_transfer: false });
    } finally { dbRestored.close(); }

    const clearRes = await state.owner!.req("/actions/merchant-category", { json: { merchant: "Metro Gym", category: null } });
    assert.equal(clearRes.status, 200, clearRes.text);
    assert.equal(clearRes.json.ok, true);
    assert.equal(clearRes.json.ruleId, null);
    assert.equal(clearRes.json.previousCategory, "PERSONAL_CARE");

    // MCP tool list still contains zero write tools
    const list = await rpc(state.access, "tools/list");
    assert.equal(list.status, 200, list.text);
    const names = (list.json.result.tools as { name: string }[]).map((t) => t.name);
    for (const n of names) assert.doesNotMatch(n, /^(set|update|delete|create|review|mark)_|_(set|update|delete|create)$/, n);
  });

  it("(8) Settings -> Connect your AI (/settings/connect and /api/connect/grants)", async () => {
    const unauthPage = await new Client().req("/settings/connect");
    assert.equal(unauthPage.status, 302);
    assert.equal(unauthPage.headers.get("location"), `${origin}/login?next=%2Fsettings%2Fconnect`);

    const unauthGrants = await new Client().req("/api/connect/grants");
    assert.equal(unauthGrants.status, 401);

    const page = await state.owner!.req("/settings/connect");
    assert.equal(page.status, 200);
    assert.equal(page.headers.get("cache-control"), "private, no-store");
    assert.match(page.text, /Connect your AI/);
    assert.match(page.text, /Let the AI you already use read your finances\./);
    assert.ok(page.text.includes(`${origin}/api/mcp`) || page.text.includes(`http://127.0.0.1:${port}/api/mcp`), "renders site MCP URL");
    assert.match(page.text, /\d+ tools?\. None can edit your data or move money\./);
    assert.match(page.text, /Steps were last checked on 1 December 2026\./);
    assert.match(page.text, /Claude Code/);

    const grants = await state.owner!.req("/api/connect/grants");
    assert.equal(grants.status, 200);
    assert.equal(grants.headers.get("cache-control"), "no-store");
    assert.ok(Array.isArray(grants.json?.grants) && grants.json.grants.length >= 1, grants.text);
    const allowedKeys = new Set(["id", "clientId", "clientName", "redirectHost", "createdAt", "lastUsedAt"]);
    for (const g of grants.json.grants as Record<string, unknown>[]) {
      for (const k of Object.keys(g)) {
        assert.ok(allowedKeys.has(k), `unexpected grant field: ${k}`);
      }
    }
    const target = grants.json.grants.find((g: { redirectHost?: string }) => g.redirectHost === "claude.ai") as { id: string } | undefined;
    assert.ok(target, grants.text);

    const unauthRevoke = await new Client().req(`/actions/grants/${encodeURIComponent(target.id)}/revoke`, { json: {} });
    assert.equal(unauthRevoke.status, 401);

    const badOriginRevoke = await state.owner!.req(`/actions/grants/${encodeURIComponent(target.id)}/revoke`, {
      json: {},
      origin: "https://evil.example",
    });
    assert.equal(badOriginRevoke.status, 403);

    const revoke = await state.owner!.req(`/actions/grants/${encodeURIComponent(target.id)}/revoke`, { json: {} });
    assert.equal(revoke.status, 200);
    assert.deepEqual(revoke.json, { ok: true });
  });

  it("(8) static assets: versioned fonts are immutable, app.css is short-lived, /_headers is not served", async () => {
    const font = await new Client().req("/fonts/fraunces-roman-5.3.0.woff2");
    assert.equal(font.status, 200);
    assert.equal(font.headers.get("content-type"), "font/woff2");
    assert.equal(font.headers.get("cache-control"), "public, max-age=31536000, immutable");

    const css = await new Client().req("/assets/app.css");
    assert.equal(css.status, 200);
    assert.equal(css.headers.get("cache-control"), "public, max-age=300");

    const hdrs = await new Client().req("/_headers");
    assert.notEqual(hdrs.status, 200);
    assert.ok(hdrs.status === 404 || hdrs.status === 302, `expected 404 or 302 for /_headers, got ${hdrs.status}`);
    assert.doesNotMatch(hdrs.text, /Cache-Control:/);
  });

  it("(9) Settings -> Categories: CRUD, reorder, auth, CSRF, and built-in protection", async () => {
    // Unauthenticated POST -> 401 and cross-origin POST -> 403 on all category endpoints
    const authChecks: Array<[string, unknown]> = [
      ["/actions/categories", { label: "Coffee", kind: "spend", slot: 2 }],
      ["/actions/categories/reorder", { keys: ["FOOD_AND_DRINK"] }],
      ["/actions/categories/FOOD_AND_DRINK/update", { label: "Food" }],
      ["/actions/categories/FOOD_AND_DRINK/delete", {}],
    ];
    for (const [path, payload] of authChecks) {
      const unauth = await new Client().req(path, { json: payload });
      assert.equal(unauth.status, 401, `expected 401 for unauth ${path}`);

      const badOrigin = await state.owner!.req(path, {
        json: payload,
        origin: "https://evil.example",
      });
      assert.equal(badOrigin.status, 403, `expected 403 for bad origin ${path}`);
    }

    // Invalid slot types must be rejected with 400
    for (const badSlot of [[], true]) {
      const res = await state.owner!.req("/actions/categories", {
        json: { label: "Coffee", kind: "spend", slot: badSlot },
      });
      assert.equal(res.status, 400, `expected 400 for slot=${JSON.stringify(badSlot)}`);
    }

    // Invalid :key and non-string reassignTo must be rejected with 400
    const badKeyUpdate = await state.owner!.req("/actions/categories/bad-key/update", {
      json: { label: "Bad" },
    });
    assert.equal(badKeyUpdate.status, 400);

    const badKeyDelete = await state.owner!.req("/actions/categories/bad-key/delete", {
      json: {},
    });
    assert.equal(badKeyDelete.status, 400);

    const badReassign = await state.owner!.req("/actions/categories/FOOD_AND_DRINK/delete", {
      json: { reassignTo: 123 },
    });
    assert.equal(badReassign.status, 400);

    // Create custom spend category
    const created = await state.owner!.req("/actions/categories", {
      json: { label: "Coffee shops", kind: "spend", slot: 2 },
    });
    assert.equal(created.status, 200);
    assert.equal(created.json?.ok, true);
    assert.equal(created.json?.category?.key, "COFFEE_SHOPS");
    assert.equal(created.json?.category?.label, "Coffee shops");
    assert.equal(created.json?.category?.kind, "spend");
    assert.equal(created.json?.category?.slot, 2);
    assert.equal(created.json?.category?.builtin, false);
    const spendKeys = (created.json?.categories as Array<{ key: string; kind: string }>)
      .filter((c) => c.kind === "spend")
      .map((c) => c.key);
    assert.equal(spendKeys[spendKeys.length - 1], "UNCATEGORIZED");
    assert.equal(spendKeys[spendKeys.length - 2], "COFFEE_SHOPS");

    // Visible on GET /settings in both Categories and Rules select
    const s1 = await state.owner!.req("/settings");
    assert.equal(s1.status, 200);
    assert.match(s1.text, /Coffee shops/);
    assert.match(s1.text, /value="COFFEE_SHOPS"/);

    // Update custom category
    const updated = await state.owner!.req("/actions/categories/COFFEE_SHOPS/update", {
      json: { label: "Specialty coffee", kind: "spend", slot: 5 },
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.json?.ok, true);
    assert.equal(updated.json?.category?.label, "Specialty coffee");
    assert.equal(updated.json?.category?.slot, 5);

    // Reorder within spend: move COFFEE_SHOPS up one slot
    const db = new DatabaseSync(dbFile, { readOnly: true });
    let rows: { key: string; kind: string }[];
    try {
      rows = db.prepare("select key, kind from fin_categories order by position, key").all() as { key: string; kind: string }[];
    } finally { db.close(); }
    const keys = rows.map((r) => r.key);
    const idx = keys.indexOf("COFFEE_SHOPS");
    assert.ok(idx > 0);
    const reorderedKeys = [...keys];
    [reorderedKeys[idx - 1], reorderedKeys[idx]] = [reorderedKeys[idx], reorderedKeys[idx - 1]];
    const reorder = await state.owner!.req("/actions/categories/reorder", { json: { keys: reorderedKeys } });
    assert.equal(reorder.status, 200);
    assert.deepEqual(reorder.json, { ok: true });

    // Cross-kind reorder -> 400
    const spendIdx = rows.findIndex((r) => r.kind === "spend");
    const nonSpendIdx = rows.findIndex((r) => r.kind !== "spend");
    assert.ok(spendIdx >= 0 && nonSpendIdx >= 0);
    const crossKindKeys = [...keys];
    [crossKindKeys[spendIdx], crossKindKeys[nonSpendIdx]] = [crossKindKeys[nonSpendIdx], crossKindKeys[spendIdx]];
    const crossKindReorder = await state.owner!.req("/actions/categories/reorder", { json: { keys: crossKindKeys } });
    assert.equal(crossKindReorder.status, 400);

    // Built-in category cannot be updated or deleted -> 400 { error }
    const updBuiltin = await state.owner!.req("/actions/categories/FOOD_AND_DRINK/update", {
      json: { label: "Food" },
    });
    assert.equal(updBuiltin.status, 400);
    assert.ok(typeof updBuiltin.json?.error === "string" && updBuiltin.json.error.length > 0);

    const delBuiltin = await state.owner!.req("/actions/categories/FOOD_AND_DRINK/delete", { json: {} });
    assert.equal(delBuiltin.status, 400);
    assert.ok(typeof delBuiltin.json?.error === "string" && delBuiltin.json.error.length > 0);

    // Delete custom category with valid reassignTo target -> 200 { ok: true } and removed from GET /settings
    const deleted = await state.owner!.req("/actions/categories/COFFEE_SHOPS/delete", {
      json: { reassignTo: "FOOD_AND_DRINK" },
    });
    assert.equal(deleted.status, 200);
    assert.equal(deleted.json?.ok, true);

    const s2 = await state.owner!.req("/settings");
    assert.equal(s2.status, 200);
    assert.doesNotMatch(s2.text, /Specialty coffee/);
    assert.doesNotMatch(s2.text, /COFFEE_SHOPS/);
  });

  it("(10) baseline security headers across routes, redirects, API, static assets, and /authorize CSP", async () => {
    const assertBaselineHeaders = (r: Res, expectedCsp = "frame-ancestors 'none'") => {
      assert.equal(r.headers.get("x-content-type-options"), "nosniff");
      assert.equal(r.headers.get("referrer-policy"), "strict-origin-when-cross-origin");
      assert.equal(r.headers.get("x-frame-options"), "DENY");
      assert.equal(r.headers.get("content-security-policy"), expectedCsp);
    };

    const health = await new Client().req("/healthz");
    assert.equal(health.status, 200);
    assertBaselineHeaders(health);

    const login = await new Client().req("/login?next=%2F");
    assert.equal(login.status, 200);
    assertBaselineHeaders(login);

    const anonRoot = await new Client().req("/");
    assert.equal(anonRoot.status, 302);
    assertBaselineHeaders(anonRoot);

    const authRoot = await state.owner!.req("/");
    assert.equal(authRoot.status, 200);
    assertBaselineHeaders(authRoot);

    const notFound = await state.owner!.req("/no-such-page-xyz");
    assert.equal(notFound.status, 404);
    assertBaselineHeaders(notFound);

    const mcpUnauth = await rpc(undefined, "tools/list");
    assert.equal(mcpUnauth.status, 401);
    assertBaselineHeaders(mcpUnauth);

    const asset = await new Client().req("/assets/app.js");
    assert.equal(asset.status, 200);
    assertBaselineHeaders(asset);

    // /authorize error/expired page sets a stricter CSP that must be preserved untouched
    const authErr = await state.owner!.req("/authorize", { form: { handle: "expired-handle", decision: "allow" } });
    assert.equal(authErr.status, 400);
    assertBaselineHeaders(authErr, "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'");
  });

  it("(11) Node server startup and backup command emit no CIMD / wrangler.jsonc warning", () => {
    assert.doesNotMatch(log, /CIMD/);
    assert.doesNotMatch(log, /wrangler\.jsonc/);
    const backupDest = path.join(dir, "backup-check.db");
    const res = spawnSync(process.execPath, [path.join(root, "dist/server.mjs"), "backup", backupDest], {
      cwd: dir,
      encoding: "utf8",
      env: { PATH: process.env.PATH, OWNER_PASSPHRASE: PASSPHRASE, BASE_URL: origin, OB_DB_PATH: dbFile },
    });
    assert.equal(res.status, 0, res.stderr + res.stdout);
    assert.doesNotMatch(res.stderr, /CIMD/);
    assert.doesNotMatch(res.stderr, /wrangler\.jsonc/);
  });

  it("(12) /actions/transactions/{category,reviewed}: auth, validation, undo, review tab & Overview Attention", async () => {
    // Unauthenticated & bad-origin rejected
    assert.equal((await new Client().req("/actions/transactions/category", { json: { items: [{ id: "tx1", key: "FOOD_AND_DRINK" }] } })).status, 401);
    assert.equal((await new Client().req("/actions/transactions/reviewed", { json: { ids: ["tx1"], reviewed: true } })).status, 401);
    assert.equal((await state.owner!.req("/actions/transactions/category", { json: { items: [{ id: "tx1", key: "FOOD_AND_DRINK" }] }, origin: "https://evil.example" })).status, 403);
    assert.equal((await state.owner!.req("/actions/transactions/reviewed", { json: { ids: ["tx1"], reviewed: true }, origin: "https://evil.example" })).status, 403);

    // Invalid payloads return 400
    assert.equal((await state.owner!.req("/actions/transactions/category", { json: { items: [] } })).status, 400);
    assert.equal((await state.owner!.req("/actions/transactions/category", { json: { items: Array.from({ length: 101 }, (_, i) => ({ id: `t${i}`, key: null })) } })).status, 400);
    assert.equal((await state.owner!.req("/actions/transactions/category", { json: { items: [{ id: 123, key: null }] } })).status, 400);
    assert.equal((await state.owner!.req("/actions/transactions/category", { json: { items: [{ id: "tx1", key: "NO_SUCH_CATEGORY" }] } })).status, 400);
    assert.equal((await state.owner!.req("/actions/transactions/reviewed", { json: { ids: [], reviewed: true } })).status, 400);
    assert.equal((await state.owner!.req("/actions/transactions/reviewed", { json: { ids: Array.from({ length: 101 }, (_, i) => `t${i}`), reviewed: true } })).status, 400);
    assert.equal((await state.owner!.req("/actions/transactions/reviewed", { json: { ids: ["tx1"], reviewed: "yes" } })).status, 400);
    assert.equal((await state.owner!.req("/actions/transactions/reviewed", { json: { ids: [123], reviewed: true } })).status, 400);

    // Connect demo data to get real transactions
    const demoRes = await state.owner!.req("/actions/demo", { json: {} });
    assert.equal(demoRes.status, 200, demoRes.text);

    const db = new DatabaseSync(dbFile, { readOnly: true });
    let tx: { id: string; merchant: string; category_user: string | null; reviewed_at: string | null } | undefined;
    try {
      tx = db.prepare("select id, merchant, category_user, reviewed_at from fin_transactions where pending = 0 and is_transfer = 0 limit 1").get() as typeof tx;
    } finally { db.close(); }
    assert.ok(tx, "expected at least one non-pending non-transfer demo transaction");

    // Set category and undo using previous
    const catSet = await state.owner!.req("/actions/transactions/category", { json: { items: [{ id: tx.id, key: "PERSONAL_CARE" }] } });
    assert.equal(catSet.status, 200, catSet.text);
    assert.equal(catSet.json.ok, true);
    assert.equal(catSet.json.updated, 1);
    assert.deepEqual(catSet.json.previous, [{ id: tx.id, key: tx.category_user }]);

    const catUndo = await state.owner!.req("/actions/transactions/category", { json: { items: catSet.json.previous } });
    assert.equal(catUndo.status, 200, catUndo.text);
    assert.equal(catUndo.json.updated, 1);

    // Mark unreviewed -> verify /transactions?tab=review, nav badge <sup>, and Overview Attention section
    const markUn = await state.owner!.req("/actions/transactions/reviewed", { json: { ids: [tx.id], reviewed: false } });
    assert.equal(markUn.status, 200, markUn.text);
    assert.equal(markUn.json.ok, true);
    assert.equal(markUn.json.updated, 1);
    assert.equal(markUn.json.previous.length, 1);

    const reviewPage = await state.owner!.req("/transactions?tab=review");
    assert.equal(reviewPage.status, 200);
    assert.ok(reviewPage.text.includes(tx.id), "review tab should include unreviewed transaction id");
    assert.ok(reviewPage.text.includes(escHtml(tx.merchant)), "review tab should list unreviewed transaction");
    assert.match(reviewPage.text, /<sup>\d+<span class="sr-only"> to review<\/span><\/sup>/);

    const overviewPage = await state.owner!.req("/");
    assert.equal(overviewPage.status, 200);
    assert.match(overviewPage.text, /id="attention"/);
    assert.match(overviewPage.text, /\d+ to review/);

    // Mark reviewed / restore previous
    const restoreReviewed = markUn.json.previous[0].reviewed_at !== null;
    const markRev = await state.owner!.req("/actions/transactions/reviewed", { json: { ids: [tx.id], reviewed: restoreReviewed } });
    assert.equal(markRev.status, 200, markRev.text);
    assert.equal(markRev.json.updated, 1);
    assert.equal(markRev.json.previous[0].reviewed_at, null);
  });
});
