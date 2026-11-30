// Test environment defaults, shared by scripts/test.mjs and the test helpers.
export const TEST_ENV = {
  OWNER_PASSPHRASE: "test-passphrase-0000000000000000",
  BASE_URL: "http://localhost:3000",
};

export function applyTestEnv(env = process.env) {
  for (const [k, v] of Object.entries(TEST_ENV)) env[k] ??= v;
  delete env.DEV_AUTH_BYPASS;
  return env;
}
