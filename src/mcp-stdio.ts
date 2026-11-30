// `node server.mjs mcp`: the same buildServer() tools over the MCP stdio transport, against the local database.
// For Claude Desktop / Claude Code `command` configs; no public HTTPS, no OAuth. It never starts the HTTP server or
// the scheduler, and it may run alongside the HTTP server (WAL + busy_timeout on the shared database file).
//
// stdout carries ONLY JSON-RPC: console.log/info/debug are redirected to stderr before anything else runs, and the
// node:sqlite experimental warning already goes to stderr.
// Config: OB_DB_PATH (default /data/openbursar.db). BASE_URL is not needed. OWNER_PASSPHRASE (or _FILE) is optional:
// all read tools work without it; `refresh` (which decrypts provider secrets) works only when it is set, otherwise
// it returns a clear "unavailable" error.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { bindEnv, type Env } from "../lib/db";
import { buildServer } from "../lib/mcp";
import { ConfigError, ensureDataDir, MIN_PASSPHRASE } from "../lib/runtime/node-config";
import { migrate } from "../lib/runtime/migrate";
import { openNodeSqlite } from "../lib/runtime/node-sqlite";
import { SqlKv } from "../lib/runtime/sql-kv";

export async function runMcpStdio(procEnv: Record<string, string | undefined>): Promise<void> {
  console.log = console.info = console.debug = (...a: unknown[]) => console.error(...a);

  let passphrase = procEnv.OWNER_PASSPHRASE;
  const file = procEnv.OWNER_PASSPHRASE_FILE;
  if (passphrase && file) throw new ConfigError("Set only one of OWNER_PASSPHRASE and OWNER_PASSPHRASE_FILE.");
  if (file) {
    try { passphrase = readFileSync(file, "utf8").replace(/\r?\n$/, ""); }
    catch (e) { throw new ConfigError(`OWNER_PASSPHRASE_FILE "${file}" could not be read: ${(e as Error).message}`); }
  }
  if (passphrase && passphrase.length < MIN_PASSPHRASE) throw new ConfigError(`The owner passphrase must be at least ${MIN_PASSPHRASE} characters.`);

  const dbPath = procEnv.OB_DB_PATH || "/data/openbursar.db";
  ensureDataDir(dbPath);
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const DB = openNodeSqlite(dbPath);
  const applied = await migrate(DB, resolve(root, "migrations"));
  if (applied.length) console.error(`migrations applied: ${applied.join(", ")}`);

  bindEnv({ DB, OAUTH_KV: new SqlKv(DB), OWNER_PASSPHRASE: passphrase ?? "", BASE_URL: procEnv.BASE_URL ?? "http://localhost" } as unknown as Env);
  const server = await buildServer({ refresh: !!passphrase });
  const transport = new StdioServerTransport();
  let closed = false;
  const stop = () => { if (closed) return; closed = true; try { DB.close(); } catch { /* already closed */ } process.exit(0); };
  transport.onclose = stop;
  process.stdin.on("end", stop);
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  await server.connect(transport);
  console.error(`openbursar mcp (stdio) ready: ${dbPath}${passphrase ? "" : " (refresh disabled: no OWNER_PASSPHRASE)"}`);
}
