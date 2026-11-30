import { tryGetEnv } from "./db";

/** Read a var/secret (Worker binding first, then process.env which nodejs_compat also fills from them). */
export function envVar(name: string): string | undefined {
  const e = tryGetEnv() as unknown as Record<string, unknown> | undefined;
  const v = e?.[name];
  return typeof v === "string" && v ? v : process.env[name] || undefined;
}

/** Required settings that are missing (for the setup checklist). Provider keys are entered in the app. */
export function missingEnv(): string[] {
  return ["OWNER_PASSPHRASE"].filter((k) => !envVar(k));
}

/** Compatibility accessors used by older call sites. */
export const env = {
  get baseUrl() { return (envVar("BASE_URL") ?? "").replace(/\/$/, ""); },
  get mcpToken() { return envVar("MCP_TOKEN"); },
};
