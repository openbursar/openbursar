// Test runner: `npm test` (everything), `npm run test:unit` (no database), `npm run test:db` (local D1).
// Runs node:test (via tsx) one file at a time. The DB suites each start their own in-memory D1 (wrangler's
// getPlatformProxy), apply migrations/*.sql, and need no network or external database.
import { spawnSync } from "node:child_process";
import { applyTestEnv } from "../tests/env.mjs";

const suite = process.argv[2] ?? "all";
const globs = {
  unit: ["tests/unit/**/*.test.ts"],
  db: ["tests/db/**/*.test.ts"],
  all: ["tests/**/*.test.ts"],
  // The data layer + the adapter contract suite on the node:sqlite adapter (no Cloudflare runtime for the app's own DB).
  node: ["tests/db/**/*.test.ts"],
  // The built Node server (dist/server.mjs) over real HTTP; the test builds the bundle itself.
  server: ["tests/server/**/*.test.ts"],
}[suite];
if (!globs) {
  console.error(`Unknown suite "${suite}" (use unit, db, node, server or all)`);
  process.exit(2);
}
const env = applyTestEnv({ ...process.env });
if (suite === "node") env.OB_TEST_DB = "node";
const t = spawnSync(process.execPath, ["--import", "tsx", "--test", "--experimental-test-module-mocks", "--test-reporter=spec", "--test-concurrency=1", ...process.argv.slice(3), ...globs], { stdio: "inherit", env });
process.exit(t.status ?? 1);
