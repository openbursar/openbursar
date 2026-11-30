function req(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing env var ${name}`);
  return v;
}

export const env = {
  get baseUrl() {
    if (process.env.BASE_URL) return process.env.BASE_URL.replace(/\/$/, "");
    if (process.env.VERCEL_PROJECT_PRODUCTION_URL) return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`;
    return "http://localhost:3000";
  },
  get databaseUrl() { return req("DATABASE_URL"); },
  get databaseUrlReadonly() { return req("DATABASE_URL_READONLY"); },
  get plaidClientId() { return req("PLAID_CLIENT_ID"); },
  get plaidSecret() { return req("PLAID_SECRET"); },
  get plaidEnv() { return (process.env.PLAID_ENV ?? "sandbox") as "sandbox" | "production"; },
  get tokenEncKey() { return req("TOKEN_ENC_KEY"); },
  get adminPassword() { return req("ADMIN_PASSWORD"); },
  get cronSecret() { return process.env.CRON_SECRET; },
  get mcpToken() { return process.env.MCP_TOKEN; },
};
