// The Desk frame over real HTTP on the built Node server: the accounts rail is on signed-in pages and absent on
// sign-in pages, its net worth is Overview's, account rows link to a filtered Transactions list, hidden accounts are left out.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { VirtualAuthenticator } from "../helpers/virtual-authenticator";

const root = path.resolve(import.meta.dirname, "../..");
const PASSPHRASE = "desk-frame-passphrase-0123456789";
let dir: string, dbFile: string, port: number, origin: string, child: ChildProcess, log = "";

const freePort = () => new Promise<number>((res, rej) => {
  const s = createServer();
  s.once("error", rej);
  s.listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => res(p)); });
});

class Client {
  jar = new Map<string, string>();
  async req(p: string, init: { json?: unknown } = {}) {
    const headers: Record<string, string> = {};
    if (this.jar.size) headers.cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join("; ");
    let body: string | undefined;
    const method = init.json !== undefined ? "POST" : "GET";
    if (init.json !== undefined) { body = JSON.stringify(init.json); headers["content-type"] = "application/json"; headers.origin = origin; }
    const r = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers, body, redirect: "manual" });
    for (const c of r.headers.getSetCookie()) {
      const [kv, ...attrs] = c.split(";");
      const i = kv.indexOf("=");
      const k = kv.slice(0, i), v = kv.slice(i + 1);
      if (v === "" || /max-age=0/i.test(attrs.join(";"))) this.jar.delete(k); else this.jar.set(k, v);
    }
    const text = await r.text();
    let json: any; try { json = JSON.parse(text); } catch { /* html */ }
    return { status: r.status, text, json };
  }
}

/** The rail's markup, or "" when the page has none. */
const railOf = (html: string) => /<aside class="rail"[\s\S]*?<\/aside>/.exec(html)?.[0] ?? "";
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#39;/g, "'").replace(/\s+/g, " ");
const money = (html: string) => /class="rail-fig"[^>]*>([\s\S]*?)<\/span><\/div>/.exec(html)?.[1].replace(/<[^>]+>/g, "").trim();

let owner: Client;

before(async () => {
  const b = spawnSync(process.execPath, ["scripts/build-server.mjs"], { cwd: root, encoding: "utf8" });
  assert.equal(b.status, 0, b.stderr + b.stdout);
  dir = mkdtempSync(path.join(tmpdir(), "ob-desk-"));
  dbFile = path.join(dir, "data", "openbursar.db");
  port = await freePort();
  origin = `http://localhost:${port}`;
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
  // claim + sign in
  const auth = new VirtualAuthenticator(origin, "localhost");
  const c = new Client();
  const o = await c.req("/auth/register/options", { json: { setupCode: PASSPHRASE } });
  assert.equal(o.status, 200, o.text);
  assert.equal((await c.req("/auth/register/verify", { json: { label: "Laptop", response: auth.create(o.json) } })).status, 200);
  owner = new Client();
  const lo = await owner.req("/auth/login/options", { json: {} });
  assert.equal((await owner.req("/auth/login/verify", { json: { response: auth.get(lo.json) } })).status, 200);
});
after(async () => {
  if (child && child.exitCode === null) { child.kill("SIGTERM"); await new Promise((r) => child.once("exit", r)); }
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe("Desk frame: the accounts rail", () => {
  it("is absent on the sign-in page, and on setup before any data (no accounts to list)", async () => {
    const login = await new Client().req("/login");
    assert.equal(login.status, 200);
    assert.equal(railOf(login.text), "");
    assert.doesNotMatch(login.text, /class="desk"/);
    // signed in with nothing connected: the rail has navigation but no accounts ledger or net worth
    const first = await owner.req("/");
    assert.equal(first.status, 200);
    assert.match(railOf(first.text), /aria-label="Primary"/);
    assert.doesNotMatch(railOf(first.text), /rail-accts|rail-nw/);
  });

  it("is on every signed-in page, with the current page marked", async () => {
    assert.equal((await owner.req("/actions/demo", { json: {} })).status, 200);
    for (const [p, label] of [["/", "Overview"], ["/transactions", "Transactions"], ["/spending", "Spending"], ["/investments", "Investments"], ["/settings", "Settings"], ["/settings/import", "Import"], ["/settings/connect", "Settings"]] as const) {
      const r = await owner.req(p);
      assert.equal(r.status, 200, p);
      const rail = railOf(r.text);
      assert.ok(rail, `${p}: rail present`);
      assert.match(rail, new RegExp(`class="is-on" aria-current="page"[^>]*><span>${label}</span>`), `${p}: ${label} is current`);
      assert.match(rail, /rail-accts/);
    }
  });

  it("shows the same net worth as Overview", async () => {
    const ov = await owner.req("/");
    const hero = /Net worth[\s\S]*?<\/section>/.exec(ov.text)?.[0] ?? "";
    assert.ok(hero);
    const railNw = money(railOf(ov.text));
    assert.ok(railNw && /\d/.test(railNw), "rail net worth: " + railNw);
    // Overview's own Accounts section (hidden from 1100px up) ends with the same grand total
    const grand = /class="grand"[\s\S]*?<span class="figure">([\s\S]*?)<\/span><\/div>/.exec(ov.text)?.[1].replace(/<[^>]+>/g, "").trim();
    assert.equal(railNw, grand);
    // and the MCP/overview helper
    const data = new DatabaseSync(dbFile, { readOnly: true });
    try {
      const rows = data.prepare("select net_worth_contribution as v from agent_accounts where not hidden and in_base_currency").all() as { v: number }[];
      const total = rows.reduce((t, r) => t + r.v, 0);
      assert.equal(railNw!.replace(/[^\d]/g, "").replace(/^0+/, "").slice(0, String(Math.round(Math.abs(total))).length), String(Math.round(Math.abs(total))));
    } finally { data.close(); }
    // and the same on another page
    assert.equal(money(railOf((await owner.req("/spending")).text)), railNw);
  });

  it("links each account to Transactions filtered to it, marks it current there, and the filter works", async () => {
    const data = new DatabaseSync(dbFile, { readOnly: true });
    let acct: { id: string; name: string };
    try {
      acct = data.prepare("select a.id as id, a.name as name from fin_accounts a where exists (select 1 from fin_transactions t where t.account_id = a.id) limit 1").get() as typeof acct;
    } finally { data.close(); }
    assert.ok(acct);
    const ov = await owner.req("/");
    assert.ok(railOf(ov.text).includes(`href="/transactions?account=${acct.id}"`), "rail row links to the filter");
    assert.doesNotMatch(railOf(ov.text), /aria-current="true"/, "no account is current off Transactions");

    const tx = await owner.req(`/transactions?account=${acct.id}`);
    assert.equal(tx.status, 200);
    const rail = railOf(tx.text);
    assert.match(rail, new RegExp(`class="is-on" aria-current="true"[^>]*>|href="/transactions\\?account=${acct.id}" class="is-on" aria-current="true"`));
    assert.equal((rail.match(/aria-current="true"/g) ?? []).length, 1, "exactly one current account");
    assert.match(rail, /class="is-on" aria-current="page"[^>]*><span>Transactions<\/span>/, "Transactions stays current");
    // the list is filtered: the head's transaction count is smaller than the unfiltered one
    const count = (html: string) => Number(/([\d,]+) transactions?\b/.exec(text(html.slice(html.indexOf('id="main"'))))?.[1].replace(/,/g, ""));
    const filtered = count(tx.text), unfiltered = count((await owner.req("/transactions")).text);
    assert.ok(filtered > 0 && filtered < unfiltered, `filtered ${filtered} < all ${unfiltered}`);
  });

  it("leaves hidden accounts out of the ledger and the figures", async () => {
    const before = await owner.req("/");
    const data = new DatabaseSync(dbFile, { readOnly: true });
    let acct: { id: string; name: string };
    try { acct = data.prepare("select id, name from fin_accounts where type = 'depository' limit 1").get() as typeof acct; } finally { data.close(); }
    assert.ok(railOf(before.text).includes(`account=${acct.id}"`));
    const res = await owner.req(`/actions/accounts/${acct.id}/hidden`, { json: { hidden: true } });
    assert.equal(res.status, 200, res.text);
    const after = await owner.req("/");
    assert.ok(!railOf(after.text).includes(`account=${acct.id}"`), "hidden account has no rail row");
    assert.notEqual(money(railOf(after.text)), money(railOf(before.text)), "net worth drops the hidden account");
    const grand = /class="grand"[\s\S]*?<span class="figure">([\s\S]*?)<\/span><\/div>/.exec(after.text)?.[1].replace(/<[^>]+>/g, "").trim();
    assert.equal(money(railOf(after.text)), grand, "and still equals Overview's");
    await owner.req(`/actions/accounts/${acct.id}/hidden`, { json: { hidden: false } });
  });
});
