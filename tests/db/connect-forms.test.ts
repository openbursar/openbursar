// Connect flows through the real owner API (src/web/api.ts) against a real database: SimpleFIN through the generic
// complete endpoint (no island involved), and a fake `redirect` provider: begin -> callback -> complete -> first sync.
import { closeDb, count, resetData, startDb, T } from "../helpers/db";
import { test, describe, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { ownerApi } from "../../src/web/api";
import { errorResponse } from "../../lib/http";
import { PROVIDERS, ProviderError, connectCallbackUrl, type Provider } from "../../lib/providers";

const realFetch = globalThis.fetch;
const NOW = Math.floor(Date.now() / 1000);
const ACCESS = "https://u1:p1@bridge.example.org/simplefin";
const claimToken = Buffer.from("https://bridge.example.org/simplefin/claim/abc").toString("base64");
const app = new Hono();
app.onError((e, c) => errorResponse(e, c));
app.route("/", ownerApi);
const post = (path: string, body: unknown) => app.request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
async function until(cond: () => Promise<boolean>, what: string) {
  for (let i = 0; i < 100; i++) { if (await cond()) return; await new Promise((r) => setTimeout(r, 50)); }
  assert.fail(`timed out waiting for ${what}`);
}

before(startDb);
beforeEach(resetData);
after(async () => { globalThis.fetch = realFetch; await closeDb(); });

describe("SimpleFIN through the generic form endpoint", () => {
  test("setup_token posted as the form would connects and runs the first sync", async () => {
    globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
      if (init?.method === "POST") return new Response(ACCESS, { status: 200 });
      return new Response(JSON.stringify({ errors: [], accounts: [{ id: "chk-1", name: "Everyday Checking", currency: "USD", balance: "100.00", "balance-date": NOW, org: { name: "Bank" }, transactions: [] }] }), { status: 200 });
    }) as typeof fetch;
    const res = await post("/connect/simplefin/complete", { setup_token: claimToken });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { ok: boolean; connection_id: string };
    assert.equal(body.ok, true);
    await until(async () => (await count("accounts")) === 1, "first sync");
    const [c] = await T`select provider, secret_enc from fin_connections where id = ${body.connection_id}`;
    assert.equal(c.provider, "simplefin");
    assert.ok(c.secret_enc && !String(c.secret_enc).includes("bridge.example.org"), "the access URL is stored encrypted");
  });

  test("a bad token is reported as an error the form shows", async () => {
    const res = await post("/connect/simplefin/complete", { setup_token: "not a token!" });
    assert.ok(res.status >= 400, `status ${res.status}`);
    assert.match(((await res.json()) as { error: string }).error, /setup token/i);
    assert.equal(await count("connections"), 0);
  });
});

describe("redirect provider", () => {
  let begun: { baseUrl: string; options?: Record<string, unknown> } | undefined;
  const fake: Provider<unknown> = {
    id: "fakeredirect", name: "Fake Redirect", description: "test",
    capabilities: { transactions: false, holdings: false, webhooks: false },
    connect: { kind: "redirect" },
    fields: [{ key: "region", label: "Region" }],
    async begin(ctx, input) {
      begun = { baseUrl: ctx.baseUrl, options: input.options };
      return { token: "t1", redirectUri: `https://provider.example/authorize?cb=${encodeURIComponent(connectCallbackUrl(ctx.baseUrl, "fakeredirect"))}` };
    },
    async complete(_ctx, payload) {
      if (payload.code !== "good") throw new ProviderError("The provider refused the code.", "BAD_CODE");
      return { externalId: `fr-${String(payload.code)}`, institution: "Fake Redirect Bank", secret: "tok-secret" };
    },
    async sync(_ctx, conn) {
      assert.equal(conn.secret, "tok-secret");
      return { accounts: [{ externalId: "fr1", name: "Redirected", type: "depository", currency: "USD", current: 42, available: 42 }], cursor: { n: 1 } };
    },
  };
  before(() => { if (!PROVIDERS.includes(fake)) PROVIDERS.push(fake); });
  after(() => { const i = PROVIDERS.indexOf(fake); if (i >= 0) PROVIDERS.splice(i, 1); });

  test("begin returns the redirect, the callback completes it and the first sync runs", async () => {
    const b = await post("/connect/fakeredirect/begin", { options: { region: "eu" } });
    assert.equal(b.status, 200);
    const out = (await b.json()) as { token: string; redirectUri: string };
    assert.match(out.redirectUri, /^https:\/\/provider\.example\/authorize\?cb=/);
    assert.match(decodeURIComponent(out.redirectUri), /\/api\/connect\/fakeredirect\/callback$/);
    assert.deepEqual(begun?.options, { region: "eu" });

    const cb = await app.request("/connect/fakeredirect/callback?code=good&state=s");
    assert.equal(cb.status, 303);
    assert.match(cb.headers.get("location")!, /^\/settings\?connected=1/);
    await until(async () => (await count("accounts")) === 1, "first sync");
    const [c] = await T`select provider, institution_name, status from fin_connections`;
    assert.deepEqual([c.provider, c.institution_name, c.status], ["fakeredirect", "Fake Redirect Bank", "ok"]);
    const [a] = await T`select name, current_balance from agent_accounts`;
    assert.equal(a.name, "Redirected");
  });

  test("a failed completion redirects to Settings with the message and creates nothing", async () => {
    const cb = await app.request("/connect/fakeredirect/callback?code=bad");
    assert.equal(cb.status, 303);
    const loc = cb.headers.get("location")!;
    assert.match(loc, /connect_error=The%20provider%20refused%20the%20code\./);
    assert.equal(await count("connections"), 0);
  });

  test("the callback refuses providers that are not redirect providers", async () => {
    const cb = await app.request("/connect/simplefin/callback?code=good");
    assert.equal(cb.status, 303);
    assert.match(cb.headers.get("location")!, /connect_error=/);
    assert.equal(await count("connections"), 0);
    const unknown = await app.request("/connect/nope/callback");
    assert.match(unknown.headers.get("location")!, /connect_error=/);
  });
});
