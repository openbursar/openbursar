// Owner data core (migrations/0008_data.sql, lib/data.ts): namespaced get/set/delete/list, the agent_data view, limits,
// and the sandbox boundary (fin_data is not queryable, agent_data is). Runs on D1 (npm test) and node:sqlite (test:node).
import { closeDb, startDb, T, W } from "../helpers/db";
import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dataFor, deleteData, deleteNamespace, getData, listData, setData, DataError, MAX_VALUE_BYTES } from "../../lib/data";
import { readonlyQuery } from "../../lib/db";
import { AGENT_VIEWS } from "../../lib/sql-sandbox";
import { openNodeSqlite } from "../../lib/runtime/node-sqlite";
import { migrate } from "../../lib/runtime/migrate";

before(startDb);
after(closeDb);
beforeEach(async () => { await W`delete from fin_data`; });

describe("fin_data get/set/delete/list", () => {
  test("set then get round-trips; a missing key is undefined", async () => {
    assert.equal(await getData("budget", "FOOD"), undefined);
    await setData("budget", "FOOD", "450");
    assert.equal(await getData("budget", "FOOD"), "450");
  });
  test("set replaces an existing value and keeps one row", async () => {
    await setData("budget", "FOOD", "1");
    await setData("budget", "FOOD", "2");
    assert.equal(await getData("budget", "FOOD"), "2");
    assert.equal((await listData("budget")).length, 1);
  });
  test("numbers are stored as decimal text", async () => {
    await setData("budget", "RENT", 1500.5);
    assert.equal(await getData("budget", "RENT"), "1500.5");
    await assert.rejects(() => setData("budget", "X", Infinity), DataError);
    await assert.rejects(() => setData("budget", "X", NaN), DataError);
  });
  test("delete removes one key and reports whether it existed", async () => {
    await setData("budget", "A", "1"); await setData("budget", "B", "2");
    assert.equal(await deleteData("budget", "A"), true);
    assert.equal(await deleteData("budget", "A"), false);
    assert.equal(await getData("budget", "A"), undefined);
    assert.equal(await getData("budget", "B"), "2");
  });
  test("list is ordered by key, scoped to the namespace, and filters by literal prefix", async () => {
    await setData("fx", "usd_eur", "0.9"); await setData("fx", "usd_gbp", "0.8"); await setData("fx", "eur_usd", "1.1");
    await setData("other", "usd_x", "1");
    assert.deepEqual((await listData("fx")).map((r) => r.key), ["eur_usd", "usd_eur", "usd_gbp"]);
    assert.deepEqual((await listData("fx", { prefix: "usd_" })).map((r) => r.key), ["usd_eur", "usd_gbp"]);
    assert.deepEqual((await listData("fx", { prefix: "%" })), [], "prefix is literal, not a LIKE pattern");
    const [row] = await listData("other");
    assert.match(row.updated_at, /^\d{4}-\d\d-\d\dT/);
  });
  test("namespaces are isolated", async () => {
    await setData("a", "k", "1"); await setData("b", "k", "2");
    assert.equal(await getData("a", "k"), "1");
    assert.equal(await getData("b", "k"), "2");
  });
  test("deleting a namespace removes all of its rows and no others", async () => {
    await setData("pack1", "a", "1"); await setData("pack1", "b", "2"); await setData("pack2", "a", "3");
    assert.equal(await deleteNamespace("pack1"), 2);
    assert.deepEqual(await listData("pack1"), []);
    assert.equal(await getData("pack2", "a"), "3");
    assert.equal(await deleteNamespace("pack1"), 0);
  });
  test("plugin namespace x_<id>: dataFor binds get/set, and set(key, null) deletes", async () => {
    const d = dataFor("x_coffee");
    await d.set("price", 4.25); await d.set("note", "hi");
    assert.equal(await d.get("price"), "4.25");
    assert.equal((await readonlyQuery("select number from agent_data where namespace = 'x_coffee' and key = 'price'")).rows[0].number, 4.25);
    await d.set("note", null);
    assert.equal(await d.get("note"), undefined);
    assert.equal(await getData("x_coffee", "price"), "4.25");
  });
});

describe("limits and validation", () => {
  test("values over 4 KiB are rejected, exactly 4 KiB is accepted (bytes, not characters)", async () => {
    await setData("lim", "ok", "a".repeat(MAX_VALUE_BYTES));
    await assert.rejects(() => setData("lim", "big", "a".repeat(MAX_VALUE_BYTES + 1)), DataError);
    await assert.rejects(() => setData("lim", "multibyte", "é".repeat(MAX_VALUE_BYTES / 2 + 1)), DataError);
    assert.equal(await getData("lim", "big"), undefined);
    assert.equal((await getData("lim", "ok"))!.length, MAX_VALUE_BYTES);
  });
  test("the database itself also rejects an oversized value or a bad namespace (constraint, not just lib/data.ts)", async () => {
    await assert.rejects(() => W`insert into fin_data (namespace, key, value) values ('lim', 'k', ${"a".repeat(MAX_VALUE_BYTES + 1)})`);
    await assert.rejects(() => W`insert into fin_data (namespace, key, value) values ('Bad-NS', 'k', 'v')`);
    await assert.rejects(() => W`insert into fin_data (namespace, key, value) values ('lim', '', 'v')`);
  });
  test("invalid namespaces and keys are rejected", async () => {
    for (const ns of ["", "Upper", "1abc", "a-b", "a b", "a".repeat(49), "a'b"]) await assert.rejects(() => setData(ns, "k", "v"), DataError, ns);
    await assert.rejects(() => setData("ok", "", "v"), DataError);
    await assert.rejects(() => setData("ok", "k".repeat(129), "v"), DataError);
    await assert.rejects(() => getData("Bad", "k"), DataError);
    await assert.rejects(() => deleteNamespace("Bad"), DataError);
  });
});

describe("agent_data", () => {
  test("number is the numeric value for numeric text and null for everything else", async () => {
    const cases: Record<string, string> = { int: "450", neg: "-3.5", exp: "1e3", zero: "0", spaced: " 12 ", text: "hello", empty: "", mixed: "12abc", hex: "0x10", nan: "NaN", date: "2026-01-31", json: '{"a":1}', bool: "true", str: '"5"' };
    for (const [k, v] of Object.entries(cases)) await setData("num", k, v);
    const rows = (await readonlyQuery("select key, value, number from agent_data where namespace = 'num'")).rows;
    const byKey = Object.fromEntries(rows.map((r) => [r.key, r]));
    assert.equal(byKey.int.number, 450);
    assert.equal(byKey.neg.number, -3.5);
    assert.equal(byKey.exp.number, 1000);
    assert.equal(byKey.zero.number, 0);
    assert.equal(byKey.spaced.number, 12);
    for (const k of ["text", "empty", "mixed", "hex", "nan", "date", "json", "bool", "str"]) assert.equal(byKey[k].number, null, k);
    assert.equal(byKey.text.value, "hello", "value is always the stored text");
  });
  test("columns are namespace, key, value, number, updated_at and it is listed in AGENT_VIEWS", async () => {
    await setData("n", "k", "1");
    const r = await readonlyQuery("select * from agent_data");
    assert.deepEqual(Object.keys(r.rows[0]), ["namespace", "key", "value", "number", "updated_at"]);
    assert.ok((AGENT_VIEWS as readonly string[]).includes("agent_data"));
  });
  test("a budget-style join reads the entered number", async () => {
    await setData("budget", "FOOD", "450");
    const r = await readonlyQuery("select d.key, d.number from agent_data d where d.namespace = 'budget'");
    assert.deepEqual(r.rows, [{ key: "FOOD", number: 450 }]);
  });
  test("updated_at changes when a value is replaced", async () => {
    await setData("n", "k", "1");
    const [a] = await T`select updated_at from fin_data where namespace = 'n'`;
    await new Promise((r) => setTimeout(r, 15));
    await setData("n", "k", "2");
    const [b] = await T`select updated_at from fin_data where namespace = 'n'`;
    assert.notEqual(a.updated_at, b.updated_at);
  });
});

describe("sandbox boundary", () => {
  test("fin_data is not reachable through query_sql, agent_data is", async () => {
    await setData("n", "k", "1");
    for (const q of ["select * from fin_data", "select value from fin_data where namespace = 'n'", "select * from agent_data a join fin_data f on f.key = a.key",
      "select 1 where exists (select 1 from fin_data)", "insert into fin_data (namespace, key, value) values ('n', 'x', '1')", "delete from fin_data"]) {
      await assert.rejects(() => readonlyQuery(q), Error, q);
    }
    assert.equal((await readonlyQuery("select count(*) as n from agent_data")).rows[0].n, 1);
    assert.equal(await getData("n", "x"), undefined);
  });
  test("query_sql cannot modify agent_data", async () => {
    await assert.rejects(() => readonlyQuery("delete from agent_data"), Error);
    await assert.rejects(() => readonlyQuery("insert into agent_data (namespace, key, value) values ('n','k','v')"), Error);
  });
});

describe("migration numbering gap", () => {
  test("migrate applies files in name order across a gap (0006 -> 0008 with no 0007), and 0008 creates fin_data", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ob-mig-"));
    const scratch = openNodeSqlite(":memory:");
    try {
      writeFileSync(join(dir, "0001_a.sql"), "create table fin_a (x integer);");
      writeFileSync(join(dir, "0008_b.sql"), "create table fin_b (x integer);");
      writeFileSync(join(dir, "0010_c.sql"), "create table fin_c (x integer);");
      assert.deepEqual(await migrate(scratch, dir), ["0001_a.sql", "0008_b.sql", "0010_c.sql"]);
      writeFileSync(join(dir, "0007_late.sql"), "create table fin_late (x integer);");
      assert.deepEqual(await migrate(scratch, dir), ["0007_late.sql"], "a later-filled gap is still applied");
    } finally { scratch.close(); rmSync(dir, { recursive: true, force: true }); }
    const real = openNodeSqlite(":memory:");
    try {
      const applied = await migrate(real);
      assert.ok(applied.includes("0008_data.sql") && !applied.some((f) => f.startsWith("0007")));
      assert.ok((await real.prepare("select name from sqlite_master where name in ('fin_data','agent_data')").all()).results.length === 2);
    } finally { real.close(); }
  });
});
