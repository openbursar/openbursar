// Environment parsing for the Node entry (src/node.ts). Pure: it takes the environment and a file reader, throws
// ConfigError with a message meant for the operator's terminal, and touches nothing else (the data-directory check is
// separate because it does I/O).
import { accessSync, constants, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";

export class ConfigError extends Error {}

export const MIN_PASSPHRASE = 12;
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
/** Optional pass-through settings (copied into the Worker env when set). */
const PASSTHROUGH = ["RESET_OWNER", "MCP_TOKEN", "PLAID_CLIENT_ID", "PLAID_SECRET", "PLAID_ENV", "PLAID_REDIRECT_URI", "PLAID_COUNTRY_CODES", "PLAID_LANGUAGE"] as const;

export interface NodeConfig {
  port: number;
  host: string;
  dbPath: string;
  /** Normalised origin, no trailing slash or path. */
  baseUrl: string;
  passphrase: string;
  passthrough: Record<string, string>;
}

/** The provider throws unless the resource URL is https or loopback http, so refuse anything else up front. */
export function parseBaseUrl(raw: string): string {
  let u: URL;
  try { u = new URL(raw); } catch { throw new ConfigError(`BASE_URL "${raw}" is not a valid URL. Use the public address, e.g. https://money.example.com.`); }
  const loopback = u.protocol === "http:" && LOOPBACK.has(u.hostname);
  if (u.protocol !== "https:" && !loopback) {
    throw new ConfigError(`BASE_URL "${raw}" must be https:// (plain http is only allowed for localhost, 127.0.0.1 or [::1]). Put a TLS reverse proxy in front, or use a localhost address.`);
  }
  if ((u.pathname !== "/" && u.pathname !== "") || u.search || u.hash) {
    throw new ConfigError(`BASE_URL "${raw}" must be an origin only (scheme, host, optional port), with no path.`);
  }
  return u.origin;
}

export function loadNodeConfig(env: Record<string, string | undefined>, readFile: (p: string) => string = (p) => readFileSync(p, "utf8")): NodeConfig {
  const portRaw = env.PORT ?? "3000";
  const port = Number(portRaw);
  if (!/^\d+$/.test(portRaw) || port < 1 || port > 65535) throw new ConfigError(`PORT "${portRaw}" is not a valid port number.`);

  let passphrase = env.OWNER_PASSPHRASE;
  const file = env.OWNER_PASSPHRASE_FILE;
  if (passphrase && file) throw new ConfigError("Set only one of OWNER_PASSPHRASE and OWNER_PASSPHRASE_FILE.");
  if (file) {
    try { passphrase = readFile(file).replace(/\r?\n$/, ""); }
    catch (e) { throw new ConfigError(`OWNER_PASSPHRASE_FILE "${file}" could not be read: ${(e as Error).message}`); }
  }
  if (!passphrase) throw new ConfigError("OWNER_PASSPHRASE (or OWNER_PASSPHRASE_FILE) is required.");
  if (passphrase.length < MIN_PASSPHRASE) throw new ConfigError(`The owner passphrase must be at least ${MIN_PASSPHRASE} characters.`);

  const baseUrl = parseBaseUrl(env.BASE_URL || `http://localhost:${port}`);
  const passthrough: Record<string, string> = {};
  for (const k of PASSTHROUGH) if (env[k]) passthrough[k] = env[k]!;
  return { port, host: env.HOST || "0.0.0.0", dbPath: env.OB_DB_PATH || "/data/openbursar.db", baseUrl, passphrase, passthrough };
}

/** Creates the database directory if needed and checks it is writable; the error names the uid the process runs as. */
export function ensureDataDir(dbPath: string): void {
  const dir = dirname(dbPath);
  const who = typeof process.getuid === "function" ? `uid ${process.getuid()}, gid ${process.getgid?.()}` : "this user";
  try {
    mkdirSync(dir, { recursive: true });
    accessSync(dir, constants.W_OK | constants.X_OK);
  } catch (e) {
    throw new ConfigError(`The data directory ${dir} is not writable by ${who} (${(e as NodeJS.ErrnoException).code ?? (e as Error).message}). Mount a volume there that this user can write, or set OB_DB_PATH.`);
  }
}
