function req(name: string, ...alts: string[]): string {
  for (const n of [name, ...alts]) if (process.env[n]) return process.env[n]!;
  throw new Error(`Missing env var ${name}`);
}

export const env = {
  get baseUrl() {
    if (process.env.BASE_URL) return process.env.BASE_URL.replace(/\/$/, "");
    if (process.env.VERCEL_PROJECT_PRODUCTION_URL) return `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`;
    return "http://localhost:3000";
  },
  get databaseUrl() { return req("POSTGRES_URL", "DATABASE_URL"); },
  get supabaseUrl() { return req("NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_URL").replace(/\/$/, ""); },
  get supabaseKey() { return req("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "SUPABASE_PUBLISHABLE_KEY"); },
  get ownerEmails(): string[] {
    return (process.env.OWNER_EMAILS ?? "").split(/[,\s]+/).map((e) => e.trim().toLowerCase()).filter(Boolean);
  },
  get cronSecret() { return process.env.CRON_SECRET; },
  get mcpToken() { return process.env.MCP_TOKEN; },
};

/** Which required settings are missing (for the setup checklist). Provider keys are entered in the app. */
export function missingEnv(): string[] {
  const checks: [string, string[]][] = [
    ["POSTGRES_URL", ["POSTGRES_URL", "DATABASE_URL"]],
    ["NEXT_PUBLIC_SUPABASE_URL", ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_URL"]],
    ["NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", ["NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "SUPABASE_PUBLISHABLE_KEY"]],
    ["SUPABASE_SECRET_KEY", ["TOKEN_ENC_KEY", "SUPABASE_SECRET_KEY", "SUPABASE_SERVICE_ROLE_KEY"]],
    ["OWNER_EMAILS", ["OWNER_EMAILS"]],
  ];
  return checks.filter(([, names]) => !names.some((n) => process.env[n])).map(([k]) => k);
}
