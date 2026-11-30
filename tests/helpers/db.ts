// Shared setup for the DB-backed suites (tests/db, tests/mcp). Import this FIRST in a test file:
// it applies the test env defaults before any lib/* module reads process.env.
import { applyTestEnv } from "../env.mjs";
applyTestEnv();

import { db } from "../../lib/db";
import { demoProvider } from "../../lib/providers/demo";
import { createConnection, syncAll } from "../../lib/sync";
import { localDate } from "../../lib/settings";

/** The tests TRUNCATE the fin schema, so refuse to run against anything that does not look like a test database. */
export function assertTestDatabase() {
  const url = process.env.POSTGRES_URL ?? process.env.DATABASE_URL;
  if (!url) throw new Error("DB tests need POSTGRES_URL (see README > Testing).");
  const name = decodeURIComponent(new URL(url).pathname.slice(1));
  if (!/test/i.test(name) && process.env.OB_TEST_ALLOW_ANY_DB !== "1") {
    throw new Error(`Refusing to wipe database "${name}": the name must contain "test" (or set OB_TEST_ALLOW_ANY_DB=1).`);
  }
}

/** Empty every data table (keeps fin.schema_migrations and the schema itself). */
export async function resetData() {
  assertTestDatabase();
  await db()`truncate fin.settings, fin.members, fin.connections, fin.securities, fin.sync_runs restart identity cascade`;
}

/** Close the connection pools so the test process can exit. */
export async function closeDb() {
  await db().end({ timeout: 2 });
  const ro = (globalThis as unknown as { _ro?: { end: (o?: { timeout: number }) => Promise<void> } })._ro;
  if (ro) await ro.end({ timeout: 2 });
}

export const today = () => localDate("UTC");

/** Create a Demo connection and run its first sync (via syncAll, so a sync_runs row is written). */
export async function seedDemo() {
  const id = await createConnection("demo", await demoProvider.complete({ config: {}, today: today(), baseUrl: "" }, {}));
  const results = await syncAll("connect", { connectionId: id });
  return { id, results };
}

/** Row count of a fin table. */
export async function count(table: string, where = "true"): Promise<number> {
  const [r] = await db().unsafe(`select count(*)::int as n from fin.${table} where ${where}`);
  return Number(r.n);
}

/** YYYY-MM-DD, n days before today (UTC). The Demo history is relative to today, so tests must be too. */
export const daysAgo = (n: number) => localDate("UTC", -n);
