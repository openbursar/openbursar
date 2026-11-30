// A1b: configuration and hardening of the built Node server (dist/server.mjs), each case on a fresh process, temp
// database and port: BASE_URL validation, Host-header independence, OWNER_PASSPHRASE_FILE, static content types,
// unwritable data directory, and session-cookie attributes for http://localhost vs https.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { VirtualAuthenticator } from "../helpers/virtual-authenticator";

const root = path.resolve(import.meta.dirname, "../..");
const PASSPHRASE = "config-test-passphrase-0123456789";

const freePort = () => new Promise<number>((res, rej) => {
  const s = createServer();
  s.once("error", rej);
  s.listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => res(p)); });
});

const tmp: string[] = [];
const children: ChildProcess[] = [];
const mkTmp = () => { const d = mkdtempSync(path.join(tmpdir(), "ob-config-")); tmp.push(d); return d; };

type Booted = { child: ChildProcess; port: number; dir: string; log: () => string };
/** Starts dist/server.mjs and waits until it listens (or fails the test with its output if it exits first). */
async function boot(env: Record<string, string>, opts: { port?: number; dir?: string } = {}): Promise<Booted> {
  const dir = opts.dir ?? mkTmp();
  const port = opts.port ?? await freePort();
  let log = "";
  const child = spawn(process.execPath, [path.join(root, "dist/server.mjs")], {
    cwd: dir, stdio: ["ignore", "pipe", "pipe"],
    env: { PATH: process.env.PATH, PORT: String(port), OB_DB_PATH: path.join(dir, "data", "openbursar.db"), HOST: "127.0.0.1", OB_SYNC: "off", ...env },
  });
  children.push(child);
  child.stdout!.on("data", (d) => { log += d; });
  child.stderr!.on("data", (d) => { log += d; });
  const deadline = Date.now() + 20_000;
  while (!/listening on/.test(log)) {
    if (child.exitCode !== null) throw new Error("server exited early:\n" + log);
    if (Date.now() > deadline) throw new Error("server did not start:\n" + log);
    await new Promise((r) => setTimeout(r, 50));
  }
  return { child, port, dir, log: () => log };
}

/** Runs the server expecting it to exit by itself; returns exit code and combined output. */
function bootFails(env: Record<string, string>, dir = mkTmp()): { status: number | null; out: string } {
  const r = spawnSync(process.execPath, [path.join(root, "dist/server.mjs")], {
    cwd: dir, encoding: "utf8", timeout: 20_000,
    env: { PATH: process.env.PATH, HOST: "127.0.0.1", PORT: "3999", OB_DB_PATH: path.join(dir, "data", "openbursar.db"), ...env },
  });
  return { status: r.status, out: (r.stdout ?? "") + (r.stderr ?? "") };
}

/** Raw HTTP so the Host header can be chosen freely (fetch forbids overriding it). */
const rawGet = (port: number, p: string, headers: Record<string, string> = {}) => new Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }>((res, rej) => {
  const r = request({ host: "127.0.0.1", port, path: p, method: "GET", headers }, (m) => {
    let b = ""; m.setEncoding("utf8"); m.on("data", (d) => { b += d; }); m.on("end", () => res({ status: m.statusCode!, headers: m.headers, body: b }));
  });
  r.on("error", rej); r.end();
});

/** Claims the instance and signs in with a passkey; returns every Set-Cookie header seen. */
async function signIn(port: number, origin: string, rpId: string): Promise<string[]> {
  const authn = new VirtualAuthenticator(origin, rpId);
  const cookies: string[] = [];
  const jar = new Map<string, string>();
  const post = async (p: string, json: unknown) => {
    const headers: Record<string, string> = { "content-type": "application/json", origin };
    if (jar.size) headers.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
    const r = await fetch(`http://127.0.0.1:${port}${p}`, { method: "POST", headers, body: JSON.stringify(json), redirect: "manual" });
    for (const c of r.headers.getSetCookie()) {
      cookies.push(c);
      const [kv] = c.split(";"); const i = kv.indexOf("=");
      if (kv.slice(i + 1) === "") jar.delete(kv.slice(0, i)); else jar.set(kv.slice(0, i), kv.slice(i + 1));
    }
    return { status: r.status, json: await r.json().catch(() => undefined) as any };
  };
  const o = await post("/auth/register/options", { setupCode: PASSPHRASE });
  assert.equal(o.status, 200, JSON.stringify(o.json));
  const v = await post("/auth/register/verify", { label: "t", response: authn.create(o.json) });
  assert.equal(v.status, 200, JSON.stringify(v.json));
  const lo = await post("/auth/login/options", {});
  const lv = await post("/auth/login/verify", { response: authn.get(lo.json) });
  assert.equal(lv.status, 200, JSON.stringify(lv.json));
  return cookies;
}

before(() => {
  const c = spawnSync(process.execPath, ["scripts/build-client.mjs"], { cwd: root, encoding: "utf8" });
  assert.equal(c.status, 0, c.stderr + c.stdout);
  const b = spawnSync(process.execPath, ["scripts/build-server.mjs"], { cwd: root, encoding: "utf8" });
  assert.equal(b.status, 0, b.stderr + b.stdout);
});
after(async () => {
  for (const c of children) if (c.exitCode === null) { c.kill("SIGTERM"); await new Promise((r) => c.once("exit", r)); }
  for (const d of tmp) rmSync(d, { recursive: true, force: true });
});

describe("node server configuration and hardening", () => {
  it("(1) BASE_URL=http://192.168.1.5:3000 exits non-zero with a message naming BASE_URL", () => {
    const r = bootFails({ OWNER_PASSPHRASE: PASSPHRASE, BASE_URL: "http://192.168.1.5:3000" });
    assert.notEqual(r.status, 0);
    assert.notEqual(r.status, null);
    assert.match(r.out, /BASE_URL/);
    assert.match(r.out, /https/);
  });

  it("(1b) other invalid BASE_URL values and a missing passphrase also exit non-zero with a readable message", () => {
    for (const bad of ["not a url", "http://example.com", "https://example.com/app"]) {
      const r = bootFails({ OWNER_PASSPHRASE: PASSPHRASE, BASE_URL: bad });
      assert.notEqual(r.status, 0, bad);
      assert.match(r.out, /BASE_URL/, bad);
    }
    const none = bootFails({ BASE_URL: "http://localhost:3999" });
    assert.notEqual(none.status, 0);
    assert.match(none.out, /OWNER_PASSPHRASE/);
    const short = bootFails({ OWNER_PASSPHRASE: "short", BASE_URL: "http://localhost:3999" });
    assert.notEqual(short.status, 0);
    assert.match(short.out, /at least 12/);
  });

  it("(2) a request with Host: evil.example still yields issuer and endpoints from BASE_URL", async () => {
    const port = await freePort();
    const base = `http://localhost:${port}`;
    const s = await boot({ OWNER_PASSPHRASE: PASSPHRASE, BASE_URL: base }, { port });
    const hostCases: Record<string, string>[] = [{ host: "evil.example" }, { host: "evil.example", "x-forwarded-host": "evil.example", "x-forwarded-proto": "https" }];
    for (const h of hostCases) {
      const r = await rawGet(s.port, "/.well-known/oauth-authorization-server", h);
      assert.equal(r.status, 200, r.body);
      const j = JSON.parse(r.body);
      assert.equal(j.issuer, base);
      assert.equal(j.registration_endpoint, base + "/register");
      assert.ok(!r.body.includes("evil.example"), "no attacker host anywhere in the metadata");
    }
    const rm = await rawGet(s.port, "/.well-known/oauth-protected-resource/api/mcp", { host: "evil.example" });
    assert.equal(JSON.parse(rm.body).resource, base + "/api/mcp");
  });

  it("(3) OWNER_PASSPHRASE_FILE works (trailing newline trimmed) and the file's passphrase is the setup code", async () => {
    const dir = mkTmp();
    const file = path.join(dir, "passphrase");
    writeFileSync(file, PASSPHRASE + "\n");
    const port = await freePort();
    const origin = `http://localhost:${port}`;
    const s = await boot({ OWNER_PASSPHRASE_FILE: file, BASE_URL: origin }, { port, dir });
    const ok = await fetch(`http://127.0.0.1:${s.port}/auth/register/options`, { method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify({ setupCode: PASSPHRASE }) });
    assert.equal(ok.status, 200);
    const bad = await fetch(`http://127.0.0.1:${s.port}/auth/register/options`, { method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify({ setupCode: "wrong-wrong-wrong" }) });
    assert.equal(bad.status, 403);
  });

  it("(3b) an unreadable OWNER_PASSPHRASE_FILE, or both variables set, exits non-zero naming the variable", () => {
    const missing = bootFails({ OWNER_PASSPHRASE_FILE: "/nonexistent/passphrase", BASE_URL: "http://localhost:3999" });
    assert.notEqual(missing.status, 0);
    assert.match(missing.out, /OWNER_PASSPHRASE_FILE/);
    const both = bootFails({ OWNER_PASSPHRASE: PASSPHRASE, OWNER_PASSPHRASE_FILE: "/x", BASE_URL: "http://localhost:3999" });
    assert.notEqual(both.status, 0);
    assert.match(both.out, /only one/);
  });

  it("(4) /assets/app.js and /assets/app.css are served with content types", async () => {
    const port = await freePort();
    const s = await boot({ OWNER_PASSPHRASE: PASSPHRASE, BASE_URL: `http://localhost:${port}` }, { port });
    const js = await fetch(`http://127.0.0.1:${s.port}/assets/app.js`);
    assert.equal(js.status, 200);
    assert.match(js.headers.get("content-type") ?? "", /^text\/javascript/);
    assert.ok((await js.text()).length > 1000);
    const css = await fetch(`http://127.0.0.1:${s.port}/assets/app.css`);
    assert.equal(css.status, 200);
    assert.match(css.headers.get("content-type") ?? "", /^text\/css/);
    const esc = await rawGet(s.port, "/%2e%2e/package.json");
    assert.notEqual(esc.status, 200, "no path traversal out of public/");
  });

  it("(5) an unwritable data directory exits non-zero naming the uid", () => {
    const dir = mkTmp();
    // A regular file where the directory should be: unwritable for every user, root included.
    const blocker = path.join(dir, "blocker");
    writeFileSync(blocker, "x");
    const r = bootFails({ OWNER_PASSPHRASE: PASSPHRASE, BASE_URL: "http://localhost:3999", OB_DB_PATH: path.join(blocker, "data", "openbursar.db") }, dir);
    assert.notEqual(r.status, 0);
    assert.notEqual(r.status, null);
    assert.match(r.out, /not writable/);
    assert.match(r.out, new RegExp(`uid ${process.getuid!()}\\b`));
  });

  it("(6) BASE_URL=http://localhost:<port>: session cookie has no Secure and no __Host-; https: both", async () => {
    const port = await freePort();
    const origin = `http://localhost:${port}`;
    await boot({ OWNER_PASSPHRASE: PASSPHRASE, BASE_URL: origin }, { port });
    const local = await signIn(port, origin, "localhost");
    const sess = local.filter((c) => /ob_session=[^;]/.test(c));
    assert.ok(sess.length > 0, "a session cookie was issued: " + local.join(" | "));
    for (const c of local) {
      assert.ok(!/__Host-/.test(c), c);
      assert.ok(!/;\s*Secure/i.test(c), c);
      assert.match(c, /HttpOnly/);
      assert.match(c, /SameSite=Lax/);
    }

    const port2 = await freePort();
    const httpsOrigin = "https://ob.example.test";
    await boot({ OWNER_PASSPHRASE: PASSPHRASE, BASE_URL: httpsOrigin }, { port: port2 });
    const secure = await signIn(port2, httpsOrigin, "ob.example.test");
    const sess2 = secure.filter((c) => /^__Host-ob_session=[^;]/.test(c));
    assert.ok(sess2.length > 0, "https session cookie is __Host-: " + secure.join(" | "));
    for (const c of secure) {
      assert.match(c, /^__Host-/, c);
      assert.match(c, /;\s*Secure/i, c);
      assert.match(c, /HttpOnly/);
    }
  });
});
