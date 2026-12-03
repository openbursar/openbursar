#!/usr/bin/env node
import { spawn, spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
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

function hasCwebp() {
  const res = spawnSync("cwebp", ["-version"], { stdio: "ignore" });
  return res.status === 0;
}

const PYTHON_WEBP_SCRIPT = `
import ctypes, ctypes.util, sys

png_path = sys.argv[1].encode("utf-8")
webp_path = sys.argv[2]

png_lib = ctypes.util.find_library("png16")
webp_lib = ctypes.util.find_library("webp")
if not png_lib or not webp_lib:
    raise RuntimeError(f"Missing native libraries: png16={png_lib}, webp={webp_lib}")

png = ctypes.CDLL(png_lib)
webp = ctypes.CDLL(webp_lib)

class PngImage(ctypes.Structure):
    _fields_ = [
        ("opaque", ctypes.c_void_p),
        ("version", ctypes.c_uint32),
        ("width", ctypes.c_uint32),
        ("height", ctypes.c_uint32),
        ("format", ctypes.c_uint32),
        ("flags", ctypes.c_uint32),
        ("colormap_entries", ctypes.c_uint32),
        ("warning_or_error", ctypes.c_uint32),
        ("message", ctypes.c_char * 64),
    ]

png.png_image_begin_read_from_file.argtypes = [ctypes.POINTER(PngImage), ctypes.c_char_p]
png.png_image_begin_read_from_file.restype = ctypes.c_int
png.png_image_finish_read.argtypes = [ctypes.POINTER(PngImage), ctypes.c_void_p, ctypes.c_void_p, ctypes.c_int32, ctypes.c_void_p]
png.png_image_finish_read.restype = ctypes.c_int
png.png_image_free.argtypes = [ctypes.POINTER(PngImage)]
png.png_image_free.restype = None

webp.WebPEncodeLosslessRGBA.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.POINTER(ctypes.c_void_p)]
webp.WebPEncodeLosslessRGBA.restype = ctypes.c_size_t
webp.WebPFree.argtypes = [ctypes.c_void_p]
webp.WebPFree.restype = None

img = PngImage()
img.version = 1
if not png.png_image_begin_read_from_file(ctypes.byref(img), png_path):
    raise RuntimeError(img.message.decode("utf-8", errors="replace"))
try:
    img.format = 3  # PNG_FORMAT_RGBA
    stride = img.width * 4
    buf = (ctypes.c_uint8 * (stride * img.height))()
    if not png.png_image_finish_read(ctypes.byref(img), None, buf, stride, None):
        raise RuntimeError(img.message.decode("utf-8", errors="replace"))
    out_ptr = ctypes.c_void_p()
    out_size = webp.WebPEncodeLosslessRGBA(buf, img.width, img.height, stride, ctypes.byref(out_ptr))
    if out_size == 0 or not out_ptr.value:
        raise RuntimeError("WebPEncodeLosslessRGBA failed")
    try:
        data = ctypes.string_at(out_ptr.value, out_size)
        with open(webp_path, "wb") as f:
            f.write(data)
    finally:
        webp.WebPFree(out_ptr)
finally:
    png.png_image_free(ctypes.byref(img))
`;

function assertLosslessWebp(webpPath) {
  const buf = readFileSync(webpPath);
  if (
    buf.length < 16 ||
    buf.subarray(0, 4).toString("ascii") !== "RIFF" ||
    buf.subarray(8, 16).toString("ascii") !== "WEBPVP8L"
  ) {
    throw new Error(`${webpPath}: expected lossless WebP (RIFF....WEBPVP8L)`);
  }
}

function encodeLosslessWebp(pngPath, webpPath, useCwebp) {
  if (useCwebp) {
    const res = spawnSync("cwebp", ["-lossless", "-z", "9", "-quiet", pngPath, "-o", webpPath], {
      encoding: "utf8",
    });
    if (res.status !== 0) {
      throw new Error(`cwebp failed for ${pngPath}:\n${res.stdout}\n${res.stderr}`);
    }
  } else {
    const res = spawnSync("python3", ["-c", PYTHON_WEBP_SCRIPT, pngPath, webpPath], {
      encoding: "utf8",
    });
    if (res.status !== 0) {
      throw new Error(`python3 WebP encode failed for ${pngPath}:\n${res.stdout}\n${res.stderr}`);
    }
  }
  assertLosslessWebp(webpPath);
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

// The demo app has no clock hook, so every process that reads "today" gets the
// same shifted clock: real time moved so that the date is PIN_DATE. The server
// loads the shim through NODE_OPTIONS, the browser through
// Page.addScriptToEvaluateOnNewDocument, and this script patches its own Date.
const PIN_DATE = process.env.OB_SHOT_DATE || "2026-11-24";
const PIN_OFFSET_MS = (() => {
  const real = new Date();
  const target = Date.parse(`${PIN_DATE}T00:00:00Z`);
  const todayStart = Date.UTC(real.getUTCFullYear(), real.getUTCMonth(), real.getUTCDate());
  return target - todayStart;
})();
const CLOCK_SHIM = `(() => {
  const off = ${PIN_OFFSET_MS};
  const RealDate = Date;
  class ShiftedDate extends RealDate {
    constructor(...a) { if (a.length === 0) super(RealDate.now() + off); else super(...a); }
    static now() { return RealDate.now() + off; }
  }
  globalThis.Date = ShiftedDate;
})();`;

(0, eval)(CLOCK_SHIM);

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
    const shimFile = path.join(tmpDir, "clock-shim.cjs");
    writeFileSync(shimFile, CLOCK_SHIM);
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
        NODE_OPTIONS: `--require ${shimFile}`,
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
        "--window-size=1200,844",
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
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: CLOCK_SHIM });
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

    const allScreens = [
      { name: "overview", path: "/" },
      { name: "transactions", path: "/transactions" },
      { name: "investments", path: "/investments" },
      { name: "spending", path: "/spending" },
    ];
    const profiles = [
      {
        name: "hero-desktop",
        width: 1200,
        height: 844,
        deviceScaleFactor: 2,
        mobile: false,
        screens: [allScreens[0]],
      },
      {
        name: "desktop",
        width: 1200,
        height: 920,
        deviceScaleFactor: 2,
        mobile: false,
        screens: allScreens,
      },
      {
        name: "phone",
        width: 390,
        height: 690,
        deviceScaleFactor: 2,
        mobile: true,
        screens: allScreens,
      },
    ];
    // OB_SHOT_ONLY=transactions (screen name) and OB_SHOT_PROFILE=desktop re-shoot a subset and leave every other file alone.
    const onlyScreen = process.env.OB_SHOT_ONLY || "";
    const onlyProfile = process.env.OB_SHOT_PROFILE || "";
    const partial = Boolean(onlyScreen || onlyProfile);
    if (onlyScreen && !allScreens.some((sc) => sc.name === onlyScreen)) {
      console.warn(`warning: OB_SHOT_ONLY="${onlyScreen}" matches no screen (${allScreens.map((sc) => sc.name).join(", ")}); nothing will be captured`);
    }
    if (onlyProfile && !profiles.some((pr) => pr.name === onlyProfile)) {
      console.warn(`warning: OB_SHOT_PROFILE="${onlyProfile}" matches no profile (${profiles.map((pr) => pr.name).join(", ")}); nothing will be captured`);
    }
    const themes = ["light", "dark"];
    const useCwebp = hasCwebp();

    const files = [];
    const expectedFiles = new Set();
    for (const profile of profiles) {
      if (onlyProfile && profile.name !== onlyProfile) continue;
      if (onlyScreen) profile.screens = profile.screens.filter((sc) => sc.name === onlyScreen);
      if (!profile.screens.length) continue;
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width: profile.width,
        height: profile.height,
        deviceScaleFactor: profile.deviceScaleFactor,
        mobile: profile.mobile,
      });

      for (const theme of themes) {
        await cdp.send("Emulation.setEmulatedMedia", {
          media: "screen",
          features: [{ name: "prefers-color-scheme", value: theme }],
        });

        for (const screen of profile.screens) {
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
          const baseName = `${screen.name}-${profile.name}-${theme}`;
          const pngName = `${baseName}.png`;
          const webpName = `${baseName}.webp`;
          const pngPath = path.join(OUT_DIR, pngName);
          const webpPath = path.join(OUT_DIR, webpName);
          writeFileSync(pngPath, Buffer.from(shot.data, "base64"));
          encodeLosslessWebp(pngPath, webpPath, useCwebp);
          const pngSize = statSync(pngPath).size;
          const webpSize = statSync(webpPath).size;
          expectedFiles.add(pngName);
          expectedFiles.add(webpName);
          files.push({ pngName, pngSize, webpName, webpSize });
          console.log(
            `Captured ${pngName} (${(pngSize / 1024).toFixed(1)} KB) + ${webpName} (${(webpSize / 1024).toFixed(1)} KB)`
          );
        }
      }
    }

    // The README shows the same Overview shot as the site hero.
    const readmeDir = path.join(ROOT, "docs/screenshots");
    if (!partial) {
      copyFileSync(path.join(OUT_DIR, "overview-hero-desktop-light.png"), path.join(readmeDir, "overview.png"));
      copyFileSync(path.join(OUT_DIR, "overview-hero-desktop-dark.png"), path.join(readmeDir, "overview-dark.png"));
    }

    for (const entry of readdirSync(OUT_DIR)) {
      if (!partial && !expectedFiles.has(entry)) {
        rmSync(path.join(OUT_DIR, entry), { recursive: true, force: true });
      }
    }

    const totalPngBytes = files.reduce((sum, f) => sum + f.pngSize, 0);
    const totalWebpBytes = files.reduce((sum, f) => sum + f.webpSize, 0);
    console.log(
      `\nTotal PNGs:  ${files.length} files, ${(totalPngBytes / (1024 * 1024)).toFixed(2)} MB (${totalPngBytes} bytes)`
    );
    console.log(
      `Total WebPs: ${files.length} files (VP8L), ${(totalWebpBytes / (1024 * 1024)).toFixed(2)} MB (${totalWebpBytes} bytes)`
    );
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
