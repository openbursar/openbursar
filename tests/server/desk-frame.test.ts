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
    return { status: r.status, text, json, headers: r.headers };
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
      const shown = Number(railNw!.replace(/[^\d.]/g, ""));
      assert.ok(Math.abs(shown - Math.abs(total)) <= 1, `rail ${railNw} vs agent_accounts total ${total}`);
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

  it("has no rail on a signed-out request or a signed-in 404, and the page is never cached", async () => {
    const out = await new Client().req("/");
    assert.notEqual(out.status, 500);
    assert.equal(railOf(out.text), "");
    const missing = await owner.req("/no-such-page-here");
    assert.equal(missing.status, 404);
    assert.equal(railOf(missing.text), "");
    const home = await owner.req("/");
    assert.equal(home.headers.get("cache-control"), "private, no-store");
  });

  it("marks a stale account in words, shows negatives with a real minus, and keeps other-currency accounts out of the totals", async () => {
    const before = money(railOf((await owner.req("/")).text));
    const data = new DatabaseSync(dbFile);
    try {
      data.prepare("insert into fin_connections (provider, external_id, institution_name, status, last_synced_at) values ('manual','rail-stale','Old Bank','needs_reauth', null)").run();
      const conn = (data.prepare("select id from fin_connections where external_id = 'rail-stale'").get() as { id: string }).id;
      const ins = data.prepare("insert into fin_accounts (connection_id, external_id, name, mask, type, currency, current_balance_cents, balance_updated_at) values (?,?,?,?,?,?,?,?)");
      ins.run(conn, "stale-1", "Stale Card", "4242", "credit", "USD", 123456, new Date().toISOString());
      ins.run(conn, "eur-1", "Euro Savings", "9999", "depository", "EUR", 500000, new Date().toISOString());
    } finally { data.close(); }
    const ov = await owner.req("/");
    const rail = railOf(ov.text);
    const row = (name: string) => new RegExp(`<a href="/transactions\\?account=[^"]+"[^>]*>(?:(?!</a>)[\\s\\S])*${name}(?:(?!</a>)[\\s\\S])*</a>`).exec(rail)?.[0] ?? "";
    const stale = text(row("Stale Card"));
    assert.match(stale, /Reconnect needed/, "a stale account with no sync time says so in words");
    assert.match(stale.replace(/\s/g, ""), /−\$1,234(\.56)?/, "a credit balance owed shows a real minus: " + stale);
    const eur = text(row("Euro Savings"));
    assert.match(eur, /EUR/, "a foreign-currency account shows its code");
    // the EUR account is left out of net worth; the stale USD card is in it
    const grand = /class="grand"[\s\S]*?<span class="figure">([\s\S]*?)<\/span><\/div>/.exec(ov.text)?.[1].replace(/<[^>]+>/g, "").trim();
    assert.equal(money(rail), grand);
    assert.notEqual(money(rail), before);
    const num = (x: string | undefined) => Number((x ?? "").replace(/[^\d.−-]/g, "").replace("−", "-"));
    assert.ok(Math.abs(num(before) - num(money(rail)) - 1234.56) <= 1, `net worth moves by the card only: ${before} -> ${money(rail)}`);
  });
});

describe("Desk Overview grid", () => {
  const strip = (s: string | undefined) => (s ?? "").replace(/<[^>]+>/g, "").replace(/\s+/g, "").trim();
  const heroOf = (html: string) => strip(/class="figure hero-fig[^"]*"[^>]*>([\s\S]*?)<\/div>/.exec(html)?.[1]);
  const directOf = (html: string) => strip(/<span class="direct"[^>]*>([\s\S]*?)<\/span>/.exec(html)?.[1]);

  it("renders the shared page head: small-caps label, title, actions", async () => {
    const html = (await owner.req("/")).text;
    const head = /<header class="page-head"[\s\S]*?<\/header>/.exec(html)?.[0] ?? /class="page-head"[\s\S]*?<h1[\s\S]*?<\/h1>/.exec(html)?.[0] ?? "";
    assert.ok(head, "page head present");
    assert.match(head, /page-eyebrow/);
    assert.match(head, /<h1[^>]*>Overview<\/h1>/);
    const tx = (await owner.req("/transactions")).text;
    assert.match(tx, /class="page-head"/, "the same head serves the other pages");
  });

  it("chart's last point is today's live net worth: the end label equals the headline", async () => {
    const html = (await owner.req("/")).text;
    const hero = heroOf(html);
    assert.match(hero, /^−?\$[\d,]+$/);
    assert.equal(directOf(html), hero, "chart end label equals the headline net worth");
  });

  it("lays Upcoming bills and Recent transactions in the grid, with the review column only when there is something to review", async () => {
    const html = (await owner.req("/")).text;
    assert.match(html, /class="ov-grid cols-\d/);
    assert.match(html, /b-bills/);
    assert.match(html, /b-recent/);
    // demo data has nothing to review: no To review column, the other two share the row
    assert.doesNotMatch(html, /b-rev/);
    assert.match(html, /class="ov-grid cols-2/);
    const data = new DatabaseSync(dbFile);
    try { data.prepare("update fin_transactions set reviewed_at = null where id in (select id from fin_transactions where is_transfer = 0 limit 3)").run(); }
    finally { data.close(); }
    const three = (await owner.req("/")).text;
    assert.match(three, /class="ov-grid cols-3/);
    assert.match(three, /b-rev/);
    assert.match(three, /b-col-first/);
    assert.equal(directOf(three), heroOf(three));
  });
  it("appends today's live total when today's snapshot is missing (pushes, does not replace)", async () => {
    const today = new Date().toISOString().slice(0, 10);
    const points = (html: string) => JSON.parse(/data-chart="([^"]*)"/.exec(html)?.[1].replace(/&quot;/g, '"').replace(/&amp;/g, "&") ?? "[]") as [number, number | null, string, string][];
    const before = points((await owner.req("/")).text);
    const data = new DatabaseSync(dbFile);
    let removed = 0;
    try { removed = Number(data.prepare("delete from fin_balance_snapshots where date >= ?").run(today).changes); }
    finally { data.close(); }
    assert.ok(removed > 0, "demo data has a snapshot for today");
    const html = (await owner.req("/")).text;
    const after = points(html);
    assert.equal(after.length, before.length, "one live point stands in for the removed snapshot");
    assert.equal(after[after.length - 1][3].replace(/\s/g, ""), heroOf(html), "last point is the live total");
    assert.equal(directOf(html), heroOf(html));
    assert.notEqual(after[after.length - 2][2], after[after.length - 1][2], "the live point is its own day, after the last snapshot");
  });
});

describe("Desk Transactions", () => {
  const strip = (s: string | undefined) => (s ?? "").replace(/<[^>]+>/g, "").replace(/\s+/g, "").trim();
  const num = (x: string) => Number(x.replace(/[^\d.−-]/g, "").replace("−", "-"));
  /** The three head figures by label. */
  const totalsOf = (html: string) => {
    const g = /class="tx-tot" role="group"[\s\S]*?<\/div><\/div>/.exec(html)?.[0] ?? "";
    const f = (label: string) => new RegExp(`<span class="lab">${label}</span><span class="figure">([\\s\\S]*?)</span></div>`).exec(g)?.[1];
    return g ? { spent: num(strip(f("Money out"))), income: num(strip(f("Money in"))), net: num(strip(f("Net"))) } : null;
  };
  /** Same sums straight from the table, for the filter a test passes as SQL. */
  const sums = (where = "1=1", ...args: (string | number)[]) => {
    const data = new DatabaseSync(dbFile, { readOnly: true });
    try {
      return data.prepare(`select coalesce(sum(case when amount_cents < 0 then -amount_cents end), 0) / 100.0 as spent, coalesce(sum(case when amount_cents > 0 then amount_cents end), 0) / 100.0 as income, coalesce(sum(amount_cents), 0) / 100.0 as net, count(*) as n from fin_transactions where ${where}`).get(...args) as { spent: number; income: number; net: number; n: number };
    } finally { data.close(); }
  };
  const close = (a: number, b: number, msg: string) => assert.ok(Math.abs(a - b) <= 1, `${msg}: ${a} vs ${b}`);

  it("puts Money out, Money in and Net in the page head, equal to the sums of the filtered list (transfers included, as the list shows them)", async () => {
    const all = totalsOf((await owner.req("/transactions")).text);
    assert.ok(all, "totals in the head");
    const s = sums();
    close(all.spent, s.spent, "spent");
    close(all.income, s.income, "income");
    close(all.net, s.net, "net");
    close(all.spent - all.income + all.net, 0, "spent + income add up to net");
    // a filter changes them with the list: money out only has no income, and its spent is the out-flow
    const out = totalsOf((await owner.req("/transactions?dir=out")).text)!;
    const so = sums("amount_cents < 0");
    assert.equal(out.income, 0);
    close(out.spent, so.spent, "spent, money out");
    close(out.net, -so.spent, "net, money out");
    // the footer net below 1100px is the same figure
    const footer = strip(/class="totals-net"[\s\S]*?class="figure">([\s\S]*?)<\/div>/.exec((await owner.req("/transactions?dir=out")).text)?.[1]);
    close(num(footer), out.net, "footer net");
  });

  it("has one filter row with the tabs inside it, and an Account column", async () => {
    const html = (await owner.req("/transactions")).text;
    const form = /<form method="get" class="filterbar filt[\s\S]*?<\/form>/.exec(html)?.[0] ?? "";
    assert.ok(form);
    assert.match(form, /class="tx-tabs"/, "tabs inside the filter row");
    assert.match(form, /name="account"/);
    assert.match(html, /<th scope="col" class="c-acct dk-w">Account<\/th>/);
    assert.match(html, /<td class="an dk-w"[^>]*>[^<]+<\/td>/, "rows carry the account name");
    assert.doesNotMatch(html, /class="f-tok"/, "no account token when not filtered");
  });

  it("filtered to an account: its name is the title, the balance replaces the totals, a token and an All transactions link clear it", async () => {
    const data = new DatabaseSync(dbFile, { readOnly: true });
    let acct: { id: string; name: string; type: string; cents: number };
    try {
      acct = data.prepare("select a.id as id, a.name as name, a.type as type, a.current_balance_cents as cents from fin_accounts a where a.type = 'credit' and exists (select 1 from fin_transactions t where t.account_id = a.id) limit 1").get() as typeof acct;
    } finally { data.close(); }
    assert.ok(acct, "demo data has a credit card with transactions");
    const html = (await owner.req(`/transactions?account=${acct.id}`)).text;
    const main = html.slice(html.indexOf('id="main"'));
    assert.match(main, new RegExp(`<h1[^>]*>${acct.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}</h1>`));
    assert.match(strip(/class="lab page-eyebrow"[^>]*>([\s\S]*?)<\/span>/.exec(main)?.[1]), /creditcard$/);
    assert.match(main, /class="tx-tot tx-bal"/);
    assert.match(main, /Balance owed/);
    assert.equal(totalsOf(main), null, "no Money out / Money in / Net for one account");
    const shown = num(strip(/class="tx-tot tx-bal"[\s\S]*?class="figure">([\s\S]*?)<\/span><\/div>/.exec(main)?.[1]));
    close(Math.abs(shown), Math.abs(acct.cents) / 100, "balance");
    assert.match(main, /class="f-tok" href="\/transactions"[^>]*>\s*<span>Account: /, "token clears the filter");
    assert.match(main, /<a class="btn btn-quiet" href="\/transactions">All transactions<\/a>/);
    // the list is that account's: its count matches the table
    const s = sums("account_id = ?", acct.id);
    assert.match(text(main), new RegExp(`of ${s.n.toLocaleString("en-US")}\\b`));
    // an unknown account id falls back to the plain page
    const bogus = (await owner.req("/transactions?account=nope")).text;
    assert.match(bogus, /<h1[^>]*>Transactions<\/h1>/);
    assert.match(bogus, /class="f-tok" href="\/transactions"[^>]*>\s*<span>Unknown account<\/span>/, "not a silent empty list");
    // owed balances show the magnitude: no minus sign next to "Balance owed"
    assert.doesNotMatch(strip(/class="tx-tot tx-bal"[\s\S]*?<\/div><\/div>/.exec(main)?.[0]), /[−-]\$/);
    // the tab menu items mark the current view
    assert.match(main, /class="tx-menu-l"[\s\S]*?aria-current="page"/);
  });

  it("escapes the account name and has no rail or data for a signed-out request", async () => {
    const out = await new Client().req("/transactions?account=anything");
    assert.notEqual(out.status, 500);
    assert.equal(railOf(out.text), "");
    assert.doesNotMatch(out.text, /tx-tot|c-acct|Money out/);
    const data = new DatabaseSync(dbFile);
    let id: string;
    try {
      data.prepare("update fin_accounts set name = ? where id = (select id from fin_accounts where type = 'credit' limit 1)").run('<img src=x onerror=alert(1)>');
      id = (data.prepare("select id from fin_accounts where name like '<img%'").get() as { id: string }).id;
    } finally { data.close(); }
    const html = (await owner.req(`/transactions?account=${id}`)).text;
    assert.doesNotMatch(html, /<img src=x/);
    assert.match(html, /&lt;img src=x/);
  });
});

describe("Desk Investments", () => {
  const strip = (s: string | undefined) => (s ?? "").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
  const main = async (p = "/investments") => { const h = (await owner.req(p)).text; return h.slice(h.indexOf('id="main"')); };

  it("lays out the hero row, then Holdings before Allocation and Activity", async () => {
    const m = await main();
    for (const c of ["sec is-strong iv-top", "iv-figs", "iv-grid", "iv-holdings", "iv-mix", "iv-act"]) assert.ok(m.includes(c), c);
    assert.ok(m.indexOf("iv-holdings") < m.indexOf("iv-mix") && m.indexOf("iv-mix") < m.indexOf("iv-act"));
    assert.match(m, /class="lab page-eyebrow"[^>]*>Holdings as of /);
    assert.match(m, /<h1[^>]*>Investments<\/h1>/);
  });

  it("dividends this year is the sum of this year's dividend rows", async () => {
    const data = new DatabaseSync(dbFile, { readOnly: true });
    let want: number;
    try {
      const year = `${new Date().getUTCFullYear()}-01-01`;
      want = (data.prepare("select coalesce(sum(amount_cents),0) as t from fin_investment_transactions where date >= ? and lower(coalesce(subtype,'')) like '%dividend%' and lower(coalesce(subtype,'')) not like '%reinvest%'").get(year) as { t: number }).t / 100;
    } finally { data.close(); }
    const m = await main();
    const got = strip(new RegExp('Dividends this year</dt><dd>([\\s\\S]*?)</dd>').exec(m)?.[1]);
    assert.equal(Number(got.replace(/[^\d.]/g, "")), Math.round(want));
  });

  it("labels the snapshot change honestly", async () => {
    const m = await main();
    assert.match(strip(/Change since [A-Z][a-z]{2} \d+/.exec(m)?.[0]), /^Change since /);
    assert.match(m, /includes deposits/);
    assert.doesNotMatch(m, />Today</);
  });

  it("range links narrow the chart window and an unknown range falls back to 1y", async () => {
    const m = await main();
    assert.match(m, /class="ranges iv-rng"/);
    for (const r of ["1m", "3m", "6m", "1y", "all"]) assert.match(m, new RegExp(`href="/investments\\?range=${r}"`));
    assert.match(m, /aria-current="true"[^>]*>1Y|href="\/investments\?range=1y"[^>]*aria-current|aria-current[^>]*href="\/investments\?range=1y"/);
    const w = await main("/investments?range=3m");
    assert.match(w, /range=3m"[^>]*aria-current|aria-current[^>]*range=3m"/);
    const bad = await main("/investments?range=bogus");
    assert.match(bad, /range=1y"[^>]*aria-current|aria-current[^>]*range=1y"/);
  });
});
