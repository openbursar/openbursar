// Node entry (Docker / any host with Node >= 22.5): the same Worker code as src/worker.ts, served over node:http.
//   open the database (node:sqlite) -> migrate -> env { DB, OAUTH_KV: SqlKv, secrets } -> bindEnv -> serve
// Bundled by scripts/build-server.mjs to dist/server.mjs (with `cloudflare:workers` aliased to a stub), run from the
// directory that holds dist/, public/ and migrations/.
//
// BASE_URL is authoritative: every request's origin is rewritten to it, so the passkey rpID, the OAuth issuer and the
// same-origin check ignore the Host header (and the per-origin OAuthProvider cache in src/app.ts cannot grow from
// attacker-chosen hosts). Configuration is parsed and validated by lib/runtime/node-config.ts; A2 adds the scheduler and backup.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createReadStream, statSync } from "node:fs";
import { dirname, extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { Readable } from "node:stream";
import { bindEnv, type Env, type ExecutionContext } from "../lib/db";
import { buildServer } from "../lib/mcp";
import { registerPlugins } from "../lib/plugin/registry";
import { pluginModules } from "../plugins/.registry";
import { ensureDataDir, loadNodeConfig } from "../lib/runtime/node-config";
import { migrate } from "../lib/runtime/migrate";
import { openNodeSqlite } from "../lib/runtime/node-sqlite";
import { SqlKv } from "../lib/runtime/sql-kv";
import { createScheduler, runBackupCommand } from "../lib/runtime/scheduler";
import { runMcpStdio } from "./mcp-stdio";
import { createWaitUntil } from "../lib/runtime/wait-until";
import { runScheduledSync } from "../lib/sync";
import { createWorker } from "./app";
import { SECURITY_HEADERS } from "./security-headers";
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
  if (file === join(dir, "_headers") || file === join(dir, "_redirects")) return undefined;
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
  registerPlugins(pluginModules);
  const cfg = loadNodeConfig(process.env);
  const { port, dbPath, baseUrl, passphrase } = cfg;
  const origin = baseUrl;
  const publicDir = resolve(root, "public");

  ensureDataDir(dbPath);
  const DB = openNodeSqlite(dbPath);
  const applied = await migrate(DB, resolve(root, "migrations"));
  if (applied.length) console.log(`migrations applied: ${applied.join(", ")}`);

  const env = { DB, OAUTH_KV: new SqlKv(DB), OWNER_PASSPHRASE: passphrase, BASE_URL: baseUrl, ...cfg.passthrough } as unknown as Env;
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
        const pathname = new URL(req.url, "http://x").pathname;
        const f = staticFile(publicDir, pathname);
        if (f) {
          const immutable = /^\/fonts\/[^/]+-\d+(?:\.\d+)*\.woff2$/.test(pathname);
          res.writeHead(200, {
            ...SECURITY_HEADERS,
            "content-security-policy": "frame-ancestors 'none'",
            "content-type": MIME[extname(f.file).toLowerCase()] ?? "application/octet-stream",
            "content-length": f.size,
            "cache-control": immutable ? "public, max-age=31536000, immutable" : "public, max-age=300",
          });
          if (head) res.end(); else createReadStream(f.file).on("error", () => res.destroy()).pipe(res);
          return;
        }
      }
      await send(res, await worker.fetch(toRequest(req, origin), env as never, bg.ctx), head);
    } catch (e) {
      console.error("request failed:", e);
      if (!res.headersSent) res.writeHead(500, { ...SECURITY_HEADERS, "content-security-policy": "frame-ancestors 'none'", "content-type": "text/plain" });
      res.end("Internal error");
    }
  });
  await new Promise<void>((ok, fail) => { server.once("error", fail); server.listen(port, cfg.host, ok); });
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
    DB.close();
    process.exit(0);
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}

if (process.argv[2] === "mcp") runMcpStdio(process.env).catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
else if (process.argv[2] === "backup") process.exit(runBackupCommand(process.argv.slice(3)));
else main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
