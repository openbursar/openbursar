// Recovery (RESET_OWNER), misconfiguration, and the cron entry point.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { Client, ORIGIN, PASSPHRASE, startWorker, type Harness } from "../../helpers/worker-harness";
import { VirtualAuthenticator } from "../../helpers/virtual-authenticator";

const RPID = new URL(ORIGIN).hostname;
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";

async function claim(c: Client, a: VirtualAuthenticator) {
  const o = await c.req("/auth/register/options", { json: { setupCode: PASSPHRASE } });
  assert.equal(o.status, 200);
  const v = await c.req("/auth/register/verify", { json: { label: "Laptop", response: a.create(o.json) } });
  assert.equal(v.status, 200);
}
/** A complete OAuth grant for a fresh client, as the signed-in `c`. Returns the access token. */
async function grant(h: Harness, c: Client): Promise<string> {
  const reg = await h.client().req("/register", { json: { client_name: "Claude", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none" } });
  const id = reg.json.client_id;
  const verifier = randomBytes(32).toString("base64url");
  const q = new URLSearchParams({ response_type: "code", client_id: id, redirect_uri: REDIRECT, code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256", state: "s", scope: "mcp:read", resource: ORIGIN + "/api/mcp" });
  const g = await c.req("/authorize?" + q);
  const handle = /"handle":"([^"]+)"/.exec(g.text)![1];
  const p = await c.req("/authorize", { form: { handle, decision: "allow" } });
  const code = new URL(p.headers.get("location")!).searchParams.get("code")!;
  const t = await h.client().req("/token", { form: { grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: id, code_verifier: verifier, resource: ORIGIN + "/api/mcp" }, origin: null });
  assert.equal(t.status, 200, t.text);
  return t.json.access_token;
}
const mcp = (h: Harness, token: string) =>
  h.client().req("/api/mcp", { json: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }, headers: { accept: "application/json, text/event-stream" }, bearer: token, origin: null });

describe("RESET_OWNER recovery", () => {
  it("a new RESET_OWNER value wipes the owner, passkeys, sessions and MCP grants once; the claim form returns", async () => {
    const a = await startWorker();
    const persist = a.persist;
    const auth = new VirtualAuthenticator(ORIGIN, RPID);
    const c = a.client();
    await claim(c, auth);
    const token = await grant(a, c);
    assert.equal((await c.req("/")).status, 200);
    assert.equal((await mcp(a, token)).status, 200);
    await a.dispose(false);

    // redeploy with a RESET_OWNER secret the database has never seen
    const b = await startWorker({ persist, bindings: { RESET_OWNER: "rotation-1" } });
    const c2 = b.client();
    for (const [k, v] of c.jar) c2.jar.set(k, v);
    assert.equal((await c2.req("/")).status, 302, "old session is dead");
    assert.equal((await mcp(b, token)).status, 401, "old MCP grant is dead");
    const counts = await b.db.prepare("select (select count(*) from fin_members) m, (select count(*) from fin_passkeys) p").first<{ m: number; p: number }>();
    assert.deepEqual({ ...counts }, { m: 0, p: 0 });
    assert.equal((await b.client().req("/auth/login/options", { json: {} })).status, 409, "unclaimed again");
    const auth2 = new VirtualAuthenticator(ORIGIN, RPID);
    const c3 = b.client();
    await claim(c3, auth2);
    assert.equal((await c3.req("/")).status, 200);
    assert.equal((await mcp(b, token)).status, 401, "the old grant stays dead for the new owner");
    await b.dispose(false);

    // the same value on the next deploy or isolate must NOT wipe the new owner
    const d = await startWorker({ persist, bindings: { RESET_OWNER: "rotation-1" } });
    const c4 = d.client();
    assert.equal((await login(c4, auth2)).status, 200, "new owner still signs in");
    await d.dispose(false);

    // removing the secret changes nothing; a different value wipes again
    const e = await startWorker({ persist });
    assert.equal((await login(e.client(), auth2)).status, 200);
    await e.dispose(false);
    const f = await startWorker({ persist, bindings: { RESET_OWNER: "rotation-2" } });
    assert.equal((await f.client().req("/auth/login/options", { json: {} })).status, 409);
    await f.dispose();
  });

  it("concurrent first requests with a new RESET_OWNER wipe once and cannot wipe a later claim", async () => {
    const a = await startWorker({ bindings: { RESET_OWNER: "once" } });
    await Promise.all(Array.from({ length: 5 }, () => a.client().req("/login")));
    const auth = new VirtualAuthenticator(ORIGIN, RPID);
    const c = a.client();
    await claim(c, auth);
    await Promise.all(Array.from({ length: 5 }, () => a.client().req("/login")));
    assert.equal((await c.req("/")).status, 200, "claim after the reset survives later requests");
    await a.dispose();
  });
});

describe("misconfiguration", () => {
  it("without a long enough OWNER_PASSPHRASE nobody can claim, and the message says why", async () => {
    const a = await startWorker({ bindings: { OWNER_PASSPHRASE: "short" } });
    const r = await a.client().req("/auth/register/options", { json: { setupCode: "short" } });
    assert.equal(r.status, 500);
    assert.match(r.json.error, /OWNER_PASSPHRASE/);
    assert.equal((await a.client().req("/")).status, 302);
    await a.dispose();
  });
});

describe("cron", () => {
  it("scheduled() runs the sync entry point with a request context", async () => {
    const a = await startWorker();
    const res = await a.scheduled();
    assert.ok(res);
    await new Promise((r) => setTimeout(r, 200));
    const row = await a.db.prepare("select value from fin_auth_state where key = 'test_cron'").first();
    assert.ok(row, "the injected runScheduledSync ran");
    await a.dispose();
  });
});

async function login(c: Client, a: VirtualAuthenticator) {
  const lo = await c.req("/auth/login/options", { json: {} });
  return c.req("/auth/login/verify", { json: { response: a.get(lo.json) } });
}
