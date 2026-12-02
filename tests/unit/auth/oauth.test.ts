// OAuth for MCP clients (the way claude.ai custom connectors do it) against the real Worker in Miniflare:
// 401 challenge -> metadata -> DCR -> /authorize (needs the passkey session) -> consent -> /token (PKCE) -> MCP call
// -> refresh -> revoke.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { Client, ORIGIN, PASSPHRASE, startWorker, type Harness } from "../../helpers/worker-harness";
import { VirtualAuthenticator } from "../../helpers/virtual-authenticator";
import { withSecurityHeaders } from "../../../src/security-headers";

const RPID = new URL(ORIGIN).hostname;
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const RESOURCE = ORIGIN + "/api/mcp";
const MCP_HEADERS = { accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" };

let h: Harness;
let owner: Client; // signed in with a passkey
const auth = new VirtualAuthenticator(ORIGIN, RPID);

async function signIn(): Promise<Client> {
  const c = h.client();
  const lo = await c.req("/auth/login/options", { json: {} });
  const r = await c.req("/auth/login/verify", { json: { response: auth.get(lo.json) } });
  assert.equal(r.status, 200);
  return c;
}
async function register(name = "Claude (test)", redirect = REDIRECT) {
  const r = await h.client().req("/register", { json: { client_name: name, redirect_uris: [redirect], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" } });
  assert.equal(r.status, 201, r.text);
  return r.json.client_id as string;
}
const pkce = () => { const v = randomBytes(32).toString("base64url"); return { verifier: v, challenge: createHash("sha256").update(v).digest("base64url") }; };
const authorizeUrl = (clientId: string, challenge: string, state = "st-1", redirect = REDIRECT) =>
  "/authorize?" + new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: "S256", state, scope: "mcp:read", resource: RESOURCE });
const handleOf = (html: string) => /"handle":"([^"]+)"/.exec(html)![1];

/** Runs consent as the owner and returns the redirect Location. */
async function consent(client: Client, clientId: string, challenge: string, decision: "allow" | "deny" = "allow", state = "st-1") {
  const g = await client.req(authorizeUrl(clientId, challenge, state));
  assert.equal(g.status, 200, g.text);
  const p = await client.req("/authorize", { form: { handle: handleOf(g.text), decision } });
  return { get: g, post: p, location: p.headers.get("location") ?? "" };
}
async function tokens(clientId: string, code: string, verifier: string) {
  const r = await h.client().req("/token", { form: { grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: clientId, code_verifier: verifier, resource: RESOURCE }, origin: null });
  return r;
}
const rpc = (token: string | undefined, method: string, params: unknown = {}, id = 1) =>
  h.client().req("/api/mcp", { json: { jsonrpc: "2.0", id, method, params }, headers: MCP_HEADERS, bearer: token, origin: null });
const toolText = (r: { json: any }) => r.json.result.content[0].text as string;

before(async () => {
  h = await startWorker();
  const c = h.client();
  const o = await c.req("/auth/register/options", { json: { setupCode: "correct horse battery staple" } });
  assert.equal(o.status, 200);
  assert.equal((await c.req("/auth/register/verify", { json: { label: "Laptop", response: auth.create(o.json) } })).status, 200);
  owner = await signIn();
});
after(async () => { await h.dispose(); });

describe("discovery", () => {
  it("an unauthenticated MCP call gets a 401 challenge that points at the protected-resource metadata", async () => {
    const r = await rpc(undefined, "tools/list");
    assert.equal(r.status, 401);
    const www = r.headers.get("www-authenticate")!;
    assert.match(www, /^Bearer /);
    assert.equal(/resource_metadata="([^"]+)"/.exec(www)![1], ORIGIN + "/.well-known/oauth-protected-resource/api/mcp");
  });

  it("serves RFC 9728 and RFC 8414 metadata for this origin (path and root forms), S256 only, with registration", async () => {
    for (const p of ["/.well-known/oauth-protected-resource/api/mcp", "/.well-known/oauth-protected-resource"]) {
      const rm = (await h.client().req(p)).json;
      assert.equal(rm.resource, RESOURCE);
      assert.deepEqual(rm.authorization_servers, [ORIGIN]);
    }
    const as = (await h.client().req("/.well-known/oauth-authorization-server")).json;
    assert.equal(as.issuer, ORIGIN);
    assert.deepEqual(as.code_challenge_methods_supported, ["S256"]);
    assert.equal(as.registration_endpoint, ORIGIN + "/register");
    assert.ok(as.grant_types_supported.includes("refresh_token"));
    assert.equal(as.authorization_endpoint, ORIGIN + "/authorize");
  });

  it("refuses a public client without PKCE and a non-https redirect that is not loopback", async () => {
    const id = await register();
    const noPkce = await owner.req("/authorize?" + new URLSearchParams({ response_type: "code", client_id: id, redirect_uri: REDIRECT, state: "s" }));
    assert.equal(noPkce.status, 400);
    const bad = await h.client().req("/register", { json: { client_name: "x", redirect_uris: ["http://evil.example/cb"], token_endpoint_auth_method: "none" } });
    assert.notEqual(bad.status, 201);
  });
});

describe("authorize and consent", () => {
  it("/authorize requires the passkey session and returns to it after login", async () => {
    const id = await register();
    const { challenge } = pkce();
    const r = await h.client().req(authorizeUrl(id, challenge));
    assert.equal(r.status, 302);
    const loc = new URL(r.headers.get("location")!);
    assert.equal(loc.pathname, "/login");
    assert.equal(loc.searchParams.get("next"), authorizeUrl(id, challenge));
    const post = await h.client().req("/authorize", { form: { handle: "x", decision: "allow" } });
    assert.equal(post.status, 401, "consent cannot be approved without a session");
  });

  it("the consent page shows the client name and the redirect host", async () => {
    const id = await register("Claude <b>Desktop</b>");
    const { challenge } = pkce();
    const g = await owner.req(authorizeUrl(id, challenge));
    assert.equal(g.status, 200);
    assert.match(g.text, /^CONSENT-PAGE /);
    const info = JSON.parse(g.text.slice("CONSENT-PAGE ".length));
    assert.equal(info.clientName, "Claude <b>Desktop</b>");
    assert.equal(info.redirectHost, "claude.ai");
    assert.equal(info.loopback, false);
    assert.deepEqual(info.scope, ["mcp:read"]);
    assert.ok(g.headers.getSetCookie().length >= 1, "binds the handle to this browser with a cookie");
  });

  it("falls back to a built-in page, with the same facts and escaping, if the dashboard cannot render it", async () => {
    const broken = await startWorker({ bindings: { DASHBOARD_FAIL: "1" } });
    try {
      const c = broken.client();
      const o = await c.req("/auth/register/options", { json: { setupCode: PASSPHRASE } });
      const a = new VirtualAuthenticator(ORIGIN, RPID);
      assert.equal((await c.req("/auth/register/verify", { json: { label: "x", response: a.create(o.json) } })).status, 200);
      const reg = await c.req("/register", { json: { client_name: "<script>alert(1)</script>", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none" } });
      const g = await c.req(authorizeUrl(reg.json.client_id, pkce().challenge));
      assert.equal(g.status, 200);
      assert.doesNotMatch(g.text, /<script>alert/);
      assert.match(g.text, /&#60;script&#62;alert\(1\)/);
      assert.match(g.text, /claude\.ai/);
      assert.match(g.text, /value="deny"/); assert.match(g.text, /value="allow"/);
      assert.match(g.headers.get("content-security-policy")!, /frame-ancestors 'none'/);
      const handle = /name="handle" value="([^"]+)"/.exec(g.text)![1];
      const p = await c.req("/authorize", { form: { handle, decision: "allow" } });
      assert.equal(p.status, 302);
      assert.match(p.headers.get("location")!, /^https:\/\/claude\.ai\/api\/mcp\/auth_callback\?code=/);
    } finally { await broken.dispose(); }
  });

  it("deny sends the client back with access_denied and no code", async () => {
    const id = await register();
    const { challenge } = pkce();
    const r = await consent(owner, id, challenge, "deny", "deny-state");
    assert.equal(r.post.status, 302);
    const u = new URL(r.location);
    assert.equal(u.origin + u.pathname, REDIRECT);
    assert.equal(u.searchParams.get("error"), "access_denied");
    assert.equal(u.searchParams.get("state"), "deny-state");
    assert.equal(u.searchParams.get("code"), null);
  });

  it("approve needs same-origin, the single-use handle and its cookie", async () => {
    const id = await register();
    const { challenge } = pkce();
    const g = await owner.req(authorizeUrl(id, challenge));
    const handle = handleOf(g.text);
    assert.equal((await owner.req("/authorize", { form: { handle, decision: "allow" }, origin: "https://evil.example" })).status, 403);
    // another browser holding the session but not the binding cookie
    const other = await signIn();
    assert.equal((await other.req("/authorize", { form: { handle, decision: "allow" } })).status, 400);
    const ok = await owner.req("/authorize", { form: { handle, decision: "allow" } });
    assert.equal(ok.status, 302);
    assert.equal((await owner.req("/authorize", { form: { handle, decision: "allow" } })).status, 400, "a handle works once");
  });

  it("an invalid request is not redirected to the client's address", async () => {
    const r = await owner.req("/authorize?" + new URLSearchParams({ response_type: "code", client_id: "does-not-exist", redirect_uri: "https://evil.example/cb", code_challenge: "x", code_challenge_method: "S256" }));
    assert.equal(r.status, 400);
    assert.equal(r.headers.get("location"), null);
  });
});

describe("tokens and the MCP endpoint", () => {
  let clientId: string, access: string, refresh: string, grantId: string;

  it("authorization code + PKCE S256 -> access and refresh token (state and iss come back)", async () => {
    clientId = await register();
    const { verifier, challenge } = pkce();
    const r = await consent(owner, clientId, challenge, "allow", "state-xyz");
    const loc = new URL(r.location);
    assert.equal(loc.origin + loc.pathname, REDIRECT);
    assert.equal(loc.searchParams.get("state"), "state-xyz");
    assert.equal(loc.searchParams.get("iss"), ORIGIN);
    const code = loc.searchParams.get("code")!;
    const wrong = await tokens(clientId, code, "x".repeat(50));
    assert.equal(wrong.status, 400);
    assert.equal(wrong.json.error, "invalid_grant");
    const t = await tokens(clientId, code, verifier);
    assert.equal(t.status, 200, t.text);
    access = t.json.access_token; refresh = t.json.refresh_token;
    assert.ok(access && refresh);
    assert.equal(t.json.token_type.toLowerCase(), "bearer");
    assert.ok(t.json.expires_in > 0);
  });

  it("an authorization code cannot be used twice (and the replay revokes what it issued)", async () => {
    const other = await register("Replay test");
    const p = pkce();
    const r = await consent(owner, other, p.challenge);
    const code = new URL(r.location).searchParams.get("code")!;
    const first = await tokens(other, code, p.verifier);
    assert.equal(first.status, 200);
    assert.equal((await tokens(other, code, p.verifier)).status, 400);
    assert.equal((await rpc(first.json.access_token, "tools/list")).status, 401, "replay revoked the access token");
  });

  it("MCP initialize, tools/list and tools/call work with the access token", async () => {
    const init = await rpc(access, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } });
    assert.equal(init.status, 200, init.text);
    assert.equal(init.json.result.serverInfo.name, "openbursar");
    const list = await rpc(access, "tools/list", {}, 2);
    const names = list.json.result.tools.map((t: { name: string }) => t.name);
    for (const n of ["overview", "query_sql", "refresh", "list_saved_queries", "q_coffee"]) assert.ok(names.includes(n), `tool ${n}`);
    const ov = await rpc(access, "tools/call", { name: "overview", arguments: {} }, 3);
    assert.deepEqual(JSON.parse(toolText(ov)), { net_worth: 12345, stub: true });
    const sql = await rpc(access, "tools/call", { name: "query_sql", arguments: { sql: "select 1" } }, 4);
    assert.equal(JSON.parse(toolText(sql)).rows[0].one, 1);
    const saved = await rpc(access, "tools/call", { name: "q_coffee", arguments: {} }, 5);
    assert.equal(JSON.parse(toolText(saved)).rows[0].n, 1);
  });

  it("garbage, missing and other-resource tokens get 401; CORS headers are present", async () => {
    assert.equal((await rpc("garbage", "tools/list")).status, 401);
    assert.equal((await rpc(undefined, "tools/list")).status, 401);
    const ok = await rpc(access, "tools/list");
    assert.equal(ok.headers.get("access-control-allow-origin"), "*");
    const pre = await h.client().req("/api/mcp", { method: "OPTIONS", headers: { "access-control-request-method": "POST", origin: "https://claude.ai" }, origin: null });
    assert.ok(pre.status === 200 || pre.status === 204);
  });

  it("the static MCP_TOKEN still works for scripts; a wrong or short one does not", async () => {
    assert.equal((await rpc("static-test-token-0123456789", "tools/list")).status, 200);
    assert.equal((await rpc("static-test-token-012345678X", "tools/list")).status, 401);
  });

  it("records last use and lists the grant (client name, redirect host, last used)", async () => {
    await rpc(access, "tools/list");
    await new Promise((r) => setTimeout(r, 150)); // recorded with waitUntil
    const grants = (await owner.req("/__test/grants")).json as { id: string; clientId: string; clientName: string; redirectHost: string; lastUsedAt: string | null }[];
    const g = grants.find((x) => x.clientId === clientId)!;
    assert.ok(g, "grant listed");
    assert.equal(g.clientName, "Claude (test)");
    assert.equal(g.redirectHost, "claude.ai");
    assert.ok(g.lastUsedAt && Date.now() - Date.parse(g.lastUsedAt) < 120_000, "last used within the last two minutes");
    grantId = g.id;
    const last = await h.db.prepare("select value from fin_settings where key = 'mcp_last_used'").first<{ value: string }>();
    assert.ok(JSON.parse(last!.value).at, "global mcp_last_used is set too (the setup checklist reads it)");
  });

  it("the refresh token grant issues a working access token", async () => {
    const r = await h.client().req("/token", { form: { grant_type: "refresh_token", refresh_token: refresh, client_id: clientId }, origin: null });
    assert.equal(r.status, 200, r.text);
    assert.ok(r.json.access_token);
    assert.equal((await rpc(r.json.access_token, "tools/list")).status, 200);
    refresh = r.json.refresh_token ?? refresh;
    access = r.json.access_token;
  });

  it("a revoked grant gives 401 for its access token and cannot refresh", async () => {
    assert.equal((await rpc(access, "tools/list")).status, 200);
    assert.equal((await owner.req(`/__test/revoke?id=${grantId}`)).status, 200);
    assert.equal((await rpc(access, "tools/list")).status, 401);
    const r = await h.client().req("/token", { form: { grant_type: "refresh_token", refresh_token: refresh, client_id: clientId }, origin: null });
    assert.equal(r.status, 400);
    assert.equal(r.json.error, "invalid_grant");
    const grants = (await owner.req("/__test/grants")).json as { id: string }[];
    assert.equal(grants.some((x) => x.id === grantId), false, "gone from the list");
  });

  it("withSecurityHeaders preserves multiple Set-Cookie headers, immutable redirects, and existing CSP", () => {
    const h1 = new Headers({ "content-type": "text/plain" });
    h1.append("set-cookie", "a=1; Path=/; HttpOnly");
    h1.append("set-cookie", "b=2; Path=/; HttpOnly");
    const wrapped = withSecurityHeaders(new Response("ok", { status: 200, headers: h1 }));
    assert.deepEqual(wrapped.headers.getSetCookie(), ["a=1; Path=/; HttpOnly", "b=2; Path=/; HttpOnly"]);
    assert.equal(wrapped.headers.get("x-content-type-options"), "nosniff");
    assert.equal(wrapped.headers.get("referrer-policy"), "strict-origin-when-cross-origin");
    assert.equal(wrapped.headers.get("x-frame-options"), "DENY");
    assert.equal(wrapped.headers.get("content-security-policy"), "frame-ancestors 'none'");

    const redir = withSecurityHeaders(Response.redirect("https://example.com/login", 302));
    assert.equal(redir.status, 302);
    assert.equal(redir.headers.get("location"), "https://example.com/login");
    assert.equal(redir.headers.get("x-frame-options"), "DENY");

    const custom = withSecurityHeaders(new Response("ok", {
      status: 200,
      headers: { "content-security-policy": "default-src 'none'; frame-ancestors 'none'" },
    }));
    assert.equal(custom.headers.get("content-security-policy"), "default-src 'none'; frame-ancestors 'none'");
  });
});
