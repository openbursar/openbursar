// Shared setup for the D1-backed suites (tests/db). Import this FIRST in a test file.
//
// Why wrangler's getPlatformProxy (Miniflare + workerd) and not better-sqlite3: it is the same D1 engine and the same
// D1 binding API the Worker uses (prepare/bind/batch semantics, json_each, UPSERT, window functions, the authorizer),
// so a green suite means the SQL runs on workerd. better-sqlite3 would need a hand-written D1 shim and a native build.
// OB_TEST_DB=node runs the same suites against the node:sqlite adapter (lib/runtime/node-sqlite.ts + sql-kv.ts) instead.
// Cost: ~1 s startup per test file. The binding is wrapped to enforce D1's 100-bound-parameters-per-statement limit,
// which local workerd does not enforce but production D1 does.
import { applyTestEnv } from "../env.mjs";
applyTestEnv();

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getPlatformProxy } from "wrangler";
import { openNodeSqlite, type NodeSqliteDb } from "../../lib/runtime/node-sqlite";
import { SqlKv } from "../../lib/runtime/sql-kv";
import { migrate } from "../../lib/runtime/migrate";
import type { D1Database, D1PreparedStatement, KVNamespace } from "@cloudflare/workers-types";
import { all, bindEnv, exec, raw as sqlRaw, sql, type Env } from "../../lib/db";
import { demoProvider } from "../../lib/providers/demo";
import { createConnection, syncAll } from "../../lib/sync";
import { localDate } from "../../lib/settings";

const MAX_PARAMS = 100;

export const useNode = () => process.env.OB_TEST_DB === "node";

function limitParams<D extends object>(db: D): D {
  const d = db as unknown as D1Database;
  return new Proxy(d, {
    get(target, prop) {
      if (prop === "prepare") {
        return (q: string) => {
          const st = target.prepare(q);
          return new Proxy(st, {
            get(t, p) {
              if (p === "bind") {
                return (...args: unknown[]) => {
                  if (args.length > MAX_PARAMS) throw new Error(`D1 limit: ${args.length} bound parameters (max ${MAX_PARAMS}) in: ${q.slice(0, 80)}`);
                  return (t as unknown as { bind: (...a: unknown[]) => D1PreparedStatement }).bind(...args);
                };
              }
              const v = (t as unknown as Record<string | symbol, unknown>)[p];
              return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(t) : v;
            },
          });
        };
      }
      const v = (target as unknown as Record<string | symbol, unknown>)[prop];
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  }) as unknown as D;
}

/** Split a migration file into statements (comments stripped; none of ours has ';' inside a string). */
export function migrationStatements(file: string): string[] {
  return readFileSync(file, "utf8").replace(/--.*$/gm, "").split(/;\s*(?:\n|$)/).map((s) => s.trim()).filter(Boolean);
}
export const migrationFiles = () => readdirSync("migrations").filter((f) => f.endsWith(".sql")).sort().map((f) => join("migrations", f));

let proxy: Awaited<ReturnType<typeof getPlatformProxy>> | undefined;
let rawDb: D1Database;
let nodeDb: NodeSqliteDb | undefined;

/** Start an in-memory local D1 (or node:sqlite with OB_TEST_DB=node), apply every migration, bind it as the app's Env. Call in `before()`. */
export async function startDb() {
  if (useNode()) {
    nodeDb = openNodeSqlite(":memory:");
    await migrate(nodeDb);
    bindEnv({ DB: limitParams(nodeDb), OAUTH_KV: new SqlKv(nodeDb), OWNER_PASSPHRASE: process.env.OWNER_PASSPHRASE! } satisfies Env);
    return;
  }
  proxy = await getPlatformProxy({ configPath: "wrangler.jsonc", persist: false });
  rawDb = (proxy.env as unknown as { DB: D1Database }).DB;
  for (const f of migrationFiles()) for (const stmt of migrationStatements(f)) await rawDb.prepare(stmt).run();
  bindEnv({ DB: limitParams(rawDb), OAUTH_KV: (proxy.env as unknown as { OAUTH_KV: KVNamespace }).OAUTH_KV, OWNER_PASSPHRASE: process.env.OWNER_PASSPHRASE! } satisfies Env);
}

export async function closeDb() {
  nodeDb?.close();
  nodeDb = undefined;
  await proxy?.dispose();
  proxy = undefined;
}

/** Tagged-template shorthand: `await T`select ...`` returns rows. */
export const T = (s: TemplateStringsArray, ...v: unknown[]) => all(sql(s, ...v));
/** Tagged-template write: returns rows changed. */
export const W = (s: TemplateStringsArray, ...v: unknown[]) => exec(sql(s, ...v));

/** Empty every data table (keeps the schema and the seeded saved queries' table). */
export async function resetData() {
  for (const t of ["fin_sync_runs", "fin_recurring_streams", "fin_investment_transactions", "fin_holding_snapshots", "fin_securities", "fin_transactions",
    "fin_balance_snapshots", "fin_accounts", "fin_connections", "fin_settings", "fin_rules", "fin_passkeys", "fin_owner"]) {
    await W`delete from ${sqlRaw(t)}`;
  }
}

export const today = () => localDate("UTC");

/** Create a Demo connection and run its first sync (via syncAll, so a sync_runs row is written). */
export async function seedDemo() {
  const id = await createConnection("demo", await demoProvider.complete({ config: {}, today: today(), baseUrl: "" }, {}));
  const results = await syncAll("connect", { connectionId: id });
  return { id, results };
}

/** Row count of a fin table (name without the fin_ prefix). */
export async function count(table: string, where = "true"): Promise<number> {
  const [r] = await T`select count(*) as n from ${sqlRaw("fin_" + table)} where ${sqlRaw(where)}`;
  return Number(r.n);
}

/** YYYY-MM-DD, n days before today (UTC). The Demo history is relative to today, so tests must be too. */
export const daysAgo = (n: number) => localDate("UTC", -n);
