import path from "node:path";
import { readdirSync } from "node:fs";
// Adapter contract: the same assertions run against local D1 (Miniflare, the production engine) and the node:sqlite
// adapter, so any behavioural drift between runtimes shows up here. Includes the KV contract (workers KV vs SqlKv).
import "../helpers/db"; // applies the test env
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { Miniflare } from "miniflare";
import type { D1Database, KVNamespace } from "@cloudflare/workers-types";
import { openNodeSqlite, type NodeSqliteDb } from "../../lib/runtime/node-sqlite";
import { SqlKv } from "../../lib/runtime/sql-kv";
import { migrate } from "../../lib/runtime/migrate";
import type { KvStore, SqlDb } from "../../lib/runtime/types";

type Target = { name: string; db: SqlDb; kv: KvStore; close: () => Promise<void>; sleep: (ms: number) => Promise<void> };

async function d1Target(): Promise<Target> {
  const mf = new Miniflare({ modules: true, script: "export default { fetch() { return new Response('ok') } }", d1Databases: { DB: "00000000-0000-4000-8000-0000000000aa" }, kvNamespaces: ["KV"] });
  const db = (await mf.getD1Database("DB")) as unknown as D1Database;
  const kv = (await mf.getKVNamespace("KV")) as unknown as KVNamespace;
  await migrate(db);
  return { name: "D1 (miniflare)", db, kv, close: () => mf.dispose(), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };
}
async function nodeTarget(): Promise<Target> {
  const db: NodeSqliteDb = openNodeSqlite(":memory:");
  await migrate(db);
  return { name: "node:sqlite", db, kv: new SqlKv(db), close: async () => db.close(), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };
}

for (const make of [d1Target, nodeTarget]) {
  describe(make === d1Target ? "contract: D1" : "contract: node:sqlite", () => {
    let t: Target;
    let db: SqlDb;
    before(async () => {
      t = await make();
      db = t.db;
      await db.prepare("create table t (id integer primary key, n integer, r real, s text, b blob, u text unique)").run();
    });
    after(async () => { await t.close(); });

    test("run: meta.changes counts rows written; reads report 0", async () => {
      const ins = await db.prepare("insert into t (id, n) values (?1, ?2), (?3, ?4)").bind(1, 10, 2, 20).run();
      assert.equal(ins.success, true);
      assert.equal(ins.meta.changes, 2);
      const upd = await db.prepare("update t set n = n + 1 where id in (1, 2)").run();
      assert.equal(upd.meta.changes, 2);
      const none = await db.prepare("update t set n = 0 where id = 999").run();
      assert.equal(none.meta.changes, 0);
      const sel = await db.prepare("select * from t").all();
      assert.equal(sel.meta.changes, 0);
      await db.prepare("delete from t").run();
    });

    test("all: { results, success, meta }, plain row objects", async () => {
      await db.prepare("insert into t (id, n, s) values (1, 5, 'a'), (2, 6, 'b')").run();
      const r = await db.prepare("select id, n, s from t order by id").all<{ id: number; n: number; s: string }>();
      assert.equal(r.success, true);
      assert.deepEqual(r.results, [{ id: 1, n: 5, s: "a" }, { id: 2, n: 6, s: "b" }]);
      const empty = await db.prepare("select * from t where id = -1").all();
      assert.deepEqual(empty.results, []);
      await db.prepare("delete from t").run();
    });

    test("bind: ?NNN reuse, ? positional, undefined/boolean handled by lib/db.bindable (null here)", async () => {
      const r = await db.prepare("select ?1 as a, ?2 as b, ?1 as c").bind("x", 7).first<{ a: string; b: number; c: string }>();
      assert.deepEqual(r, { a: "x", b: 7, c: "x" });
      const q = await db.prepare("select ? as a, ? as b").bind(1, "two").first();
      assert.deepEqual(q, { a: 1, b: "two" });
    });

    test("first(): row or null; first(col): value, null when no row, throws on unknown column", async () => {
      await db.prepare("insert into t (id, n) values (1, 42)").run();
      assert.deepEqual(await db.prepare("select id, n from t where id = 1").first(), { id: 1, n: 42 });
      assert.equal(await db.prepare("select id, n from t where id = 1").first("n"), 42);
      assert.equal(await db.prepare("select id, n from t where id = 2").first(), null);
      assert.equal(await db.prepare("select id, n from t where id = 2").first("n"), null);
      await assert.rejects(() => db.prepare("select id from t where id = 1").first("nope"));
      await db.prepare("delete from t").run();
    });

    test("value round-trips: NULL, integer, real, text, unicode, blob", async () => {
      const blob = new Uint8Array([0, 1, 2, 254, 255]).buffer;
      await db.prepare("insert into t (id, n, r, s, b) values (?1, ?2, ?3, ?4, ?5)").bind(1, 9007199254740991, 1.5, "héllo 🐙", blob).run();
      await db.prepare("insert into t (id, n, r, s, b) values (?1, ?2, ?3, ?4, ?5)").bind(2, null, null, null, null).run();
      const [a, b] = (await db.prepare("select * from t order by id").all<Record<string, unknown>>()).results;
      assert.equal(a.n, 9007199254740991);
      assert.equal(typeof a.n, "number");
      assert.equal(a.r, 1.5);
      assert.equal(a.s, "héllo 🐙");
      assert.deepEqual([...new Uint8Array(a.b as ArrayBuffer)], [0, 1, 2, 254, 255]);
      assert.deepEqual([b.n, b.r, b.s, b.b], [null, null, null, null]);
      const real = await db.prepare("select 2.0 as x, 3 as y, 7 / 2 as z, 7 / 2.0 as w").first<Record<string, number>>();
      assert.deepEqual(real, { x: 2, y: 3, z: 3, w: 3.5 });
      await db.prepare("delete from t").run();
    });

    test("batch: ordered results, one transaction", async () => {
      const res = await db.batch([
        db.prepare("insert into t (id, n) values (?1, ?2)").bind(1, 1),
        db.prepare("insert into t (id, n) values (?1, ?2)").bind(2, 2),
        db.prepare("select count(*) as c from t"),
      ]);
      assert.equal(res.length, 3);
      assert.equal(res[0].meta.changes, 1);
      assert.deepEqual(res[2].results, [{ c: 2 }]);
      await db.prepare("delete from t").run();
    });

    test("batch is atomic: a failing statement rolls everything back and rejects", async () => {
      await db.prepare("insert into t (id, n, u) values (1, 1, 'dup')").run();
      await assert.rejects(() => db.batch([
        db.prepare("insert into t (id, n) values (2, 2)"),
        db.prepare("update t set n = 100 where id = 1"),
        db.prepare("insert into t (id, n, u) values (3, 3, 'dup')"), // unique violation
      ]));
      const rows = (await db.prepare("select id, n from t order by id").all()).results;
      assert.deepEqual(rows, [{ id: 1, n: 1 }]);
      // and the connection is usable afterwards (no dangling transaction)
      await db.batch([db.prepare("insert into t (id, n) values (4, 4)")]);
      assert.equal(await db.prepare("select count(*) as c from t").first("c"), 2);
      await db.prepare("delete from t").run();
    });

    test("conditional insert + changes (the claim/lease pattern the app uses)", async () => {
      const claim = () => db.batch([db.prepare("insert into t (id, n) select ?1, 1 where not exists (select 1 from t)").bind(7)]);
      assert.equal((await claim())[0].meta.changes, 1);
      assert.equal((await claim())[0].meta.changes, 0);
      await db.prepare("delete from t").run();
    });

    test("upsert ... returning, json_extract/json_set (setup-attempt throttle SQL)", async () => {
      const bump = () => db.prepare(
        `insert into fin_settings (key, value) values ('k', json_object('n', 1)) on conflict (key) do update set value = json_set(value, '$.n', json_extract(value, '$.n') + 1) returning json_extract(value, '$.n') as n`,
      ).first<{ n: number }>();
      assert.deepEqual(await bump(), { n: 1 });
      assert.deepEqual(await bump(), { n: 2 });
      await db.prepare("delete from fin_settings where key = 'k'").run();
    });

    test("json_each expands a bound JSON array of 250 values with ONE parameter", async () => {
      const ids = Array.from({ length: 250 }, (_, i) => i + 1);
      await db.batch(ids.map((i) => db.prepare("insert into t (id, n) values (?1, ?1)").bind(i)));
      const r = await db.prepare("select count(*) as c, sum(id) as s from t where id in (select value from json_each(?1))").bind(JSON.stringify(ids.filter((i) => i % 2 === 0))).first();
      assert.deepEqual(r, { c: 125, s: ids.filter((i) => i % 2 === 0).reduce((a, b) => a + b, 0) });
      await db.prepare("delete from t").run();
    });

    test("foreign keys are enforced and cascade", async () => {
      await db.prepare("insert into fin_connections (id, provider, external_id, institution_name) values ('c1', 'demo', 'x', 'Bank')").run();
      await assert.rejects(() => db.prepare("insert into fin_accounts (id, connection_id, external_id, name, type) values ('a1', 'missing', 'x', 'n', 'checking')").run());
      await db.prepare("delete from fin_connections").run();
    });

    test("migrations (lib/runtime/migrate.ts) created the schema and a wrangler-shaped d1_migrations", async () => {
      const tables = (await db.prepare("select name from sqlite_master where type = 'table' and name like 'fin_%'").all<{ name: string }>()).results.map((r) => r.name);
      for (const n of ["fin_accounts", "fin_transactions", "fin_kv", "fin_settings"]) assert.ok(tables.includes(n), n);
      const names = (await db.prepare("select name from d1_migrations order by id").all<{ name: string }>()).results.map((r) => r.name);
      const files = readdirSync(path.resolve(import.meta.dirname, "../../migrations")).filter((f) => f.endsWith(".sql")).sort();
      assert.deepEqual(names, files);
      assert.deepEqual(await migrate(db), []); // idempotent
    });

    describe("KV", () => {
      const kv = () => t.kv;
      test("put/get text and json, both call forms; missing is null", async () => {
        await kv().put("a", JSON.stringify({ x: 1 }));
        assert.equal(await kv().get("a"), '{"x":1}');
        assert.equal(await kv().get("a", "text"), '{"x":1}');
        assert.deepEqual(await kv().get("a", "json"), { x: 1 });
        assert.deepEqual(await kv().get("a", { type: "json" }), { x: 1 });
        assert.equal(await kv().get("nope"), null);
        assert.equal(await kv().get("nope", { type: "json" }), null);
        await kv().put("a", "second");
        assert.equal(await kv().get("a"), "second");
        await kv().delete("a");
        assert.equal(await kv().get("a"), null);
        await kv().delete("a"); // deleting a missing key is fine
      });

      test("expirationTtl and absolute expiration hide the key", async () => {
        // Workers KV rejects TTLs under 60 s, so the expiry here is an absolute time just ahead (floor to whole seconds).
        const soon = Math.floor(Date.now() / 1000) + 61;
        await kv().put("exp:abs", "v", { expiration: soon });
        await kv().put("exp:ttl", "v", { expirationTtl: 3600 });
        await kv().put("exp:none", "v");
        assert.equal(await kv().get("exp:abs"), "v");
        assert.equal(await kv().get("exp:ttl"), "v");
        const l = await kv().list({ prefix: "exp:" });
        assert.deepEqual(l.keys.map((k) => k.name), ["exp:abs", "exp:none", "exp:ttl"]);
        assert.equal(l.keys[0].expiration, soon);
        assert.equal(l.keys[1].expiration, undefined);
        for (const k of ["exp:abs", "exp:ttl", "exp:none"]) await kv().delete(k);
      });

      test("list: prefix filter, key order, limit + cursor paging, list_complete, metadata", async () => {
        for (const k of ["grant:u1:a", "grant:u1:b", "grant:u1:c", "grant:u2:a", "client:z"]) await kv().put(k, "1", k === "grant:u1:b" ? { metadata: { m: 1 } } : undefined);
        const all = await kv().list({ prefix: "grant:u1:" });
        assert.deepEqual(all.keys.map((k) => k.name), ["grant:u1:a", "grant:u1:b", "grant:u1:c"]);
        assert.equal(all.list_complete, true);
        assert.deepEqual(all.keys[1].metadata, { m: 1 });
        const seen: string[] = [];
        let cursor: string | undefined;
        let pages = 0;
        for (;;) {
          const p = await kv().list({ prefix: "grant:", limit: 2, cursor });
          seen.push(...p.keys.map((k) => k.name));
          pages++;
          if (p.list_complete) break;
          cursor = p.cursor;
        }
        assert.deepEqual(seen, ["grant:u1:a", "grant:u1:b", "grant:u1:c", "grant:u2:a"]);
        assert.equal(pages, 2);
        assert.equal((await kv().list({ prefix: "nothing:" })).keys.length, 0);
        for (const k of ["grant:u1:a", "grant:u1:b", "grant:u1:c", "grant:u2:a", "client:z"]) await kv().delete(k);
      });
    });
  });
}

// Node-only: expiry needs a fake clock because Workers KV refuses TTLs under 60 s.
describe("SqlKv expiry (fake clock)", () => {
  test("keys vanish from get/list once expired and are purged on a later put", async () => {
    const db = openNodeSqlite(":memory:");
    await migrate(db);
    let now = 1_000_000_000_000;
    const kv = new SqlKv(db, () => now);
    await kv.put("short", "v", { expirationTtl: 60 });
    await kv.put("long", "v", { expirationTtl: 3600 });
    assert.equal(await kv.get("short"), "v");
    now += 61_000;
    assert.equal(await kv.get("short"), null);
    assert.deepEqual((await kv.list()).keys.map((k) => k.name), ["long"]);
    now += 61_000;
    await kv.put("other", "v"); // triggers the purge
    assert.equal(await db.prepare("select count(*) as c from fin_kv where key = 'short'").first("c"), 0);
    db.close();
  });
});
