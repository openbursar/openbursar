#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const OUT_DIR = path.join(ROOT, "site/screens");
const PASSPHRASE = "ci-test-passphrase-0000000000";
const CHROMIUM = "/usr/bin/chromium";

const b64u = (b) => Buffer.from(b).toString("base64url");
const unb64u = (s) => Buffer.from(s, "base64url");
const sha = (b) => createHash("sha256").update(b).digest();

function cbor(v) {
  const head = (maj, n) =>
    n < 24
      ? Buffer.from([(maj << 5) | n])
      : n < 256
        ? Buffer.from([(maj << 5) | 24, n])
        : Buffer.from([(maj << 5) | 25, n >> 8, n & 255]);
  if (typeof v === "number") return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (typeof v === "string") {
    const b = Buffer.from(v);
    return Buffer.concat([head(3, b.length), b]);
  }
  if (Buffer.isBuffer(v)) return Buffer.concat([head(2, v.length), v]);
  if (v instanceof Map) {
    return Buffer.concat([head(5, v.size), ...[...v].flatMap(([k, x]) => [cbor(k), cbor(x)])]);
  }
  throw new Error("cbor: unsupported value");
}

class VirtualAuthenticator {
  keys = new Map();
  constructor(origin, rpId) {
    this.origin = origin;
    this.rpId = rpId;
  }
  create(opts) {
    const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const credId = randomBytes(32);
    const jwk = publicKey.export({ format: "jwk" });
    const cose = cbor(
      new Map([
        [1, 2],
        [3, -7],
        [-1, 1],
        [-2, unb64u(jwk.x)],
        [-3, unb64u(jwk.y)],
      ])
    );
    const idLen = Buffer.alloc(2);
    idLen.writeUInt16BE(credId.length);
    const authData = Buffer.concat([
      sha(this.rpId),
      Buffer.from([0x45]),
      Buffer.alloc(4),
      Buffer.alloc(16),
      idLen,
      credId,
      cose,
    ]);
    const clientData = Buffer.from(
      JSON.stringify({ type: "webauthn.create", challenge: opts.challenge, origin: this.origin, crossOrigin: false })
    );
    this.keys.set(b64u(credId), { privateKey, counter: 0, userHandle: unb64u(opts.user.id) });
    return {
      id: b64u(credId),
      rawId: b64u(credId),
      type: "public-key",
      clientExtensionResults: {},
      response: {
        attestationObject: b64u(cbor(new Map([["fmt", "none"], ["attStmt", new Map()], ["authData", authData]]))),
        clientDataJSON: b64u(clientData),
        transports: ["internal"],
      },
    };
  }
  get(opts) {
    const credId = [...this.keys.keys()][0];
    const k = this.keys.get(credId);
    k.counter++;
    const ctr = Buffer.alloc(4);
    ctr.writeUInt32BE(k.counter);
    const authData = Buffer.concat([sha(this.rpId), Buffer.from([0x05]), ctr]);
    const clientData = Buffer.from(
      JSON.stringify({ type: "webauthn.get", challenge: opts.challenge, origin: this.origin, crossOrigin: false })
    );
    const signature = sign("sha256", Buffer.concat([authData, sha(clientData)]), k.privateKey);
    return {
      id: credId,
      rawId: credId,
      type: "public-key",
      clientExtensionResults: {},
      response: {
        authenticatorData: b64u(authData),
        clientDataJSON: b64u(clientData),
        signature: b64u(signature),
        userHandle: b64u(k.userHandle),
      },
    };
  }
}

class HttpClient {
  jar = new Map();
  constructor(origin) {
    this.origin = origin;
  }
  async req(p, init = {}) {
    const method = init.method ?? (init.json !== undefined ? "POST" : "GET");
    const headers = { ...init.headers };
    if (this.jar.size) headers.cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join("; ");
    if (method !== "GET") headers.origin ??= this.origin;
    let body;
    if (init.json !== undefined) {
      body = JSON.stringify(init.json);
      headers["content-type"] = "application/json";
    }
    const res = await fetch(`${this.origin}${p}`, { method, headers, body, redirect: "manual" });
    for (const c of res.headers.getSetCookie()) {
      const [kv, ...attrs] = c.split(";");
      const i = kv.indexOf("=");
      const k = kv.slice(0, i);
      const v = kv.slice(i + 1);
      if (v === "" || /max-age=0/i.test(attrs.join(";"))) this.jar.delete(k);
      else this.jar.set(k, v);
    }
    const text = await res.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      // non-json response
    }
    return { status: res.status, text, json };
  }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function runBuild(script) {
  const res = spawnSync(process.execPath, [path.join(ROOT, script)], { cwd: ROOT, encoding: "utf8" });
  if (res.status !== 0) {
    throw new Error(`${script} failed:\n${res.stdout}\n${res.stderr}`);
  }
}

function createCdpClient(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let nextId = 1;
    const pending = new Map();
    const listeners = new Map();

    ws.addEventListener("open", () => {
      resolve({
        send(method, params = {}) {
          const id = nextId++;
          return new Promise((res, rej) => {
            pending.set(id, { res, rej, method });
            ws.send(JSON.stringify({ id, method, params }));
          });
        },
        once(event, timeoutMs = 15_000) {
          return new Promise((res, rej) => {
            const timer = setTimeout(() => {
              listeners.delete(event);
              rej(new Error(`CDP event timeout: ${event}`));
            }, timeoutMs);
            const list = listeners.get(event) || [];
            list.push((params) => {
              clearTimeout(timer);
              res(params);
            });
            listeners.set(event, list);
          });
        },
        close() {
          ws.close();
        },
      });
    });

    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id) {
        const entry = pending.get(msg.id);
        if (!entry) return;
        pending.delete(msg.id);
        if (msg.error) entry.rej(new Error(`CDP ${entry.method}: ${msg.error.message}`));
        else entry.res(msg.result);
      } else if (msg.method) {
        const list = listeners.get(msg.method);
        if (list && list.length) {
          listeners.delete(msg.method);
          for (const fn of list) fn(msg.params);
        }
      }
    });

    ws.addEventListener("error", (err) => reject(err));
  });
}

function seedReviewAndBenchmarks(dbFile) {
  const db = new DatabaseSync(dbFile);
  try {
    const nowIso = new Date().toISOString();
    db.prepare("UPDATE fin_transactions SET reviewed_at = ?").run(nowIso);

    const rows = db
      .prepare(
        `SELECT id FROM fin_transactions
         WHERE pending = 0 AND coalesce(is_transfer_rule, is_transfer) = 0
         ORDER BY date DESC, id DESC
         LIMIT 7`
      )
      .all();
    const sevenIds = rows.map((r) => String(r.id));
    if (sevenIds.length === 0) throw new Error("No demo transactions found");

    const clearCat = db.prepare(
      "UPDATE fin_transactions SET category_user = NULL, category_rule = NULL, category_provider = NULL WHERE id = ?"
    );
    for (const id of sevenIds.slice(0, 2)) {
      clearCat.run(id);
    }

    const range = db
      .prepare("SELECT min(date) AS minDate, max(date) AS maxDate FROM fin_holding_snapshots")
      .get();
    const startStr = range?.minDate ? String(range.minDate) : new Date(Date.now() - 400 * 86400_000).toISOString().slice(0, 10);
    const todayStr = new Date().toISOString().slice(0, 10);
    const endStr = range?.maxDate && String(range.maxDate) > todayStr ? String(range.maxDate) : todayStr;

    db.prepare("DELETE FROM fin_benchmarks WHERE series = 'sp500'").run();
    const insertBench = db.prepare("INSERT INTO fin_benchmarks (series, date, value) VALUES ('sp500', ?, ?)");

    const startMs = Date.parse(`${startStr}T00:00:00Z`);
    const endMs = Date.parse(`${endStr}T00:00:00Z`);
    const totalDays = Math.max(1, Math.round((endMs - startMs) / 86400_000));

    db.exec("BEGIN");
    let value = 4850;
    for (let d = 0; d <= totalDays; d++) {
      const dt = new Date(startMs + d * 86400_000);
      const dow = dt.getUTCDay();
      if (dow === 0 || dow === 6) continue;
      const t = d / totalDays;
      const trend = 0.00072;
      const wave = 0.0032 * Math.sin(d * 0.14) + 0.0018 * Math.cos(d * 0.055);
      const pullback = t > 0.36 && t < 0.44 ? -0.0028 : t > 0.72 && t < 0.77 ? -0.0018 : 0;
      value = Math.round(value * (1 + trend + wave + pullback) * 100) / 100;
      insertBench.run(dt.toISOString().slice(0, 10), value);
    }
    db.exec("COMMIT");

    return sevenIds;
  } finally {
    db.close();
  }
}

async function main() {
  console.log("Building client & server bundles...");
  runBuild("scripts/build-client.mjs");
  runBuild("scripts/build-server.mjs");

  const tmpDir = mkdtempSync(path.join(tmpdir(), "ob-screens-"));
  const dbDir = path.join(tmpDir, "data");
  const dbFile = path.join(dbDir, "openbursar.db");
  const chromeProfile = path.join(tmpDir, "chrome-profile");
  mkdirSync(dbDir, { recursive: true });
  mkdirSync(chromeProfile, { recursive: true });
  mkdirSync(OUT_DIR, { recursive: true });

  let serverProc;
  let chromeProc;
  let cdp;

  try {
    const port = await freePort();
    const origin = `http://localhost:${port}`;
    let serverLog = "";
    serverProc = spawn(process.execPath, [path.join(ROOT, "dist/server.mjs")], {
      cwd: tmpDir,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        PATH: process.env.PATH,
        OWNER_PASSPHRASE: PASSPHRASE,
        BASE_URL: origin,
        PORT: String(port),
        HOST: "127.0.0.1",
        OB_DB_PATH: dbFile,
        OB_SYNC: "off",
      },
    });
    serverProc.stdout.on("data", (d) => (serverLog += d));
    serverProc.stderr.on("data", (d) => (serverLog += d));

    const serverDeadline = Date.now() + 20_000;
    while (!/listening on/.test(serverLog)) {
      if (serverProc.exitCode !== null) throw new Error(`Server exited early:\n${serverLog}`);
      if (Date.now() > serverDeadline) throw new Error(`Server timed out:\n${serverLog}`);
      await sleep(50);
    }

    // Authenticate & load demo household
    const auth = new VirtualAuthenticator(origin, "localhost");
    const client = new HttpClient(origin);

    const regOpts = await client.req("/auth/register/options", { json: { setupCode: PASSPHRASE } });
    if (regOpts.status !== 200) throw new Error(`register/options failed: ${regOpts.status} ${regOpts.text}`);
    const regVerify = await client.req("/auth/register/verify", {
      json: { label: "Screenshotter", response: auth.create(regOpts.json) },
    });
    if (regVerify.status !== 200) throw new Error(`register/verify failed: ${regVerify.status} ${regVerify.text}`);

    const loginOpts = await client.req("/auth/login/options", { json: {} });
    if (loginOpts.status !== 200) throw new Error(`login/options failed: ${loginOpts.status} ${loginOpts.text}`);
    const loginVerify = await client.req("/auth/login/verify", {
      json: { response: auth.get(loginOpts.json) },
    });
    if (loginVerify.status !== 200) throw new Error(`login/verify failed: ${loginVerify.status} ${loginVerify.text}`);

    const demoRes = await client.req("/actions/demo", { json: {} });
    if (demoRes.status !== 200) throw new Error(`POST /actions/demo failed: ${demoRes.status} ${demoRes.text}`);

    // Seed review queue & S&P 500 benchmark
    const sevenIds = seedReviewAndBenchmarks(dbFile);
    const revRes = await client.req("/actions/transactions/reviewed", {
      json: { ids: sevenIds, reviewed: false },
    });
    if (revRes.status !== 200) throw new Error(`POST /actions/transactions/reviewed failed: ${revRes.status} ${revRes.text}`);

    // Launch headless Chromium
    let chromeLog = "";
    chromeProc = spawn(
      CHROMIUM,
      [
        "--headless=new",
        "--window-size=1180,830",
        "--no-sandbox",
        "--disable-gpu",
        "--hide-scrollbars",
        "--remote-debugging-port=0",
        `--user-data-dir=${chromeProfile}`,
        "about:blank",
      ],
      { stdio: ["ignore", "pipe", "pipe"] }
    );
    chromeProc.stdout.on("data", (d) => (chromeLog += d));
    chromeProc.stderr.on("data", (d) => (chromeLog += d));

    const chromeDeadline = Date.now() + 15_000;
    let wsEndpoint = null;
    while (!wsEndpoint) {
      const m = chromeLog.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) {
        wsEndpoint = m[1];
        break;
      }
      if (chromeProc.exitCode !== null) throw new Error(`Chromium exited early:\n${chromeLog}`);
      if (Date.now() > chromeDeadline) throw new Error(`Chromium timed out:\n${chromeLog}`);
      await sleep(50);
    }

    const debugOrigin = new URL(wsEndpoint).origin.replace("ws://", "http://");
    const pagesRes = await fetch(`${debugOrigin}/json/list`);
    const pages = await pagesRes.json();
    const pageTarget = pages.find((t) => t.type === "page") || pages[0];
    if (!pageTarget?.webSocketDebuggerUrl) throw new Error("No Chromium page target found");

    cdp = await createCdpClient(pageTarget.webSocketDebuggerUrl);
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Network.enable");

    for (const [name, value] of client.jar.entries()) {
      await cdp.send("Network.setCookie", {
        name,
        value,
        url: origin,
        path: "/",
        httpOnly: true,
        sameSite: "Lax",
      });
    }

    const devices = [
      { name: "desktop", width: 1180, height: 830, deviceScaleFactor: 2, mobile: false },
      { name: "phone", width: 390, height: 658, deviceScaleFactor: 2, mobile: true },
    ];
    const themes = ["light", "dark"];
    const screens = [
      { name: "overview", path: "/" },
      { name: "transactions", path: "/transactions" },
      { name: "investments", path: "/investments" },
      { name: "spending", path: "/spending" },
    ];

    const files = [];
    for (const device of devices) {
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width: device.width,
        height: device.height,
        deviceScaleFactor: device.deviceScaleFactor,
        mobile: device.mobile,
      });

      for (const theme of themes) {
        await cdp.send("Emulation.setEmulatedMedia", {
          media: "screen",
          features: [{ name: "prefers-color-scheme", value: theme }],
        });

        for (const screen of screens) {
          const loadPromise = cdp.once("Page.loadEventFired");
          await cdp.send("Page.navigate", { url: `${origin}${screen.path}` });
          await loadPromise;

          await cdp.send("Runtime.evaluate", {
            expression: "document.fonts.ready.then(() => true)",
            awaitPromise: true,
          });

          if (screen.name === "investments") {
            await cdp.send("Runtime.evaluate", {
              expression: `(async () => {
                const deadline = Date.now() + 5000;
                while (Date.now() < deadline) {
                  const sw = document.getElementById("iv-compare-switch");
                  if (sw) {
                    if (sw.getAttribute("aria-checked") !== "true") sw.click();
                    return true;
                  }
                  await new Promise((r) => setTimeout(r, 50));
                }
                return false;
              })()`,
              awaitPromise: true,
            });
          }

          await sleep(500);

          const shot = await cdp.send("Page.captureScreenshot", { format: "png" });
          const filename = `${screen.name}-${device.name}-${theme}.png`;
          const outPath = path.join(OUT_DIR, filename);
          writeFileSync(outPath, Buffer.from(shot.data, "base64"));
          const size = statSync(outPath).size;
          files.push({ filename, size });
          console.log(`Captured ${filename} (${(size / 1024).toFixed(1)} KB)`);
        }
      }
    }

    const totalBytes = files.reduce((sum, f) => sum + f.size, 0);
    console.log(`\nTotal: ${files.length} PNGs, ${(totalBytes / (1024 * 1024)).toFixed(2)} MB (${totalBytes} bytes)`);
  } finally {
    if (cdp) {
      try {
        cdp.close();
      } catch {
        // ignore
      }
    }
    if (chromeProc && chromeProc.exitCode === null) {
      chromeProc.kill("SIGTERM");
      await new Promise((r) => chromeProc.once("exit", r));
    }
    if (serverProc && serverProc.exitCode === null) {
      serverProc.kill("SIGTERM");
      await new Promise((r) => serverProc.once("exit", r));
    }
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
