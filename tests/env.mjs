// Test environment defaults, shared by scripts/test.mjs (runner + migrations) and the test helpers.
// POSTGRES_URL is deliberately NOT defaulted: DB tests must be pointed at a database on purpose.
export const TEST_ENV = {
  TOKEN_ENC_KEY: "0000000000000000000000000000000000000000000000000000000000000000",
  NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "x",
  OWNER_EMAILS: "dev@localhost",
  MCP_TOKEN: "testtoken",
  BASE_URL: "http://localhost:3000",
  PGSSL: "disable",
};

export function applyTestEnv(env = process.env) {
  for (const [k, v] of Object.entries(TEST_ENV)) env[k] ??= v;
  // The tests must never rely on the dev sign-in bypass.
  delete env.DEV_OWNER_BYPASS;
  // Never act like a Vercel preview build (the migrator skips those).
  delete env.VERCEL_ENV;
  return env;
}
