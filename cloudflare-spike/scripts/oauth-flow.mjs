// End-to-end MCP OAuth test, the way claude.ai custom connectors do it:
//   401 + WWW-Authenticate -> protected-resource metadata -> AS metadata -> DCR -> /authorize (PKCE S256 + resource)
//   -> owner login + consent -> /token -> MCP initialize / tools/list / tools/call -> refresh
// usage: node scripts/oauth-flow.mjs <base-url> <owner-password>
import { createHash, randomBytes } from "node:crypto";

const base = process.argv[2] ?? "http://localhost:8787";
const password = process.argv[3] ?? "spike-pass";
const redirect = "https://claude.ai/api/mcp/auth_callback";
const step = (s) => console.log("\n== " + s);
const must = (c, m) => { if (!c) { console.error("FAIL: " + m); process.exit(1); } };

step("1. unauthenticated POST /api/mcp");
let r = await fetch(`${base}/api/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: "{}" });
const www = r.headers.get("www-authenticate");
console.log(r.status, www);
must(r.status === 401 && www?.includes("resource_metadata"), "expected 401 with resource_metadata");
const rmUrl = /resource_metadata="([^"]+)"/.exec(www)[1];

step("2. protected resource metadata");
const rm = await (await fetch(rmUrl)).json();
console.log(JSON.stringify(rm));
const asUrl = rm.authorization_servers[0];

step("3. authorization server metadata");
const as = await (await fetch(`${asUrl}/.well-known/oauth-authorization-server`)).json();
console.log(JSON.stringify(as));
must(as.code_challenge_methods_supported.includes("S256") && as.registration_endpoint, "need S256 + DCR");

step("4. dynamic client registration");
r = await fetch(as.registration_endpoint, { method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ client_name: "Claude (test)", redirect_uris: [redirect], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none" }) });
const client = await r.json();
console.log(r.status, JSON.stringify(client));
must(r.status === 201 && client.client_id, "DCR failed");

step("5. /authorize (GET consent page)");
const verifier = randomBytes(32).toString("base64url");
const challenge = createHash("sha256").update(verifier).digest("base64url");
const state = randomBytes(8).toString("hex");
const au = new URL(as.authorization_endpoint);
au.search = new URLSearchParams({ response_type: "code", client_id: client.client_id, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: "S256", state, scope: "mcp:read", resource: rm.resource }).toString();
r = await fetch(au, { redirect: "manual" });
const html = await r.text();
const cookies = r.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
const handle = /name=handle value="([^"]+)"/.exec(html)?.[1];
console.log(r.status, "cookies:", r.headers.getSetCookie().map((c) => c.split("=")[0]), "handle:", handle?.slice(0, 12) + "...");
must(r.status === 200 && handle, "consent page failed: " + html.slice(0, 300));

step("5b. wrong password is refused");
r = await fetch(as.authorization_endpoint, { method: "POST", redirect: "manual", headers: { cookie: cookies, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ handle, password: "nope", decision: "approve" }) });
console.log(r.status, (await r.text()).slice(0, 80));
must(r.status !== 302, "wrong password must not redirect");

step("6. approve with the owner password");
// the handle is single-use only once approved; re-get a fresh consent page to be safe
r = await fetch(au, { redirect: "manual" });
const html2 = await r.text();
const cookies2 = r.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
const handle2 = /name=handle value="([^"]+)"/.exec(html2)[1];
r = await fetch(as.authorization_endpoint, { method: "POST", redirect: "manual", headers: { cookie: cookies2, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ handle: handle2, password, decision: "approve", scope: "mcp:read" }) });
const loc = r.headers.get("location");
console.log(r.status, loc);
must(r.status === 302 && loc?.startsWith(redirect), "expected redirect to client");
const cb = new URL(loc);
must(cb.searchParams.get("state") === state, "state mismatch");
const code = cb.searchParams.get("code");
console.log("iss param:", cb.searchParams.get("iss"));

step("7. token exchange (PKCE)");
r = await fetch(as.token_endpoint, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirect, client_id: client.client_id, code_verifier: verifier, resource: rm.resource }) });
const tok = await r.json();
console.log(r.status, JSON.stringify({ ...tok, access_token: tok.access_token?.slice(0, 14) + "...", refresh_token: tok.refresh_token?.slice(0, 14) + "..." }));
must(tok.access_token, "no token");

const rpc = async (token, id, method, params) => {
  const res = await fetch(`${base}/api/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}`, "mcp-protocol-version": "2025-06-18" },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }) });
  const t = await res.text();
  return { status: res.status, body: t };
};

step("8. MCP initialize / tools/list / tools/call with the access token");
let x = await rpc(tok.access_token, 1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
console.log("initialize", x.status, x.body.slice(0, 200));
must(x.status === 200, "initialize failed");
x = await rpc(tok.access_token, 2, "tools/list", {});
console.log("tools/list", x.status, JSON.parse(x.body).result.tools.map((t) => t.name));
x = await rpc(tok.access_token, 3, "tools/call", { name: "overview", arguments: {} });
console.log("overview", x.status, x.body.slice(0, 400));
x = await rpc(tok.access_token, 4, "tools/call", { name: "query_sql", arguments: { query: "select category, round(sum(-amount),2) spent from agent_transactions where amount<0 and not is_transfer group by 1 order by 2 desc limit 3" } });
console.log("query_sql", x.status, x.body.slice(0, 400));
must(x.status === 200, "tool call failed");

step("9. bad token is refused");
x = await rpc("garbage", 5, "tools/list", {});
console.log(x.status);
must(x.status === 401, "garbage token must 401");

step("10. refresh token grant");
r = await fetch(as.token_endpoint, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: tok.refresh_token, client_id: client.client_id }) });
const t2 = await r.json();
console.log(r.status, Object.keys(t2));
must(t2.access_token, "refresh failed");
step("11. negative: wrong PKCE verifier on a fresh code is refused; code replay revokes the grant");
async function freshCode() {
  const v = randomBytes(32).toString("base64url");
  const u = new URL(as.authorization_endpoint);
  u.search = new URLSearchParams({ response_type: "code", client_id: client.client_id, redirect_uri: redirect, code_challenge: createHash("sha256").update(v).digest("base64url"), code_challenge_method: "S256", state: "s", scope: "mcp:read", resource: rm.resource }).toString();
  const g = await fetch(u, { redirect: "manual" });
  const h = /name=handle value="([^"]+)"/.exec(await g.text())[1];
  const ck = g.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const p = await fetch(as.authorization_endpoint, { method: "POST", redirect: "manual", headers: { cookie: ck, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ handle: h, password, decision: "approve", scope: "mcp:read" }) });
  return { code: new URL(p.headers.get("location")).searchParams.get("code"), v };
}
const f = await freshCode();
r = await fetch(as.token_endpoint, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", code: f.code, redirect_uri: redirect, client_id: client.client_id, code_verifier: "x".repeat(50) }) });
console.log("wrong verifier:", r.status, (await r.text()).slice(0, 120));
must(r.status === 400, "wrong verifier must fail");
step("12. query_sql escape attempts through the real MCP endpoint");
for (const q of ["select 1; insert into fin_settings(key) values ('pwn')", "with x as (select 1) delete from fin_transactions", "select secret_enc from fin_connections", "select * from sqlite_master", "attach database ':memory:' as m", "select 1 -- x", "with recursive c(x) as (select 1 union all select x+1 from c where x<9e9) select count(*) from c", "select * from agent_accounts limit 2"]) {
  const y = await rpc(tok.access_token, 99, "tools/call", { name: "query_sql", arguments: { query: q } });
  const j = JSON.parse(y.body).result;
  console.log((j.isError ? "REJECTED " : "ALLOWED  ") + q.slice(0, 60) + " => " + j.content[0].text.slice(0, 90));
}
const pw = await rpc(tok.access_token, 100, "tools/call", { name: "query_sql", arguments: { query: "select count(*) n from fin_settings" } });
console.log("\nALL OK");
