// A1c: agent SQL runs on a killable read-only worker connection. Unit-level (ReadonlyWorker on a temp file) and
// end-to-end against the built dist/server.mjs: a deliberately slow query cancels after the 5 s timeout while /healthz stays fast.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ReadonlyTimeout, ReadonlyWorker } from "../../lib/runtime/readonly-worker";
import { openNodeSqlite } from "../../lib/runtime/node-sqlite";

const root = path.resolve(import.meta.dirname, "../..");
const TOKEN = "readonly-test-token-0123456789abcdef";
const SLOW = "select count(*) as n from agent_transactions a, agent_transactions b, agent_transactions c, agent_transactions d";
const freePort = () => new Promise<number>((res, rej) => {
  const s = createServer();
  s.once("error", rej);
  s.listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => res(p)); });
});

let dir: string, dbFile: string, port: number, child: ChildProcess, log = "";
const workers: ReadonlyWorker[] = [];
const worker = () => { const w = new ReadonlyWorker(dbFile); workers.push(w); return w; };

/** Seed enough rows that a 4-way self-join of agent_transactions cannot finish in minutes. */
function seed(file: string) {
  const db = new DatabaseSync(file);
  db.exec("PRAGMA busy_timeout = 5000");
  db.exec(`insert or ignore into fin_connections (id, provider, external_id, institution_name) values ('c1', 'demo', 'x', 'Bank');
    insert or ignore into fin_accounts (id, connection_id, external_id, name, type, currency) values ('a1', 'c1', 'x', 'Checking', 'depository', 'USD');
    with recursive n(i) as (select 1 union all select i + 1 from n where i < 3000)
    insert into fin_transactions (id, connection_id, external_id, account_id, date, amount_cents, currency, description)
    select 't' || i, 'c1', 'e' || i, 'a1', '2026-01-01', -i, 'USD', 'row ' || i from n;`);
  db.close();
}

before(async () => {
  const b = spawnSync(process.execPath, ["scripts/build-server.mjs"], { cwd: root, encoding: "utf8" });
  assert.equal(b.status, 0, b.stderr + b.stdout);
  dir = mkdtempSync(path.join(tmpdir(), "ob-readonly-"));
  dbFile = path.join(dir, "data", "openbursar.db");
  port = await freePort();
  child = spawn(process.execPath, [path.join(root, "dist/server.mjs")], {
    cwd: dir, stdio: ["ignore", "pipe", "pipe"],
    env: { PATH: process.env.PATH, OWNER_PASSPHRASE: "readonly-test-passphrase-0123456789", BASE_URL: `http://localhost:${port}`, PORT: String(port), OB_DB_PATH: dbFile, HOST: "127.0.0.1", OB_SYNC: "off", MCP_TOKEN: TOKEN },
  });
  child.stdout!.on("data", (d) => { log += d; });
  child.stderr!.on("data", (d) => { log += d; });
  const deadline = Date.now() + 20_000;
  while (!/listening on/.test(log)) {
    if (child.exitCode !== null) throw new Error("server exited early:\n" + log);
    if (Date.now() > deadline) throw new Error("server did not start:\n" + log);
    await new Promise((r) => setTimeout(r, 50));
  }
  seed(dbFile);
});
after(async () => {
  for (const w of workers) await w.close();
  if (child && child.exitCode === null) { child.kill("SIGTERM"); await new Promise((r) => child.once("exit", r)); }
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const healthz = async () => { const t = Date.now(); const r = await fetch(`http://127.0.0.1:${port}/healthz`); return { status: r.status, ms: Date.now() - t }; };
const callSql = async (sql: string) => {
  const r = await fetch(`http://127.0.0.1:${port}/api/mcp`, {
    method: "POST",
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "query_sql", arguments: { sql } } }),
  });
  const text = await r.text();
  return { status: r.status, text, json: JSON.parse(text) };
};

describe("read-only worker (A1c)", () => {
  it("a write statement sent straight to the worker connection fails read-only", async () => {
    const w = worker();
    await assert.rejects(() => w.query("insert into fin_kv (key, value) values ('x', 'y')"), /readonly|read-only|read only/i);
    await assert.rejects(() => w.query("create table zz (a)"), /readonly|read-only|read only/i);
    assert.equal((await w.query("select count(*) as n from fin_transactions"))[0].n, 3000, "and the connection still reads afterwards");
  });

  it("a timed-out query rejects with ReadonlyTimeout and the worker respawns for the next query", async () => {
    const w = worker();
    const t = Date.now();
    await assert.rejects(() => w.query(SLOW, [], 300), (e) => e instanceof ReadonlyTimeout && /timed out/.test(e.message));
    assert.ok(Date.now() - t < 3000, "cancelled promptly");
    assert.deepEqual(await w.query("select ?1 as a, ?2 as b", [7, "x"]), [{ a: 7, b: "x" }]);
  });

  it("NodeSqliteDb exposes readonly() for file databases only", async () => {
    const mem = openNodeSqlite(":memory:");
    assert.equal(mem.readonly, undefined);
    mem.close();
    const file = openNodeSqlite(path.join(dir, "ro.db"));
    assert.equal(typeof file.readonly, "function");
    await file.exec("create table t (a); insert into t values (1)");
    assert.deepEqual(await file.readonly!("select a from t", [], 2000), [{ a: 1 }]);
    file.close();
  });

  it("a deliberately slow query_sql cancels after the 5 s timeout while concurrent /healthz answers 200 in under 1 s", async () => {
    const warm = await callSql("select 1 as ok");
    assert.ok(!warm.json.error && !warm.json.result?.isError, warm.text);
    let slowDone = false;
    const t = Date.now();
    const slow = callSql(SLOW).finally(() => { slowDone = true; });
    await new Promise((r) => setTimeout(r, 500));
    const probes: { status: number; ms: number; whileInFlight: boolean }[] = [];
    for (let i = 0; i < 5; i++) {
      const p = await healthz();
      probes.push({ ...p, whileInFlight: !slowDone });
      await new Promise((r) => setTimeout(r, 300));
    }
    assert.ok(probes[0].whileInFlight, "expected /healthz probe to complete while slow query_sql was in flight");
    for (const p of probes) { assert.equal(p.status, 200); assert.ok(p.ms < 1000, `healthz took ${p.ms} ms`); }
    const r = await slow;
    const elapsed = Date.now() - t;
    assert.ok(elapsed < 12_000, `query_sql took ${elapsed} ms`);
    assert.ok(r.json.error || r.json.result?.isError, r.text);
    assert.match(r.text, /timed out after 5000 ms/);
  });

  it("the server still answers query_sql after a timeout (worker respawned)", async () => {
    const r = await callSql("select count(*) as n from agent_transactions");
    assert.ok(!r.json.error && !r.json.result.isError, r.text);
    assert.match(r.text, /3000/);
  });
});
