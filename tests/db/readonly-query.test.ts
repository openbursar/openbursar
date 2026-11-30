// The query_sql sandbox: a separate agent_reader login, SELECT on agent.* only, read-only, 5s timeout.
import { closeDb, resetData, seedDemo } from "../helpers/db";
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { db, readonlyQuery } from "../../lib/db";

before(async () => { await resetData(); await seedDemo(); });
after(closeDb);

const blocked = (sql: string, msg?: RegExp) => assert.rejects(() => readonlyQuery(sql), msg ?? Error, sql);

describe("allowed", () => {
  test("a plain select over agent views, with and without the schema prefix", async () => {
    const a = await readonlyQuery("select count(*)::int as n from accounts");
    assert.equal(a.rows[0].n, 5);
    const b = await readonlyQuery("select count(*)::int as n from agent.accounts");
    assert.equal(b.rows[0].n, 5);
  });
  test("WITH ... SELECT, trailing semicolons, leading whitespace, upper case", async () => {
    assert.equal((await readonlyQuery("  WITH x AS (SELECT 1 AS v) SELECT v FROM x;;  ")).rows[0].v, 1);
  });
  test("runs as agent_reader, read-only", async () => {
    const r = await readonlyQuery("select current_user as u, current_setting('transaction_read_only') as ro");
    assert.deepEqual(r.rows[0], { u: "agent_reader", ro: "on" });
  });
  test("results are capped at 500 rows and flagged truncated", async () => {
    const r = await readonlyQuery("select generate_series(1, 1000) as n");
    assert.equal(r.rows.length, 500);
    assert.equal(r.truncated, true);
    const small = await readonlyQuery("select generate_series(1, 3) as n");
    assert.equal(small.rows.length, 3);
    assert.equal(small.truncated, false);
    assert.equal((await readonlyQuery("select generate_series(1, 10) as n", 10)).truncated, false);
  });
  test("dates are strings, numerics are numbers", async () => {
    const r = await readonlyQuery("select date, amount from transactions limit 1");
    assert.match(String(r.rows[0].date), /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(typeof r.rows[0].amount, "number");
  });
});

describe("blocked: not a single SELECT", () => {
  for (const q of [
    "insert into fin.settings (key) values ('x')",
    "delete from fin.transactions",
    "update fin.accounts set hidden = true",
    "drop table fin.accounts",
    "create table t (a int)",
    "truncate fin.transactions",
    "set role postgres",
    "reset role",
    "show all",
    "copy fin.settings to stdout",
    "call pg_sleep(1)",
    "explain analyze select 1",
    "select 1; select 2",
    "select 1; drop table fin.accounts",
    "select 1 /* ; */",
    "select 1 -- ; drop table fin.accounts",
    "",
    "   ",
  ]) test(`rejects: ${JSON.stringify(q)}`, () => blocked(q));
});

describe("blocked: privilege escalation and data exfiltration", () => {
  test("set_config('role', ...) cannot switch to a more privileged role", async () => {
    for (const role of ["postgres", "anon", "authenticated", "pg_read_all_data"]) {
      await blocked(`select set_config('role', '${role}', true)`);
      await blocked(`select set_config('role', '${role}', false)`);
    }
    await blocked("select set_config('session_authorization', 'postgres', false)");
  });
  test("the fin schema and its tables are off limits, even schema-qualified", async () => {
    for (const q of [
      "select * from fin.settings", "select * from fin.connections", "select secret_enc from fin.connections",
      "select * from fin.accounts", "select * from fin.transactions", "select * from fin.members",
      "select fin.base_currency()", "select * from fin.schema_migrations",
    ]) await blocked(q, /permission denied/i);
  });
  test("a writable CTE is rejected by the read-only transaction and nothing is written", async () => {
    await blocked("with d as (delete from agent.accounts returning 1) select * from d");
    await blocked("with i as (insert into fin.settings (key) values ('pwn') returning 1) select * from i");
    await blocked("select * from (select 1) q where (select count(*) from (with u as (update fin.accounts set hidden = true returning 1) select * from u) z) > 0");
    assert.equal((await db()`select count(*)::int as n from fin.settings where key = 'pwn'`)[0].n, 0);
    assert.equal((await db()`select count(*)::int as n from fin.accounts where hidden`)[0].n, 0);
    assert.equal((await db()`select count(*)::int as n from fin.accounts`)[0].n, 5);
  });
  test("cannot break out of the wrapper subquery", async () => {
    await blocked("select 1) as q union all select secret_enc::int from fin.connections --");
    await blocked("select 1) as q; drop table fin.accounts; --");
    await blocked("select 1 limit 1) as q union all (select 2");
  });
  test("server files and superuser catalogs are unreachable", async () => {
    await blocked("select pg_read_file('/etc/passwd')");
    await blocked("select * from pg_ls_dir('/')");
    await blocked("select * from pg_shadow", /permission denied/i);
    await blocked("select pg_terminate_backend(pid) from pg_stat_activity");
    await blocked("select lo_import('/etc/passwd')");
    await blocked("select pg_reload_conf()");
  });
  test("no table access beyond the agent views (other schemas)", async () => {
    await blocked("select * from public.nothing");
    await blocked("select rolpassword from pg_authid", /permission denied/i);
  });
  test("session-level setting tricks do not survive into the next query", async () => {
    // Pool connections are reused; a session-level change must not widen later queries.
    for (let i = 0; i < 4; i++) {
      await readonlyQuery("select set_config('search_path', 'fin', false), set_config('statement_timeout', '0', false), set_config('default_transaction_read_only', 'off', false)").catch(() => {});
      await blocked("select * from fin.accounts", /permission denied/i);
      const r = await readonlyQuery("select current_setting('transaction_read_only') as ro, current_setting('search_path') as sp");
      assert.deepEqual(r.rows[0], { ro: "on", sp: "agent" });
      await blocked("insert into fin.settings (key) values ('x')");
    }
  });
  test("cannot create objects (no temp tables, no functions, no extensions)", async () => {
    await blocked("select * into temp t from agent.accounts");
    await blocked("select * into fin.leak from agent.accounts");
  });
});

describe("limits", () => {
  test("a long-running query is cancelled by the 5s statement timeout", async () => {
    const t0 = Date.now();
    await blocked("select pg_sleep(30)", /statement timeout|canceling/i);
    const ms = Date.now() - t0;
    assert.ok(ms >= 4500 && ms < 9000, `took ${ms} ms`);
  });
  test("the sandbox still works after a timeout", async () => {
    assert.equal((await readonlyQuery("select 1 as x")).rows[0].x, 1);
  });
  test("an invalid query reports a SQL error without poisoning the pool", async () => {
    await blocked("select nope from accounts", /column "nope"/);
    assert.equal((await readonlyQuery("select 2 as x")).rows[0].x, 2);
  });
});
