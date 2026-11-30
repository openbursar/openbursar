// Test runner: `npm test` (everything), `npm run test:unit` (no database), `npm run test:db` (database + MCP).
// Applies test env defaults, runs the migrations for DB suites, then runs node:test (via tsx) one file at a time
// (the DB suites share one database, so they must not run in parallel).
import { spawnSync } from "node:child_process";
import { applyTestEnv } from "../tests/env.mjs";

const suite = process.argv[2] ?? "all";
const globs = {
  unit: ["tests/unit/**/*.test.ts"],
  db: ["tests/db/**/*.test.ts", "tests/mcp/**/*.test.ts"],
  all: ["tests/**/*.test.ts"],
}[suite];
if (!globs) {
  console.error(`Unknown suite "${suite}" (use unit, db or all)`);
  process.exit(2);
}
const env = applyTestEnv({ ...process.env });
const run = (args) => spawnSync(process.execPath, args, { stdio: "inherit", env });

if (suite !== "unit") {
  if (!env.POSTGRES_URL && !env.DATABASE_URL) {
    console.error(
      "DB tests need POSTGRES_URL, e.g.\n  POSTGRES_URL=postgres://postgres@localhost:5432/openbursar_test npm test\n" +
        "(or run `npm run test:unit` for the tests that need no database).",
    );
    process.exit(2);
  }
  env.POSTGRES_URL ??= env.DATABASE_URL;
  const m = run(["scripts/migrate.mjs"]);
  if (m.status !== 0) process.exit(m.status ?? 1);
}

const t = run(["--import", "tsx", "--test", "--experimental-test-module-mocks", "--test-reporter=spec", "--test-concurrency=1", ...process.argv.slice(3), ...globs]);
process.exit(t.status ?? 1);
