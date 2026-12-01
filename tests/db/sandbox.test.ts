// query_sql on D1: execution, row cap, parameter binding for saved queries, and the schema conventions that keep
// the validator sound (CI check: the allowed-name list matches the real agent_* views).
import { closeDb, migrationFiles, migrationStatements, resetData, seedDemo, startDb, T, today } from "../helpers/db";
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { readonlyQuery } from "../../lib/db";
import { AGENT_VIEWS } from "../../lib/sql-sandbox";
import { listSavedQueries, runSavedQuery, saveQuery, validateQueryInput } from "../../lib/saved-queries";
import { migrate } from "../../lib/runtime/migrate";
import { openNodeSqlite } from "../../lib/runtime/node-sqlite";

before(async () => { await startDb(); await resetData(); await seedDemo(); });
after(closeDb);

const blocked = (sql: string, msg?: RegExp) => assert.rejects(() => readonlyQuery(sql), msg ?? Error, sql);

describe("schema conventions (what makes the validator sound)", () => {
  test("AGENT_VIEWS equals the agent_* views the migrations create", async () => {
    const views = (await T`select name from sqlite_master where type = 'view' and name like 'agent\\_%' escape '\\' order by name`).map((r) => String(r.name));
    assert.deepEqual(views, [...AGENT_VIEWS].sort());
    const created = migrationFiles().flatMap((f) => migrationStatements(f)).map((s) => /^create view (\w+)/i.exec(s)?.[1]).filter(Boolean);
    // a later migration may drop and re-create a view (0004 does), so compare the distinct names
    assert.deepEqual([...new Set(created)].sort(), [...AGENT_VIEWS].sort(), "no view is created outside the list");
  });

  test("every table is fin_*, or SQLite/D1 internal; every view is agent_*", async () => {
    const objs = await T`select type, name from sqlite_master where type in ('table', 'view')`;
    for (const o of objs) {
      const name = String(o.name);
      if (o.type === "view") assert.match(name, /^agent_/, `view ${name}`);
      else assert.match(name, /^(fin_|sqlite_|_cf_|d1_)/, `table ${name} would be queryable through the validator's agent_* convention`);
    }
  });

  test("the views read only fin_* tables (no view can leak a table the validator would not name)", async () => {
    const defs = await T`select name, sql from sqlite_master where type = 'view'`;
    for (const d of defs) {
      const tables = [...String(d.sql).matchAll(/\b(?:from|join)\s+(\w+)/gi)].map((m) => m[1].toLowerCase());
      for (const t of tables) assert.match(t, /^(fin_|agent_|days|walk|latest|filled|accts|pick)/, `${d.name} reads ${t}`);
    }
  });
});

describe("readonlyQuery on D1", () => {
  test("a plain select over agent views", async () => {
    assert.equal((await readonlyQuery("select count(*) as n from agent_accounts")).rows[0].n, 5);
    assert.equal((await readonlyQuery("  WITH x AS (SELECT 1 AS v) SELECT v FROM x;;  ")).rows[0].v, 1);
  });
  test("amounts are decimal dollars and dates are strings", async () => {
    const r = await readonlyQuery("select date, amount from agent_transactions limit 1");
    assert.match(String(r.rows[0].date), /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(typeof r.rows[0].amount, "number");
    const [raw] = await T`select amount_cents from fin_transactions order by id limit 1`;
    assert.ok(Number.isInteger(raw.amount_cents), "stored as integer cents");
  });
  test("results are capped at 500 rows and flagged truncated", async () => {
    const big = "with recursive c(n) as (select 1) select n from c";
    await blocked(big, /recursive/i);
    const r = await readonlyQuery("select id from agent_transactions");
    assert.equal(r.rows.length, 500);
    assert.equal(r.truncated, true);
    const small = await readonlyQuery("select id from agent_transactions limit 3");
    assert.equal(small.rows.length, 3);
    assert.equal(small.truncated, false);
  });
  test("writes, internals and escapes are rejected and nothing changes", async () => {
    const before = Number((await T`select count(*) as n from fin_settings`)[0].n);
    for (const q of [
      "insert into fin_settings (key) values ('pwn')", "delete from fin_transactions", "select * from fin_connections", "select secret_enc from fin_connections",
      "select 1; delete from fin_accounts", "with x as (select 1) delete from fin_accounts", "select * from sqlite_master", "pragma table_info(fin_accounts)",
      "select 1) as q union all select secret_enc from fin_connections --", "select * from agent_accounts a join fin_connections c on c.id = a.connection_id",
    ]) await blocked(q);
    assert.equal(Number((await T`select count(*) as n from fin_settings`)[0].n), before);
    assert.equal(Number((await T`select count(*) as n from fin_accounts`)[0].n), 5);
  });
  test("an invalid query reports a SQL error", async () => {
    await blocked("select nope from agent_accounts", /nope/);
    assert.equal((await readonlyQuery("select 2 as x")).rows[0].x, 2);
  });
});

describe("saved queries: parameters are bound, never spliced", () => {
  const def = (sql: string, params: unknown[], slug = "t_inj") => ({ slug, title: "t", description: "", sql, params, expose_as_tool: false, show_on_dashboard: false });

  test("seeded default queries run with their defaults", async () => {
    const qs = await listSavedQueries();
    assert.deepEqual(qs.map((q) => q.slug).sort(), ["largest_merchants", "monthly_category_spend"]);
    for (const q of qs) {
      const r = await runSavedQuery(q, {});
      assert.ok(r.rows.length > 0, q.slug);
    }
    const monthly = qs.find((q) => q.slug === "monthly_category_spend")!;
    const may = await runSavedQuery(monthly, { month: "2026-05-17" });
    assert.ok(may.rows.every((r) => Number(r.spent) > 0));
  });

  test("seeded spending queries exclude hidden accounts, EUR accounts and EUR transactions", async () => {
    const qs = await listSavedQueries();
    const monthly = qs.find((q) => q.slug === "monthly_category_spend")!;
    const merchants = qs.find((q) => q.slug === "largest_merchants")!;
    const t = today();
    const [conn] = await T`select id from fin_connections limit 1`;
    const [chk] = await T`select id from fin_accounts where external_id = 'chk' and connection_id = ${conn.id}`;
    const [hid] = await T`
      insert into fin_accounts (connection_id, external_id, name, type, currency, current_balance_cents, hidden)
      values (${conn.id}, 'sq-hid', 'Hidden SQ', 'depository', 'USD', 1000, 1) returning id`;
    const [eur] = await T`
      insert into fin_accounts (connection_id, external_id, name, type, currency, current_balance_cents, hidden)
      values (${conn.id}, 'sq-eur', 'Euro SQ', 'depository', 'EUR', 1000, 0) returning id`;
    await T`insert into fin_transactions (connection_id, external_id, account_id, date, amount_cents, currency, description, merchant, category_provider)
            values (${conn.id}, 'sq-eur-tx', ${chk.id}, ${t}, -777700, 'EUR', 'SQ EUR TX', 'SQ EUR Merchant', 'TRAVEL'),
                   (${conn.id}, 'sq-hid-tx', ${hid.id}, ${t}, -888800, 'USD', 'SQ HID TX', 'SQ Hidden Merchant', 'TRAVEL'),
                   (${conn.id}, 'sq-eur-acct', ${eur.id}, ${t}, -999900, null, 'SQ EUR ACCT', 'SQ Euro Acct Merchant', 'TRAVEL')`;
    try {
      const mRes = await runSavedQuery(monthly, { month: t });
      const lmRes = await runSavedQuery(merchants, { since: t });
      const merchantNames = new Set(lmRes.rows.map((r) => String(r.merchant)));
      assert.ok(!merchantNames.has("SQ EUR Merchant"));
      assert.ok(!merchantNames.has("SQ Hidden Merchant"));
      assert.ok(!merchantNames.has("SQ Euro Acct Merchant"));
      assert.ok(mRes.rows.every((r) => Number(r.spent) < 7777));
    } finally {
      await T`delete from fin_transactions where external_id = 'sq-eur-tx'`;
      await T`delete from fin_accounts where id in (${hid.id}, ${eur.id})`;
    }
  });

  test("0013_spend_scope rewrites unedited seeded queries and leaves user-edited ones untouched", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "spend-scope-mig-"));
    const scratch = openNodeSqlite(":memory:");
    try {
      for (const f of readdirSync("migrations").filter((f) => f.endsWith(".sql") && !f.startsWith("0013"))) {
        cpSync(path.join("migrations", f), path.join(dir, f));
      }
      await migrate(scratch, dir);

      const customSql = "select merchant, count(*) as n from agent_transactions group by merchant limit 5";
      const customDesc = "My custom merchants query";
      await scratch.prepare("update fin_saved_queries set sql = ?1, description = ?2 where slug = 'largest_merchants'").bind(customSql, customDesc).run();

      cpSync("migrations/0013_spend_scope.sql", path.join(dir, "0013_spend_scope.sql"));
      assert.deepEqual(await migrate(scratch, dir), ["0013_spend_scope.sql"]);

      const monthly = await scratch.prepare("select sql, description from fin_saved_queries where slug = 'monthly_category_spend'").first<{ sql: string; description: string }>();
      const merchants = await scratch.prepare("select sql, description from fin_saved_queries where slug = 'largest_merchants'").first<{ sql: string; description: string }>();
      assert.match(monthly!.sql, /join agent_accounts/i);
      assert.match(monthly!.sql, /in_base_currency/);
      assert.match(monthly!.description, /hidden accounts and other currencies left out/i);
      assert.equal(merchants!.sql, customSql, "user-edited SQL is preserved");
      assert.equal(merchants!.description, customDesc, "user-edited description is preserved");
    } finally {
      scratch.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("0013_spend_scope rewrites unedited largest_merchants and preserves description-only edits", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "spend-scope-mig2-"));
    const scratch = openNodeSqlite(":memory:");
    try {
      for (const f of readdirSync("migrations").filter((f) => f.endsWith(".sql") && !f.startsWith("0013"))) {
        cpSync(path.join("migrations", f), path.join(dir, f));
      }
      await migrate(scratch, dir);

      const customDesc = "My custom category description";
      await scratch.prepare("update fin_saved_queries set description = ?1 where slug = 'monthly_category_spend'").bind(customDesc).run();

      cpSync("migrations/0013_spend_scope.sql", path.join(dir, "0013_spend_scope.sql"));
      assert.deepEqual(await migrate(scratch, dir), ["0013_spend_scope.sql"]);

      const monthly = await scratch.prepare("select sql, description from fin_saved_queries where slug = 'monthly_category_spend'").first<{ sql: string; description: string }>();
      const merchants = await scratch.prepare("select sql, description from fin_saved_queries where slug = 'largest_merchants'").first<{ sql: string; description: string }>();
      assert.match(monthly!.sql, /join agent_accounts/i);
      assert.match(monthly!.sql, /in_base_currency/);
      assert.equal(monthly!.description, customDesc, "description-only custom edit is preserved when sql updates");
      assert.match(merchants!.sql, /join agent_accounts/i);
      assert.match(merchants!.sql, /in_base_currency/);
      assert.match(merchants!.description, /hidden accounts and other currencies left out/i);
    } finally {
      scratch.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("an injection attempt in a text parameter is just an inert value", async () => {
    const q = await validateQueryInput(def("select $1 as v, $2 as n, count(*) as c from agent_transactions where merchant = $1", [
      { name: "m", type: "text", required: true }, { name: "n", type: "number", required: false, default: 5 }]));
    const inj = "'; drop table fin_rules; --";
    const res = await runSavedQuery(q, { m: inj });
    assert.equal(res.rows[0].v, inj);
    assert.equal(res.rows[0].c, 0);
    assert.equal(res.rows[0].n, 5, "defaults are applied and bound as numbers");
    assert.equal(Number((await T`select count(*) as n from sqlite_master where name = 'fin_rules'`)[0].n), 1);
  });

  test("type coercion and required parameters", async () => {
    const q = await validateQueryInput(def("select $1 as v", [{ name: "n", type: "number", required: true }]));
    await assert.rejects(() => runSavedQuery(q, { n: "abc" }), /must be a number/);
    await assert.rejects(() => runSavedQuery(q, {}), /Missing required/);
    assert.equal((await runSavedQuery(q, { n: "42.5" })).rows[0].v, 42.5);
    const d = await validateQueryInput(def("select $1 as v", [{ name: "d", type: "date", required: true }]));
    await assert.rejects(() => runSavedQuery(d, { d: "2026-13-45" }), /must be a date/);
  });

  test("save-time validation rejects internal reads, unknown parameters and broken SQL", async () => {
    await assert.rejects(() => validateQueryInput(def("select * from fin_settings", [])), /not allowed/i);
    await assert.rejects(() => validateQueryInput(def("select $2", [{ name: "a", type: "text" }])), /\$2/);
    await assert.rejects(() => validateQueryInput(def("select from where", [])), /Query failed/);
    await assert.rejects(() => validateQueryInput(def("select 1", [{ name: "Bad Name", type: "text" }])), /name must be/);
  });

  test("saveQuery stores booleans and params; slugs are unique", async () => {
    const q = await validateQueryInput({ ...def("select $1 as v", [{ name: "x", type: "text", required: false, default: "hi" }], "my_q"), expose_as_tool: true, show_on_dashboard: true });
    const id = await saveQuery(null, q);
    const stored = (await listSavedQueries()).find((s) => s.id === id)!;
    assert.equal(stored.expose_as_tool, true);
    assert.equal(stored.params[0].default, "hi");
    await assert.rejects(() => saveQuery(null, q), /already exists/);
    await saveQuery(id, { ...q, title: "renamed" });
    assert.equal((await listSavedQueries()).find((s) => s.id === id)!.title, "renamed");
  });
});
