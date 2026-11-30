// Virtual-authenticator test for the passkey login (no browser needed): a software WebAuthn authenticator
// (ES256, attestation "none") talks to the real endpoints.
// usage: node scripts/passkey-flow.mjs <base-url> <setup-code>
import { createHash, createPublicKey, generateKeyPairSync, randomBytes, sign } from "node:crypto";

const base = process.argv[2] ?? "http://localhost:8787";
const setupCode = process.argv[3] ?? "local-setup-code-123";
const U = new URL(base);
const rpId = U.hostname, origin = U.origin;
const must = (c, m) => { if (!c) { console.error("FAIL: " + m); process.exit(1); } else console.log("ok  - " + m); };
const b64u = (b) => Buffer.from(b).toString("base64url");
const unb64u = (s) => Buffer.from(s, "base64url");
const sha = (b) => createHash("sha256").update(b).digest();

// --- minimal CBOR encoder (uint, negint, bytes, text, map) ---
function cbor(v) {
  const head = (maj, n) => n < 24 ? Buffer.from([(maj << 5) | n]) : n < 256 ? Buffer.from([(maj << 5) | 24, n]) : Buffer.from([(maj << 5) | 25, n >> 8, n & 255]);
  if (typeof v === "number") return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (typeof v === "string") { const b = Buffer.from(v); return Buffer.concat([head(3, b.length), b]); }
  if (Buffer.isBuffer(v)) return Buffer.concat([head(2, v.length), v]);
  if (v instanceof Map) return Buffer.concat([head(5, v.size), ...[...v].flatMap(([k, x]) => [cbor(k), cbor(x)])]);
  throw new Error("cbor");
}

class Authenticator {
  constructor() { this.keys = new Map(); }
  create(opts, o = origin, rp = rpId) {
    const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const credId = randomBytes(32);
    const jwk = publicKey.export({ format: "jwk" });
    const cose = cbor(new Map([[1, 2], [3, -7], [-1, 1], [-2, unb64u(jwk.x)], [-3, unb64u(jwk.y)]]));
    const idLen = Buffer.alloc(2); idLen.writeUInt16BE(credId.length);
    const authData = Buffer.concat([sha(rp), Buffer.from([0x45]), Buffer.alloc(4), Buffer.alloc(16), idLen, credId, cose]);
    const clientData = Buffer.from(JSON.stringify({ type: "webauthn.create", challenge: opts.challenge, origin: o, crossOrigin: false }));
    this.keys.set(b64u(credId), { privateKey, counter: 0, userHandle: unb64u(opts.user.id) });
    return { id: b64u(credId), rawId: b64u(credId), type: "public-key", clientExtensionResults: {},
      response: { attestationObject: b64u(cbor(new Map([["fmt", "none"], ["attStmt", new Map()], ["authData", authData]]))), clientDataJSON: b64u(clientData), transports: ["internal"] } };
  }
  get(opts, o = origin, rp = rpId, credId = [...this.keys.keys()][0]) {
    const k = this.keys.get(credId); k.counter++;
    const ctr = Buffer.alloc(4); ctr.writeUInt32BE(k.counter);
    const authData = Buffer.concat([sha(rp), Buffer.from([0x05]), ctr]);
    const clientData = Buffer.from(JSON.stringify({ type: "webauthn.get", challenge: opts.challenge, origin: o, crossOrigin: false }));
    const signature = sign("sha256", Buffer.concat([authData, sha(clientData)]), k.privateKey); // DER, as WebAuthn expects
    return { id: credId, rawId: credId, type: "public-key", clientExtensionResults: {},
      response: { authenticatorData: b64u(authData), clientDataJSON: b64u(clientData), signature: b64u(signature), userHandle: b64u(k.userHandle) } };
  }
}

// cookie jar
let jar = {};
const cookieHeader = () => Object.entries(jar).map(([k, v]) => `${k}=${v}`).join("; ");
async function call(path, { method = "POST", body, headers = {}, redirect = "manual" } = {}) {
  const r = await fetch(base + path, { method, redirect, headers: { origin, cookie: cookieHeader(), ...(body ? { "content-type": "application/json" } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
  for (const c of r.headers.getSetCookie()) { const [kv, ...attrs] = c.split(";"); const i = kv.indexOf("="); const k = kv.slice(0, i), v = kv.slice(i + 1); if (v === "" || /Max-Age=0/i.test(attrs.join(";"))) delete jar[k]; else jar[k] = v; }
  const t = await r.text();
  let j; try { j = JSON.parse(t); } catch { j = t; }
  return { status: r.status, body: j, headers: r.headers };
}

const auth = new Authenticator();

// 0. unauthenticated dashboard + authorize go to /login
let r = await call("/", { method: "GET" });
must(r.status === 302 && r.headers.get("location")?.includes("/login"), "dashboard redirects to /login without a session");
r = await call("/login", { method: "GET" });
must(r.status === 200 && /Claim this OpenBursar/.test(r.body), "/login shows the claim form while there is no owner");

// 1. claim: wrong code, then right code
r = await call("/auth/register/options", { body: { setupCode: "wrong-code-xx" } });
must(r.status === 403, "wrong setup code is refused (403)");
r = await call("/auth/register/options", { body: { setupCode } });
must(r.status === 200 && r.body.challenge, "right setup code returns registration options");
const regOpts = r.body;
must(regOpts.rp.id === rpId, `rp.id = ${rpId}`);
r = await call("/auth/register/verify", { body: { label: "virtual #1", response: auth.create(regOpts) } });
must(r.status === 200 && r.body.firstPasskey, "first passkey registered, owner claimed");
must(!!jar["__Host-ob_session"], "session cookie issued");
r = await call("/", { method: "GET" });
must(r.status === 200, "dashboard is reachable with the session (status " + r.status + ")");

// 2. the setup code no longer works once claimed
const anon = jar; jar = {};
r = await call("/auth/register/options", { body: { setupCode } });
must(r.status === 401, "setup code is dead after the claim (needs a session now)");

// 3. login with the passkey
r = await call("/auth/login/options");
must(r.status === 200, "login options");
const lo = r.body;
r = await call("/auth/login/verify", { body: { response: auth.get(lo) } });
must(r.status === 200, "login with passkey verified");
// replayed assertion / wrong counter
const replayChallenge = (await call("/auth/login/options")).body;
const a1 = auth.get(replayChallenge);
r = await call("/auth/login/verify", { body: { response: a1 } });
must(r.status === 200, "second login ok (counter advanced)");
const old = jar;
r = await call("/auth/login/options"); const stale = r.body;
const a2 = auth.get(stale); // counter now 3
auth.keys.get(a2.id).counter = 1; const a3 = auth.get(stale); // counter 2, lower than stored (3)
r = await call("/auth/login/verify", { body: { response: a3 } });
must(r.status === 401, "assertion with a counter that went backwards is refused: " + JSON.stringify(r.body).slice(0, 80));
// wrong origin / rpId
r = await call("/auth/login/options");
r = await call("/auth/login/verify", { body: { response: auth.get(r.body, "https://evil.example") } });
must(r.status === 401, "assertion for a different origin is refused");
// login from a CSRF-style cross-origin POST
r = await call("/auth/login/options", { headers: { origin: "https://evil.example" } });
must(r.status === 403, "cross-origin POST is refused");

// 4. add a second passkey (needs session)
r = await call("/auth/login/options"); r = await call("/auth/login/verify", { body: { response: auth.get(r.body) } });
must(r.status === 200, "re-login");
r = await call("/auth/register/options", { body: {} });
must(r.status === 200 && r.body.excludeCredentials.length === 1, "add-passkey options (excludes the existing one)");
const auth2 = new Authenticator();
r = await call("/auth/register/verify", { body: { label: "virtual #2", response: auth2.create(r.body) } });
must(r.status === 200 && !r.body.firstPasskey, "second passkey added");
r = await call("/auth/passkeys", { method: "GET" });
must(r.status === 200 && /virtual #2/.test(r.body) && /virtual #1/.test(r.body), "passkey list page shows both");
jar = {};
r = await call("/auth/login/options"); r = await call("/auth/login/verify", { body: { response: auth2.get(r.body) } });
must(r.status === 200, "login with the second passkey");

// 5. add-passkey without a session is refused
const keep = jar; jar = {};
r = await call("/auth/register/options", { body: {} });
must(r.status === 401, "adding a passkey without a session is refused");
jar = keep;

// 6. OAuth /authorize requires the passkey session
const au = `/authorize?response_type=code&client_id=nope&redirect_uri=https%3A%2F%2Fclaude.ai%2Fcb&code_challenge=x&code_challenge_method=S256&state=s`;
jar = {};
r = await call(au, { method: "GET" });
must(r.status === 302 && r.headers.get("location").includes("/login?next="), "/authorize without a session redirects to /login?next=");
jar = keep;
r = await call(au, { method: "GET" });
must(r.status !== 302 || !r.headers.get("location")?.includes("/login"), "/authorize with a session proceeds (status " + r.status + ")");

// 6b. full MCP OAuth with the passkey session on the consent page
{
  const dcr = await (await fetch(base + "/register", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "Claude (passkey test)", redirect_uris: ["https://claude.ai/api/mcp/auth_callback"], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" }) })).json();
  const ver = randomBytes(32).toString("base64url");
  const q = new URLSearchParams({ response_type: "code", client_id: dcr.client_id, redirect_uri: "https://claude.ai/api/mcp/auth_callback", code_challenge: createHash("sha256").update(ver).digest("base64url"), code_challenge_method: "S256", state: "st", scope: "mcp:read", resource: base + "/api/mcp" });
  r = await call("/authorize?" + q, { method: "GET" });
  must(r.status === 200 && /Authorize Claude/.test(r.body), "consent page renders for the signed-in owner");
  const handle = /name=handle value="([^"]+)"/.exec(r.body)[1];
  const consentCookies = r.headers.getSetCookie().map((c) => c.split(";")[0]);
  const rr = await fetch(base + "/authorize", { method: "POST", redirect: "manual", headers: { cookie: cookieHeader() + "; " + consentCookies.join("; "), "content-type": "application/x-www-form-urlencoded", origin }, body: new URLSearchParams({ handle, decision: "approve" }) });
  const loc = rr.headers.get("location");
  must(rr.status === 302 && loc.startsWith("https://claude.ai/api/mcp/auth_callback?code="), "approve redirects to the client with a code");
  const tok = await (await fetch(base + "/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", code: new URL(loc).searchParams.get("code"), redirect_uri: "https://claude.ai/api/mcp/auth_callback", client_id: dcr.client_id, code_verifier: ver, resource: base + "/api/mcp" }) })).json();
  must(!!tok.access_token, "token issued");
  const mcp = (id, method, params) => fetch(base + "/api/mcp", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: "Bearer " + tok.access_token }, body: JSON.stringify({ jsonrpc: "2.0", id, method, params }) });
  const t = await mcp(1, "tools/list", {});
  must(t.status === 200, "MCP tools/list with the OAuth token");
  globalThis.__mcp = mcp; // for the reset test
  console.log("MCP_TOKEN=" + tok.access_token);
}

// 7. logout
r = await call("/auth/logout");
must(!jar["__Host-ob_session"], "logout clears the cookie");

// export state for the reset test
console.log("\nPASSKEY FLOW OK");
