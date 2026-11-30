// L1: `node dist/server.mjs mcp` over stdio, against the built bundle, while an HTTP server holds the same database.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const root = path.resolve(import.meta.dirname, "../..");
const PASS = "stdio-test-passphrase-0123456789";
const freePort = () => new Promise<number>((res, rej) => {
  const s = createServer(); s.once("error", rej);
  s.listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => res(p)); });
});

let dir: string, dbFile: string, http: ChildProcess, httpLog = "";

class Stdio {
  child: ChildProcess; out = ""; err = ""; private id = 0; private waiters = new Map<number, (m: any) => void>(); private buf = "";
  stdoutLines: string[] = [];
  constructor(env: Record<string, string>) {
    this.child = spawn(process.execPath, [path.join(root, "dist/server.mjs"), "mcp"], { cwd: dir, stdio: ["pipe", "pipe", "pipe"], env: { PATH: process.env.PATH!, OB_DB_PATH: dbFile, ...env } });
    this.child.stdout!.on("data", (d) => {
      this.out += d; this.buf += d;
      let i;
      while ((i = this.buf.indexOf("\n")) >= 0) {
        const line = this.buf.slice(0, i); this.buf = this.buf.slice(i + 1);
        if (!line.trim()) continue;
        this.stdoutLines.push(line);
        try { const m = JSON.parse(line); if (m.id !== undefined) this.waiters.get(m.id)?.(m); } catch { /* recorded in stdoutLines; asserted later */ }
      }
    });
    this.child.stderr!.on("data", (d) => { this.err += d; });
  }
  send(method: string, params?: unknown, notify = false): Promise<any> {
    const msg: any = { jsonrpc: "2.0", method, params };
    if (notify) { this.child.stdin!.write(JSON.stringify(msg) + "\n"); return Promise.resolve(); }
    msg.id = ++this.id;
    return new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error(`timeout on ${method}\nstderr: ${this.err}`)), 15_000);
      this.waiters.set(msg.id, (m) => { clearTimeout(t); res(m); });
      this.child.stdin!.write(JSON.stringify(msg) + "\n");
    });
  }
  async init() {
    const r = await this.send("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "0" } });
    await this.send("notifications/initialized", undefined, true);
    return r;
  }
  call(name: string, args: unknown = {}) { return this.send("tools/call", { name, arguments: args }); }
  async end() { if (this.child.exitCode === null) { this.child.stdin!.end(); await new Promise((r) => this.child.once("exit", r)); } }
}
const clients: Stdio[] = [];
const open = (env: Record<string, string> = {}) => { const c = new Stdio(env); clients.push(c); return c; };

before(async () => {
  const b = spawnSync(process.execPath, ["scripts/build-server.mjs"], { cwd: root, encoding: "utf8" });
  assert.equal(b.status, 0, b.stderr + b.stdout);
  dir = mkdtempSync(path.join(tmpdir(), "ob-stdio-"));
  dbFile = path.join(dir, "data", "openbursar.db");
  const port = await freePort();
  http = spawn(process.execPath, [path.join(root, "dist/server.mjs")], {
    cwd: dir, stdio: ["ignore", "pipe", "pipe"],
    env: { PATH: process.env.PATH!, OWNER_PASSPHRASE: PASS, BASE_URL: `http://localhost:${port}`, PORT: String(port), OB_DB_PATH: dbFile, HOST: "127.0.0.1", OB_SYNC: "off" },
  });
  http.stdout!.on("data", (d) => { httpLog += d; }); http.stderr!.on("data", (d) => { httpLog += d; });
  const deadline = Date.now() + 20_000;
  while (!/listening on/.test(httpLog)) {
    if (http.exitCode !== null) throw new Error("server exited early:\n" + httpLog);
    if (Date.now() > deadline) throw new Error("server did not start:\n" + httpLog);
    await new Promise((r) => setTimeout(r, 50));
  }
  const db = new DatabaseSync(dbFile);
  db.exec("PRAGMA busy_timeout = 5000");
  db.exec(`insert into fin_connections (id, provider, external_id, institution_name) values ('c1', 'demo', 'x', 'Demo Bank');
    insert into fin_accounts (id, connection_id, external_id, name, type, currency) values ('a1', 'c1', 'x', 'Checking', 'depository', 'USD');
    insert into fin_transactions (id, connection_id, external_id, account_id, date, amount_cents, currency, description) values ('t1', 'c1', 'e1', 'a1', '2026-01-01', -500, 'USD', 'Coffee');`);
  db.close();
});
after(async () => {
  for (const c of clients) { try { await c.end(); } catch { /* ignore */ } }
  if (http && http.exitCode === null) { http.kill("SIGTERM"); await new Promise((r) => http.once("exit", r)); }
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe("stdio MCP (L1)", () => {
  it("completes initialize, tools/list and an overview call while the HTTP server holds the same database", async () => {
    assert.equal(http.exitCode, null, "HTTP server still running");
    const c = open();
    const init = await c.init();
    assert.equal(init.result.serverInfo.name, "openbursar");
    const list = await c.send("tools/list");
    const names = list.result.tools.map((t: any) => t.name);
    for (const n of ["overview", "query_sql", "refresh", "list_accounts"]) assert.ok(names.includes(n), `tool ${n} listed`);
    const ov = await c.call("overview");
    assert.ok(!ov.result.isError, JSON.stringify(ov));
    const data = JSON.parse(ov.result.content[0].text);
    assert.ok(data && typeof data === "object");
    assert.match(JSON.stringify(data), /Checking|Demo Bank/, "overview reflects the seeded demo data");
  });

  it("writes nothing but JSON-RPC to stdout (logs, warnings and migration notices go to stderr)", async () => {
    const c = open();
    await c.init(); await c.send("tools/list"); await c.call("overview");
    assert.ok(c.stdoutLines.length >= 3);
    for (const line of c.stdoutLines) assert.equal(JSON.parse(line).jsonrpc, "2.0", line);
    assert.match(c.err, /openbursar mcp \(stdio\) ready/, "diagnostics are on stderr");
  });

  it("query_sql uses the read-only path: reads work, writes are rejected", async () => {
    const c = open();
    await c.init();
    const ok = await c.call("query_sql", { sql: "select count(*) as n from agent_transactions" });
    assert.ok(!ok.result.isError, JSON.stringify(ok));
    assert.match(ok.result.content[0].text, /"n":\s*1/);
    const bad = await c.call("query_sql", { sql: "insert into fin_kv (key, value) values ('x','y')" });
    assert.ok(bad.result.isError || bad.error, "write rejected");
    const db = new DatabaseSync(dbFile);
    assert.equal((db.prepare("select count(*) as n from fin_kv where key = 'x'").get() as any).n, 0);
    db.close();
  });

  it("needs no BASE_URL or OWNER_PASSPHRASE; refresh is disabled with a clear message without a passphrase", async () => {
    const c = open();
    await c.init();
    const r = await c.call("refresh");
    assert.equal(r.result.isError, true);
    assert.match(r.result.content[0].text, /OWNER_PASSPHRASE/);
    assert.match(r.result.content[0].text, /unavailable/);
  });

  it("with OWNER_PASSPHRASE set, refresh is enabled (does not report unavailable)", async () => {
    const c = open({ OWNER_PASSPHRASE: PASS });
    await c.init();
    const r = await c.call("refresh");
    assert.doesNotMatch(JSON.stringify(r), /unavailable/);
  });

  it("never starts the scheduler or the HTTP server, and exits when stdin closes", async () => {
    const c = open({ OWNER_PASSPHRASE: PASS, PORT: "1" });
    await c.init();
    assert.doesNotMatch(c.err + c.out, /listening on|scheduler|sync schedule/i);
    c.child.stdin!.end();
    const code = await new Promise((r) => c.child.once("exit", r));
    assert.equal(code, 0);
  });

  it("a short passphrase is rejected on stderr with a non-zero exit and empty stdout", async () => {
    const r = spawnSync(process.execPath, [path.join(root, "dist/server.mjs"), "mcp"], { cwd: dir, encoding: "utf8", env: { PATH: process.env.PATH!, OB_DB_PATH: dbFile, OWNER_PASSPHRASE: "short" }, input: "" });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /at least 12/);
    assert.equal(r.stdout, "");
  });
});
