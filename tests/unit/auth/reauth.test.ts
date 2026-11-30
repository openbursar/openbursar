// Fresh-auth gate: a guarded test action (tests/unit/auth/entry.ts) is 403 without a recent passkey assertion.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { Client, ORIGIN, PASSPHRASE, startWorker, type Harness } from "../../helpers/worker-harness";
import { VirtualAuthenticator } from "../../helpers/virtual-authenticator";
import { REAUTH_COOKIE, REAUTH_TTL } from "../../../lib/auth/reauth";
import { _forgetResetMemo } from "../../../lib/auth/store";

const RPID = new URL(ORIGIN).hostname;
const now = () => Math.floor(Date.now() / 1000);

async function claim(c: Client, auth: VirtualAuthenticator) {
  const o = await c.req("/auth/register/options", { json: { setupCode: PASSPHRASE } });
  return c.req("/auth/register/verify", { json: { label: "Laptop", response: auth.create(o.json) } });
}
async function login(c: Client, auth: VirtualAuthenticator) {
  const o = await c.req("/auth/login/options", { json: {} });
  return c.req("/auth/login/verify", { json: { response: auth.get(o.json, ORIGIN, RPID) } });
}
async function reauth(c: Client, auth: VirtualAuthenticator) {
  const o = await c.req("/auth/reauth/options", { json: {} });
  assert.equal(o.status, 200);
  return { o, v: await c.req("/auth/reauth/verify", { json: { response: auth.get(o.json, ORIGIN, RPID) } }) };
}
const guarded = (c: Client, at?: number) => c.req("/__test/guarded", { method: "POST", headers: at === undefined ? {} : { "x-test-now": String(at) } });

describe("fresh-auth gate", () => {
  let h: Harness;
  const auth = new VirtualAuthenticator(ORIGIN, RPID);
  before(async () => {
    h = await startWorker();
    assert.equal((await claim(h.client(), auth)).status, 200);
  });
  after(async () => { await h.dispose(); });

  it("guarded action is 403 reauth_required with a valid session and no marker", async () => {
    const c = h.client();
    assert.equal((await login(c, auth)).status, 200);
    const r = await guarded(c);
    assert.equal(r.status, 403);
    assert.deepEqual(r.json, { error: "reauth_required" });
  });

  it("without a session the guarded action is refused as unauthorized", async () => {
    assert.equal((await guarded(h.client())).status, 401);
  });

  it("reauth options require a session and user verification", async () => {
    assert.equal((await h.client().req("/auth/reauth/options", { json: {} })).status, 401);
    const c = h.client();
    await login(c, auth);
    const o = await c.req("/auth/reauth/options", { json: {} });
    assert.equal(o.json.userVerification, "required");
  });

  it("is 200 within 5 minutes of a verified assertion, and 403 again after 5 minutes (injected clock)", async () => {
    const c = h.client();
    await login(c, auth);
    const { v } = await reauth(c, auth);
    assert.equal(v.status, 200);
    assert.ok(c.jar.has(REAUTH_COOKIE));
    assert.equal((await guarded(c)).status, 200);
    assert.equal((await guarded(c, now() + REAUTH_TTL - 30)).status, 200);
    const late = await guarded(c, now() + REAUTH_TTL + 1);
    assert.equal(late.status, 403);
    assert.deepEqual(late.json, { error: "reauth_required" });
  });

  it("a tampered marker, or one with no session, is rejected", async () => {
    const c = h.client();
    await login(c, auth);
    await reauth(c, auth);
    const good = c.jar.get(REAUTH_COOKIE)!;
    const [body, sig] = good.split(".");
    c.jar.set(REAUTH_COOKIE, `${body}.${sig.slice(0, -2)}AA`);
    assert.equal((await guarded(c)).status, 403);
    // marker without a session cookie
    const bare = h.client();
    bare.jar.set(REAUTH_COOKIE, good);
    assert.equal((await guarded(bare)).status, 401);
  });

  it("a failed assertion (wrong challenge) sets no marker", async () => {
    const c = h.client();
    await login(c, auth);
    const o = await c.req("/auth/reauth/options", { json: {} });
    const r = await c.req("/auth/reauth/verify", { json: { response: auth.get({ challenge: "AAAA" }, ORIGIN, RPID) } });
    assert.notEqual(r.status, 200);
    assert.ok(o.status === 200 && !c.jar.has(REAUTH_COOKIE));
    // a login challenge cannot be replayed as a reauth challenge
    const lo = await c.req("/auth/login/options", { json: {} });
    const r2 = await c.req("/auth/reauth/verify", { json: { response: auth.get(lo.json, ORIGIN, RPID) } });
    assert.equal(r2.status, 400);
    assert.equal(c.jar.has(REAUTH_COOKIE), false);
  });
});

describe("fresh-auth marker is bound to the owner id", () => {
  it("the marker of one owner id is rejected after RESET_OWNER", async () => {
    const h = await startWorker();
    try {
      const a1 = new VirtualAuthenticator(ORIGIN, RPID);
      const c1 = h.client();
      assert.equal((await claim(c1, a1)).status, 200);
      await reauth(c1, a1);
      assert.equal((await guarded(c1)).status, 200);
      const oldMarker = c1.jar.get(REAUTH_COOKIE)!;

      // Redeploy with a RESET_OWNER value never seen before: owner and passkeys are wiped on the next request.
      await h.dispose(false);
      _forgetResetMemo();
      const h2 = await startWorker({ persist: h.persist, bindings: { RESET_OWNER: "reset-one-0123456789" } });
      try {
        const c2 = h2.client();
        const a2 = new VirtualAuthenticator(ORIGIN, RPID);
        assert.equal((await c2.req("/")).status, 302, "old owner is gone");
        assert.equal((await claim(c2, a2)).status, 200, "a new owner claims the instance");
        c2.jar.set(REAUTH_COOKIE, oldMarker);
        const r = await guarded(c2);
        assert.equal(r.status, 403, "valid new session, but the old owner's marker");
        assert.deepEqual(r.json, { error: "reauth_required" });
        await reauth(c2, a2);
        assert.equal((await guarded(c2)).status, 200, "a fresh assertion by the new owner works");
      } finally { await h2.dispose(); }
    } finally {
      await h.dispose().catch(() => {});
    }
  });
});
