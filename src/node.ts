// Node entry (Docker / any host with Node >= 22.5): the same Worker code as src/worker.ts, served over node:http.
//   open the database (node:sqlite) -> migrate -> env { DB, OAUTH_KV: SqlKv, secrets } -> bindEnv -> serve
// Bundled by scripts/build-server.mjs to dist/server.mjs (with `cloudflare:workers` aliased to a stub), run from the
// directory that holds dist/, public/ and migrations/.
//
// BASE_URL is authoritative: every request's origin is rewritten to it, so the passkey rpID, the OAuth issuer and the
// same-origin check ignore the Host header (and the per-origin OAuthProvider cache in src/app.ts cannot grow from
// attacker-chosen hosts). A1b adds validation and hardening of the configuration; A2 adds the scheduler and backup.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createReadStream, mkdirSync, statSync } from "node:fs";
import { dirname, extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { Readable } from "node:stream";
import { bindEnv, type Env, type ExecutionContext } from "../lib/db";
import { buildServer } from "../lib/mcp";
import { migrate } from "../lib/runtime/migrate";
import { openNodeSqlite } from "../lib/runtime/node-sqlite";
import { SqlKv } from "../lib/runtime/sql-kv";
import { createScheduler, runBackupCommand } from "../lib/runtime/scheduler";
import { createWaitUntil } from "../lib/runtime/wait-until";
import { runScheduledSync } from "../lib/sync";
import { createWorker } from "./app";
import { web } from "./web/app";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const MIME: Record<string, string> = {
  ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8", ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml",
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif",
  ".ico": "image/x-icon", ".txt": "text/plain; charset=utf-8", ".map": "application/json; charset=utf-8",
  ".woff": "font/woff", ".woff2": "font/woff2", ".webmanifest": "application/manifest+json",
};

/** A file under `dir` for a URL path, or undefined (missing, a directory, or a path escaping `dir`). */
function staticFile(dir: string, urlPath: string): { file: string; size: number } | undefined {
  let rel: string;
  try { rel = decodeURIComponent(urlPath); } catch { return undefined; }
  if (rel.includes("\0")) return undefined;
  const file = normalize(join(dir, rel));
  if (!file.startsWith(dir + sep)) return undefined;
  try {
    const st = statSync(file);
    return st.isFile() ? { file, size: st.size } : undefined;
  } catch { return undefined; }
}

function toRequest(req: IncomingMessage, origin: string): Request {
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (v === undefined) continue;
    if (Array.isArray(v)) for (const x of v) headers.append(k, x); else headers.set(k, v);
  }
  const method = req.method ?? "GET";
  const init: RequestInit & { duplex?: "half" } = { method, headers };
  if (method !== "GET" && method !== "HEAD") { init.body = Readable.toWeb(req) as ReadableStream; init.duplex = "half"; }
  return new Request(new URL(req.url ?? "/", origin), init);
}

async function send(res: ServerResponse, r: Response, head: boolean) {
  const headers: Record<string, string | string[]> = {};
  r.headers.forEach((v, k) => { if (k !== "set-cookie") headers[k] = v; });
  const cookies = r.headers.getSetCookie();
  if (cookies.length) headers["set-cookie"] = cookies;
  res.writeHead(r.status, headers);
  if (head || !r.body) { res.end(); return; }
  const body = Readable.fromWeb(r.body as never);
  res.on("close", () => body.destroy());
  await new Promise<void>((done) => { body.on("error", () => { res.destroy(); done(); }); body.on("end", done); body.on("close", done); body.pipe(res); });
}

async function main() {
  const port = Number(process.env.PORT ?? 3000);
  const dbPath = process.env.OB_DB_PATH ?? "/data/openbursar.db";
  const baseUrl = process.env.BASE_URL ?? `http://localhost:${port}`;
  const passphrase = process.env.OWNER_PASSPHRASE;
  if (!passphrase) { console.error("OWNER_PASSPHRASE is required."); process.exit(1); }
  const origin = new URL(baseUrl).origin;
  const publicDir = resolve(root, "public");

  mkdirSync(dirname(dbPath), { recursive: true });
  const DB = openNodeSqlite(dbPath);
  const applied = await migrate(DB, resolve(root, "migrations"));
  if (applied.length) console.log(`migrations applied: ${applied.join(", ")}`);

  const env = {
    DB, OAUTH_KV: new SqlKv(DB), OWNER_PASSPHRASE: passphrase, BASE_URL: baseUrl,
    ...Object.fromEntries(["RESET_OWNER", "MCP_TOKEN", "PLAID_CLIENT_ID", "PLAID_SECRET", "PLAID_ENV", "PLAID_REDIRECT_URI", "PLAID_COUNTRY_CODES", "PLAID_LANGUAGE"]
      .filter((k) => process.env[k]).map((k) => [k, process.env[k]!])),
  } as unknown as Env;
  bindEnv(env);

  const worker = createWorker({
    web, buildServer,
    runScheduledSync: (e, c) => runScheduledSync(e as unknown as Env, c as unknown as ExecutionContext),
  });
  const bg = createWaitUntil();

  const server: Server = createServer(async (req, res) => {
    try {
      const head = req.method === "HEAD";
      if ((req.method === "GET" || head) && req.url) {
        const f = staticFile(publicDir, new URL(req.url, "http://x").pathname);
        if (f) {
          res.writeHead(200, { "content-type": MIME[extname(f.file).toLowerCase()] ?? "application/octet-stream", "content-length": f.size, "cache-control": "public, max-age=300" });
          if (head) res.end(); else createReadStream(f.file).on("error", () => res.destroy()).pipe(res);
          return;
        }
      }
      await send(res, await worker.fetch(toRequest(req, origin), env as never, bg.ctx), head);
    } catch (e) {
      console.error("request failed:", e);
      if (!res.headersSent) res.writeHead(500, { "content-type": "text/plain" });
      res.end("Internal error");
    }
  });
  await new Promise<void>((ok, fail) => { server.once("error", fail); server.listen(port, process.env.HOST ?? "0.0.0.0", ok); });
  console.log(`openbursar listening on :${(server.address() as { port: number }).port} (${baseUrl})`);

  const scheduler = createScheduler({ env, bg });
  scheduler.start();

  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    server.close();
    server.closeIdleConnections();
    scheduler.stop();
    await bg.drain();
    DB.raw.close();
    process.exit(0);
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}

if (process.argv[2] === "backup") process.exit(runBackupCommand(process.argv.slice(3)));
else main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
