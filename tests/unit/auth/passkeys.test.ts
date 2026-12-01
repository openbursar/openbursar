// Owner claim, passkey ceremonies (virtual authenticator), sessions, recovery. Runs the real Worker in Miniflare.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { Client, ORIGIN, PASSPHRASE, startWorker, type Harness } from "../../helpers/worker-harness";
import { VirtualAuthenticator } from "../../helpers/virtual-authenticator";
import { SESSION_COOKIE, sign } from "../../../lib/auth/core";

const RPID = new URL(ORIGIN).hostname;

async function claim(c: Client, auth: VirtualAuthenticator, code = PASSPHRASE, label = "Laptop") {
  const o = await c.req("/auth/register/options", { json: { setupCode: code } });
  if (o.status !== 200) return o;
  return c.req("/auth/register/verify", { json: { label, response: auth.create(o.json) } });
}
async function login(c: Client, auth: VirtualAuthenticator, credId?: string) {
  const o = await c.req("/auth/login/options", { json: {} });
  assert.equal(o.status, 200);
  return c.req("/auth/login/verify", { json: { response: auth.get(o.json, ORIGIN, RPID, credId) } });
}

describe("owner claim", () => {
  let h: Harness;
  before(async () => { h = await startWorker(); });
  after(async () => { await h.dispose(); });

  it("gates the dashboard and shows the public login page while unclaimed", async () => {
    const c = h.client();
    const r = await c.req("/");
    assert.equal(r.status, 302);
    assert.match(r.headers.get("location")!, /\/login\?next=%2F$/);
    assert.match((await c.req("/login")).text, /DASHBOARD \/login/);
    assert.equal((await c.req("/api/connections", { method: "GET" })).status, 401);
    assert.equal((await c.req("/auth/login/options", { json: {} })).status, 409, "no owner yet: nothing to sign in to");
  });

  it("rejects a wrong setup code, then locks out after 5 tries (even for the right code)", async () => {
    const c = h.client();
    for (let i = 0; i < 5; i++) assert.equal((await c.req("/auth/register/options", { json: { setupCode: "wrong-code-" + i } })).status, 403);
    const sixth = await c.req("/auth/register/options", { json: { setupCode: "wrong-code-again" } });
    assert.equal(sixth.status, 429);
    assert.equal((await c.req("/auth/register/options", { json: { setupCode: PASSPHRASE } })).status, 429, "the right code is also refused while locked");
    // the window is stored in D1; expire it and the right code works again
    await h.db.prepare("update fin_settings set value = json_set(value, '$.since', 0) where key = 'setup_fail'").run();
    assert.equal((await c.req("/auth/register/options", { json: { setupCode: PASSPHRASE } })).status, 200);
  });

  it("parallel wrong guesses cannot exceed the limit", async () => {
    await h.db.prepare("delete from fin_settings").run();
    const c = h.client();
    const rs = await Promise.all(Array.from({ length: 20 }, (_, i) => c.req("/auth/register/options", { json: { setupCode: "guess-number-" + i } })));
    assert.equal(rs.filter((r) => r.status === 403).length, 5);
    assert.equal(rs.filter((r) => r.status === 429).length, 15);
    await h.db.prepare("delete from fin_settings").run();
  });

  it("two racing claims: exactly one wins", async () => {
    const [c1, c2] = [h.client(), h.client()];
    const [a1, a2] = [new VirtualAuthenticator(ORIGIN, RPID), new VirtualAuthenticator(ORIGIN, RPID)];
    const [o1, o2] = await Promise.all([c1.req("/auth/register/options", { json: { setupCode: PASSPHRASE } }), c2.req("/auth/register/options", { json: { setupCode: PASSPHRASE } })]);
    assert.equal(o1.status, 200); assert.equal(o2.status, 200);
    const [v1, v2] = await Promise.all([
      c1.req("/auth/register/verify", { json: { label: "one", response: a1.create(o1.json) } }),
      c2.req("/auth/register/verify", { json: { label: "two", response: a2.create(o2.json) } }),
    ]);
    assert.deepEqual([v1.status, v2.status].sort(), [200, 409]);
    const loser = v1.status === 409 ? c1 : c2;
    assert.equal(loser.jar.has(SESSION_COOKIE), false, "the loser gets no session");
    const n = await h.db.prepare("select (select count(*) from fin_owner) m, (select count(*) from fin_passkeys) p").first<{ m: number; p: number }>();
    assert.deepEqual({ ...n }, { m: 1, p: 1 });
  });

  it("the setup code is dead once an owner exists", async () => {
    const r = await h.client().req("/auth/register/options", { json: { setupCode: PASSPHRASE } });
    assert.equal(r.status, 401);
  });
});

describe("passkey sign-in, sessions, management", () => {
  let h: Harness;
  const auth = new VirtualAuthenticator(ORIGIN, RPID);
  before(async () => {
    h = await startWorker();
    const r = await claim(h.client(), auth);
    assert.equal(r.status, 200);
  });
  after(async () => { await h.dispose(); });

  it("signs in with the passkey and reaches the dashboard; the cookie is HttpOnly, Secure, SameSite=Lax", async () => {
    const c = h.client();
    const lo = await c.req("/auth/login/options", { json: {} });
    assert.equal(lo.json.rpId, RPID);
    const r = await c.req("/auth/login/verify", { json: { response: auth.get(lo.json) } });
    assert.equal(r.status, 200);
    const sc = r.headers.getSetCookie().find((x) => x.startsWith(SESSION_COOKIE + "="))!;
    assert.match(sc, /HttpOnly/); assert.match(sc, /Secure/); assert.match(sc, /SameSite=Lax/); assert.match(sc, /Path=\//);
    assert.doesNotMatch(sc, /Domain=/);
    const d = await c.req("/spending");
    assert.equal(d.status, 200);
    assert.match(d.text, /DASHBOARD \/spending/);
  });

  it("rejects a regressing counter, a foreign origin, and cross-origin POSTs", async () => {
    const c = h.client();
    const id = auth.ids()[0];
    // counter went backwards
    let lo = await c.req("/auth/login/options", { json: {} });
    const good = auth.get(lo.json);
    assert.equal((await c.req("/auth/login/verify", { json: { response: good } })).status, 200);
    lo = await c.req("/auth/login/options", { json: {} });
    auth.setCounter(id, 0);
    const bad = auth.get(lo.json);
    const r = await c.req("/auth/login/verify", { json: { response: bad } });
    assert.equal(r.status, 401);
    // fix the authenticator's counter so later tests work
    auth.setCounter(id, 50);
    // assertion made for another origin
    lo = await c.req("/auth/login/options", { json: {} });
    assert.equal((await c.req("/auth/login/verify", { json: { response: auth.get(lo.json, "https://evil.example") } })).status, 401);
    // cross-origin POST (CSRF)
    assert.equal((await c.req("/auth/login/options", { json: {}, origin: "https://evil.example" })).status, 403);
    assert.equal((await c.req("/auth/logout", { method: "POST", origin: null })).status, 403, "missing Origin is refused too");
    // a verify without the challenge cookie
    const fresh = h.client();
    const lo2 = await c.req("/auth/login/options", { json: {} });
    assert.equal((await fresh.req("/auth/login/verify", { json: { response: auth.get(lo2.json) } })).status, 400);
  });

  it("an unknown passkey cannot sign in", async () => {
    const stranger = new VirtualAuthenticator(ORIGIN, RPID);
    const c = h.client();
    const o = await c.req("/auth/login/options", { json: {} });
    // register it on a throwaway authenticator, never with the server
    stranger.create({ challenge: "x", user: { id: "AQ" } });
    assert.equal((await c.req("/auth/login/verify", { json: { response: stranger.get(o.json) } })).status, 401);
  });

  it("adding a passkey needs a session; the new one signs in; the list keeps at least one", async () => {
    const anon = h.client();
    assert.equal((await anon.req("/auth/register/options", { json: {} })).status, 401);
    const c = h.client();
    assert.equal((await login(c, auth)).status, 200);
    const o = await c.req("/auth/register/options", { json: {} });
    assert.equal(o.status, 200);
    assert.equal(o.json.excludeCredentials.length, 1, "existing passkeys are excluded");
    const auth2 = new VirtualAuthenticator(ORIGIN, RPID);
    const v = await c.req("/auth/register/verify", { json: { label: "Phone", response: auth2.create(o.json) } });
    assert.equal(v.status, 200);
    assert.equal(v.json.claimed, false);
    const c2 = h.client();
    assert.equal((await login(c2, auth2)).status, 200, "login with the second passkey");
    const rows = (await h.db.prepare("select label from fin_passkeys order by created_at").all<{ label: string }>()).results.map((r) => r.label);
    assert.deepEqual(rows, ["Laptop", "Phone"]);
  });

  it("a registration challenge cannot be used by someone without a session (add-passkey ceremony)", async () => {
    const c = h.client();
    await login(c, auth);
    const o = await c.req("/auth/register/options", { json: {} });
    const thief = h.client();
    thief.jar.set("__Host-ob_chal", c.jar.get("__Host-ob_chal")!);
    const a3 = new VirtualAuthenticator(ORIGIN, RPID);
    assert.equal((await thief.req("/auth/register/verify", { json: { label: "evil", response: a3.create(o.json) } })).status, 401);
  });

  it("sign out clears the session; a form post gets a redirect", async () => {
    const c = h.client();
    await login(c, auth);
    assert.equal((await c.req("/")).status, 200);
    const r = await c.req("/auth/logout", { form: {} });
    assert.equal(r.status, 303);
    assert.equal(r.headers.get("location"), "/login");
    assert.equal(c.jar.has(SESSION_COOKIE), false);
    assert.equal((await c.req("/")).status, 302);
  });

  it("session tampering: bad signature, wrong key, expired, other owner", async () => {
    const c = h.client();
    await login(c, auth);
    const good = c.jar.get(SESSION_COOKIE)!;
    const [body, sig] = good.split(".");
    const probe = async (cookie: string) => { const x = h.client(); x.jar.set(SESSION_COOKIE, cookie); return (await x.req("/")).status; };
    assert.equal(await probe(good), 200);
    assert.equal(await probe(body + "." + sig.slice(0, -2) + (sig.endsWith("AA") ? "BB" : "AA")), 302, "flipped signature");
    const payload = JSON.parse(Buffer.from(body, "base64url").toString());
    const forged = Buffer.from(JSON.stringify({ ...payload, sub: "someone-else" })).toString("base64url");
    assert.equal(await probe(forged + "." + sig), 302, "payload changed, signature kept");
    assert.equal(await probe(body), 302, "no signature");
    assert.equal(await probe("garbage"), 302);
    const env = { OWNER_PASSPHRASE: PASSPHRASE };
    const now = Math.floor(Date.now() / 1000);
    assert.equal(await probe(await sign({ OWNER_PASSPHRASE: "a different passphrase entirely" }, "session", { sub: payload.sub, exp: now + 999, iat: now })), 302, "signed with another key");
    assert.equal(await probe(await sign(env, "challenge", { sub: payload.sub, exp: now + 999, iat: now })), 302, "right key, wrong HKDF info (challenge key)");
    assert.equal(await probe(await sign(env, "session", { sub: payload.sub, exp: now - 5, iat: now - 100 })), 302, "expired");
    assert.equal(await probe(await sign(env, "session", { sub: "0123", exp: now + 999, iat: now })), 302, "validly signed but not the owner");
    assert.equal(await probe(await sign(env, "session", { sub: payload.sub, exp: now + 999, iat: now - 90 * 86400 })), 302, "past the absolute lifetime");
  });

  it("rolling expiry: a session in its last days is renewed, a fresh one is not", async () => {
    const c = h.client();
    await login(c, auth);
    const fresh = await c.req("/");
    assert.equal(fresh.headers.getSetCookie().some((x) => x.startsWith(SESSION_COOKIE)), false, "no cookie churn on every request");
    const env = { OWNER_PASSPHRASE: PASSPHRASE };
    const now = Math.floor(Date.now() / 1000);
    const sub = JSON.parse(Buffer.from(c.jar.get(SESSION_COOKIE)!.split(".")[0], "base64url").toString()).sub;
    const old = h.client();
    old.jar.set(SESSION_COOKIE, await sign(env, "session", { sub, exp: now + 86400, iat: now - 6 * 86400 }));
    const r = await old.req("/");
    assert.equal(r.status, 200);
    const renewed = r.headers.getSetCookie().find((x) => x.startsWith(SESSION_COOKIE + "="));
    assert.ok(renewed, "Set-Cookie with a new expiry");
    const p = JSON.parse(Buffer.from(old.jar.get(SESSION_COOKIE)!.split(".")[0], "base64url").toString());
    assert.ok(p.exp - now > 6 * 86400, "pushed out by about 7 days");
    assert.equal(p.iat, now - 6 * 86400, "first sign-in time is kept (hard cap)");
  });

  it("internal x-ob-* headers from outside never reach the dashboard", async () => {
    const c = h.client();
    await login(c, auth);
    const r = await c.req("/", { headers: { "x-ob-consent": "forged" } });
    assert.match(r.text, /x-ob-consent=-$/);
  });

  it("the last passkey cannot be removed (it would lock the owner out)", async () => {
    const { removePasskey } = await import("../../../lib/auth/store");
    const ids = (await h.db.prepare("select credential_id from fin_passkeys").all<{ credential_id: string }>()).results.map((r) => r.credential_id);
    assert.equal(ids.length, 2);
    // the store takes any D1Like; Miniflare's binding is one
    assert.equal(await removePasskey(h.db as never, ids[0]), true);
    assert.equal(await removePasskey(h.db as never, ids[1]), false);
  });
});

describe("browser timezone capture on passkey verify", () => {
  const readTz = async (h: Harness) => {
    const row = await h.db.prepare("select value from fin_settings where key = 'timezone'").first<{ value: string | null }>();
    return row?.value ? JSON.parse(row.value) : undefined;
  };

  it("successful first registration stores timezone once and subsequent login does not overwrite", async () => {
    const h = await startWorker();
    const auth = new VirtualAuthenticator(ORIGIN, RPID);
    try {
      const c = h.client();
      const o = await c.req("/auth/register/options", { json: { setupCode: PASSPHRASE } });
      assert.equal(o.status, 200);
      const reg = await c.req("/auth/register/verify", {
        json: { label: "Laptop", response: auth.create(o.json), timezone: "America/New_York" },
      });
      assert.equal(reg.status, 200);
      assert.deepEqual(reg.json, { ok: true, claimed: true });
      assert.equal(await readTz(h), "America/New_York");

      const lo = await c.req("/auth/login/options", { json: {} });
      const logRes = await c.req("/auth/login/verify", {
        json: { response: auth.get(lo.json), timezone: "Europe/London" },
      });
      assert.equal(logRes.status, 200);
      assert.equal(await readTz(h), "America/New_York");
    } finally {
      await h.dispose();
    }
  });

  it("failed login stores nothing; invalid timezone on successful login leaves setting unset; valid login captures once", async () => {
    const h = await startWorker();
    const auth = new VirtualAuthenticator(ORIGIN, RPID);
    try {
      const r = await claim(h.client(), auth);
      assert.equal(r.status, 200);
      assert.equal(await readTz(h), undefined);

      // Failed login (bad assertion for wrong origin) with valid timezone stores nothing.
      const cFail = h.client();
      const loFail = await cFail.req("/auth/login/options", { json: {} });
      const badLogin = await cFail.req("/auth/login/verify", {
        json: { response: auth.get(loFail.json, "https://evil.example"), timezone: "America/New_York" },
      });
      assert.equal(badLogin.status, 401);
      assert.equal(await readTz(h), undefined);

      // Successful login with invalid timezone leaves setting unset and response unchanged.
      const cBadTz = h.client();
      const loBadTz = await cBadTz.req("/auth/login/options", { json: {} });
      const okBadTz = await cBadTz.req("/auth/login/verify", {
        json: { response: auth.get(loBadTz.json), timezone: "Not/AZone" },
      });
      assert.equal(okBadTz.status, 200);
      assert.deepEqual(okBadTz.json, { ok: true });
      assert.ok(cBadTz.jar.has(SESSION_COOKIE));
      assert.equal(await readTz(h), undefined);

      // Successful login with valid timezone captures it once.
      const cOk = h.client();
      const loOk = await cOk.req("/auth/login/options", { json: {} });
      const okTz = await cOk.req("/auth/login/verify", {
        json: { response: auth.get(loOk.json), timezone: "America/Chicago" },
      });
      assert.equal(okTz.status, 200);
      assert.equal(await readTz(h), "America/Chicago");

      // Subsequent login with another valid timezone does not overwrite.
      const cNext = h.client();
      const loNext = await cNext.req("/auth/login/options", { json: {} });
      const nextTz = await cNext.req("/auth/login/verify", {
        json: { response: auth.get(loNext.json), timezone: "Asia/Tokyo" },
      });
      assert.equal(nextTz.status, 200);
      assert.equal(await readTz(h), "America/Chicago");
    } finally {
      await h.dispose();
    }
  });
});
