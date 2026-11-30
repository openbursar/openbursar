// Runs scripts/migrate.mjs (as a child process, exactly as `npm run build` and CI do) against throwaway databases.
// Needs a Postgres login that may CREATE DATABASE.
import { assertTestDatabase } from "../helpers/db";
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import postgres from "postgres";
import { deriveKey } from "../../lib/crypto";

const BASE = process.env.POSTGRES_URL ?? process.env.DATABASE_URL ?? "";
const withDb = (name: string, user?: { user: string; password: string }) => {
  const u = new URL(BASE);
  u.pathname = "/" + name;
  if (user) { u.username = user.user; u.password = user.password; }
  return u.toString();
};
const REPO = path.resolve(import.meta.dirname, "../..");
const uid = `${process.pid}_${Date.now() % 100000}`;
const names = { fresh: `ob_test_mig_${uid}`, bad: `ob_test_bad_${uid}`, none: `ob_test_nokey_${uid}` };
let admin: postgres.Sql;
const sql = (name: string) => postgres(withDb(name), { max: 1, ssl: false, onnotice: () => {} });

function migrate(dbName: string, extra: Record<string, string | undefined> = {}, cwd = REPO) {
  const env: Record<string, string | undefined> = { ...process.env, POSTGRES_URL: withDb(dbName), POSTGRES_URL_NON_POOLING: undefined, ...extra };
  const r = spawnSync(process.execPath, [path.join(REPO, "scripts/migrate.mjs")], { cwd, env: env as NodeJS.ProcessEnv, encoding: "utf8" });
  return { code: r.status, out: r.stdout + r.stderr };
}

before(async () => {
  assertTestDatabase();
  admin = postgres(withDb("postgres"), { max: 1, ssl: false, onnotice: () => {} });
  for (const n of Object.values(names)) await admin.unsafe(`drop database if exists ${n}`);
  for (const n of Object.values(names)) await admin.unsafe(`create database ${n}`);
});
after(async () => {
  for (const n of Object.values(names)) await admin.unsafe(`drop database if exists ${n} with (force)`).catch(() => {});
  await admin.end();
});

describe("fresh database", () => {
  test("applies every migration, then a second run is a no-op", async () => {
    const first = migrate(names.fresh);
    assert.equal(first.code, 0, first.out);
    for (const f of ["0001_schema.sql", "0002_views.sql", "0003_agent_reader.sql"]) assert.match(first.out, new RegExp(`applying ${f}`));
    assert.match(first.out, /up to date/);

    const db = sql(names.fresh);
    try {
      const before = await db`select name, applied_at from fin.schema_migrations order by name`;
      assert.ok(before.length >= 3);

      const second = migrate(names.fresh);
      assert.equal(second.code, 0, second.out);
      assert.ok(!/applying/.test(second.out), "nothing re-applied: " + second.out);
      assert.match(second.out, /up to date/);
      const after = await db`select name, applied_at from fin.schema_migrations order by name`;
      assert.deepEqual(after, before, "schema_migrations unchanged");
    } finally { await db.end(); }
  });

  test("the schema is what the app expects: tables, views, helper functions, RLS", async () => {
    const db = sql(names.fresh);
    try {
      const tables = (await db`select tablename from pg_tables where schemaname = 'fin'`).map((r) => r.tablename);
      for (const t of ["settings", "members", "connections", "accounts", "balance_snapshots", "transactions", "securities", "holding_snapshots",
        "investment_transactions", "recurring_streams", "sync_runs", "schema_migrations"]) assert.ok(tables.includes(t), `fin.${t}`);
      const views = (await db`select viewname from pg_views where schemaname = 'agent'`).map((r) => r.viewname);
      for (const v of ["accounts", "transactions", "balance_history", "net_worth_daily", "holdings", "holding_history", "portfolio_value_daily", "investment_transactions", "recurring"]) assert.ok(views.includes(v), `agent.${v}`);
      const noRls = await db`select tablename from pg_tables where schemaname = 'fin' and tablename <> 'schema_migrations' and not rowsecurity`;
      assert.equal(noRls.length, 0, "RLS enabled on every data table");
      assert.equal((await db`select fin.base_currency() as c`)[0].c, "USD");
      assert.equal((await db`select fin.local_today() = (now() at time zone 'UTC')::date as ok`)[0].ok, true);
      // Every view is queryable on an empty database.
      for (const v of views) await db.unsafe(`select * from agent.${v} limit 1`);
    } finally { await db.end(); }
  });

  test("agent_reader exists with the derived password and can read agent.* but nothing in fin", async () => {
    const pw = deriveKey("agent_reader").toString("hex");
    const ro = postgres(withDb(names.fresh, { user: "agent_reader", password: pw }), { max: 1, ssl: false, onnotice: () => {} });
    try {
      assert.equal((await ro`select count(*)::int as n from agent.accounts`)[0].n, 0);
      await assert.rejects(() => ro`select * from fin.settings`, /permission denied/);
      await assert.rejects(() => ro`insert into agent.accounts default values`);
    } finally { await ro.end(); }
  });

  test("Supabase API roles (anon, authenticated) get nothing, and their absence is fine", async () => {
    const db = sql(names.fresh);
    try {
      const roles = (await db`select rolname from pg_roles where rolname in ('anon', 'authenticated')`).map((r) => r.rolname);
      if (roles.length === 0) {
        // Plain Postgres (e.g. a fresh postgres:16 container in CI): the migrations above already succeeded without them.
        assert.deepEqual(roles, []);
        return;
      }
      for (const r of roles) {
        assert.equal((await db`select has_schema_privilege(${r}, 'fin', 'usage') as u`)[0].u, false, `${r} on fin`);
        assert.equal((await db`select has_schema_privilege(${r}, 'agent', 'usage') as u`)[0].u, false, `${r} on agent`);
      }
    } finally { await db.end(); }
  });
});

describe("runner behaviour", () => {
  test("a failing migration is rolled back completely and not recorded; the runner exits non-zero", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "ob-mig-"));
    try {
      mkdirSync(path.join(dir, "supabase/migrations"), { recursive: true });
      writeFileSync(path.join(dir, "supabase/migrations/0001_ok.sql"), "create table fin_ok_marker (a int);");
      writeFileSync(path.join(dir, "supabase/migrations/0002_bad.sql"), "create table half_done (a int); select 1/0;");
      const r = migrate(names.bad, {}, dir);
      assert.notEqual(r.code, 0);
      assert.match(r.out, /division by zero/);
      const db = sql(names.bad);
      try {
        const rec = (await db`select name from fin.schema_migrations order by name`).map((x) => x.name);
        assert.deepEqual(rec, ["0001_ok.sql"]);
        assert.equal((await db`select to_regclass('public.half_done') as t`)[0].t, null, "partial work rolled back");
        assert.notEqual((await db`select to_regclass('public.fin_ok_marker') as t`)[0].t, null);
      } finally { await db.end(); }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  test("without a master secret it still migrates and says query_sql is unavailable", () => {
    const r = migrate(names.none, { TOKEN_ENC_KEY: undefined, SUPABASE_SECRET_KEY: undefined, SUPABASE_SERVICE_ROLE_KEY: undefined });
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /query_sql unavailable/);
  });

  test("skips quietly with no database URL, and on Vercel preview builds", () => {
    const none = spawnSync(process.execPath, [path.join(REPO, "scripts/migrate.mjs")], {
      cwd: REPO, encoding: "utf8", env: { ...process.env, POSTGRES_URL: "", POSTGRES_URL_NON_POOLING: "", DATABASE_URL: "" },
    });
    assert.equal(none.status, 0);
    assert.match(none.stdout, /skipping/);
    const preview = migrate(names.none, { VERCEL_ENV: "preview" });
    assert.equal(preview.code, 0);
    assert.match(preview.out, /Preview build; skipping/);
  });

  test("prefers POSTGRES_URL_NON_POOLING over POSTGRES_URL", () => {
    const r = spawnSync(process.execPath, [path.join(REPO, "scripts/migrate.mjs")], {
      cwd: REPO, encoding: "utf8",
      env: { ...process.env, POSTGRES_URL: "postgres://nobody@127.0.0.1:1/none", POSTGRES_URL_NON_POOLING: withDb(names.fresh) },
    });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /up to date/);
  });
});
