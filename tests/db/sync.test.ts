import { closeDb, count, resetData, seedDemo, startDb, T, W, today } from "../helpers/db";
import { test, describe, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { decrypt } from "../../lib/crypto";
import { demoProvider } from "../../lib/providers/demo";
import { ProviderError } from "../../lib/providers";
import { ConnectionNotFoundError, createConnection, disconnectConnection, syncAll, syncConnection } from "../../lib/sync";
import { baseBatch, deferred, makeFake } from "../helpers/fake-provider";

const fake = makeFake();
before(async () => { await startDb(); fake.install(); });
beforeEach(async () => { await resetData(); fake.install(); });
after(closeDb);

const demoCtx = () => ({ config: {} as Record<string, never>, today: today(), baseUrl: "" });
const conn = async (id: string) => {
  const r = (await T`select * from fin_connections where id = ${id}`)[0];
  return { ...r, cursor: r.cursor ? JSON.parse(r.cursor) : null } as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
};
const fakeConn = () => createConnection("fake", { externalId: "fake-1", institution: "Fake Bank", secret: "tok-123" });

describe("Demo provider: connect and sync", () => {
  test("first sync loads accounts, transactions, snapshots, holdings, investment activity and recurring streams", async () => {
    const expected = await demoProvider.sync(demoCtx(), { externalId: "x", cursor: null });
    const uniq = <T>(xs: T[], k: (x: T) => string) => new Set(xs.map(k)).size;

    const { id, results } = await seedDemo();
    assert.equal(results.length, 1);
    const r = results[0];
    assert.deepEqual(r.errors, []);
    assert.equal(r.provider, "demo");
    assert.equal(r.institution, "Demo Bank & Brokerage");
    assert.equal(r.accounts, 5);
    assert.equal(r.transactions?.removed, 0);
    assert.equal(r.transactions?.upserted, uniq(expected.transactions!.upsert, (t) => t.externalId));
    assert.equal(r.holdings, 7);
    assert.equal(r.recurring, 7);

    assert.equal(await count("accounts"), 5);
    assert.equal(await count("transactions"), r.transactions!.upserted);
    assert.ok((await count("transactions")) > 500, "13 months of history");
    assert.equal(await count("securities"), 7);
    assert.equal(await count("recurring_streams"), 7);
    assert.equal(await count("investment_transactions"), uniq(expected.investmentTransactions!, (t) => t.externalId));
    assert.equal(
      await count("balance_snapshots"),
      uniq([...expected.balanceHistory!, ...expected.accounts.map((a) => ({ accountExternalId: a.externalId, date: today() }))], (h) => `${h.accountExternalId}|${h.date}`),
    );
    assert.equal(await count("holding_snapshots"), uniq(expected.holdingHistory!, (h) => `${h.accountExternalId}|${h.securityExternalId}|${h.date}`));

    const c = await conn(id);
    assert.equal(c.status, "ok");
    assert.equal(c.error, null);
    assert.ok(c.last_synced_at);
    assert.equal(c.secret_enc, null);
    assert.equal(c.sync_lease, null);
    assert.equal(c.sync_lease_until, null);
    assert.equal(c.cursor.last, today());
    assert.equal(c.cursor.epoch, expected.cursor && (expected.cursor as { epoch: string }).epoch);

    const [run] = await T`select * from fin_sync_runs`;
    assert.equal(run.kind, "connect");
    assert.equal(run.ok, 1);
    assert.ok(run.finished_at);
    assert.equal(run.connection_id, id);
  });

  test("amounts follow the sign convention and transfers are flagged", async () => {
    await seedDemo();
    const [spend] = await T`select count(*) filter (where amount_cents < 0) as out, count(*) filter (where amount_cents > 0) as inn from fin_transactions`;
    assert.ok(spend.out > 0 && spend.inn > 0);
    const [{ n }] = await T`select count(*) as n from fin_transactions where category_provider = 'FOOD_AND_DRINK' and amount_cents >= 0`;
    assert.equal(n, 0, "food and drink is always money out");
    const [{ t }] = await T`select count(*) as t from fin_transactions where is_transfer`;
    assert.ok(t > 0);
    const [{ bad }] = await T`select count(*) as bad from fin_transactions where is_transfer and category_provider not in ('TRANSFER_IN','TRANSFER_OUT','LOAN_PAYMENTS')`;
    assert.equal(bad, 0);
  });

  test("a second sync is incremental and idempotent", async () => {
    const { id, results } = await seedDemo();
    const before = {
      accounts: await count("accounts"), tx: await count("transactions"), snaps: await count("balance_snapshots"),
      hold: await count("holding_snapshots"), inv: await count("investment_transactions"), rec: await count("recurring_streams"),
      sec: await count("securities"),
    };
    const ids = (await T`select id from fin_accounts order by id`).map((r) => r.id);

    const second = (await syncAll("cron", { connectionId: id }))[0];
    assert.deepEqual(second.errors, []);
    // Incremental: only the last few days are re-fetched, not the 13-month history.
    assert.ok(second.transactions!.upserted < 60, `re-fetched ${second.transactions!.upserted}`);
    assert.ok(second.transactions!.upserted < results[0].transactions!.upserted / 10);

    assert.deepEqual({
      accounts: await count("accounts"), tx: await count("transactions"), snaps: await count("balance_snapshots"),
      hold: await count("holding_snapshots"), inv: await count("investment_transactions"), rec: await count("recurring_streams"),
      sec: await count("securities"),
    }, before, "no duplicates");
    assert.deepEqual((await T`select id from fin_accounts order by id`).map((r) => r.id), ids, "account ids are stable");
    const runs = await T`select kind from fin_sync_runs order by id`;
    assert.deepEqual(runs.map((r) => r.kind), ["connect", "cron"]);

    // And a third, for good measure.
    await syncAll("cron", { connectionId: id });
    assert.equal(await count("transactions"), before.tx);
    assert.equal(await count("balance_snapshots"), before.snaps);
  });

  test("createConnection is an upsert on (provider, external_id)", async () => {
    const a = await createConnection("fake", { externalId: "x", institution: "One", secret: "s1" });
    const b = await createConnection("fake", { externalId: "x", institution: null, secret: "s2" });
    assert.equal(a, b);
    assert.equal(await count("connections"), 1);
    const c = await conn(a);
    assert.equal(c.institution_name, "One", "a null institution does not erase the name");
    assert.equal(decrypt(c.secret_enc), "s2");
  });

  test("the provider secret is stored encrypted and round-trips", async () => {
    const id = await fakeConn();
    const c = await conn(id);
    assert.ok(c.secret_enc && !c.secret_enc.includes("tok-123"));
    assert.equal(decrypt(c.secret_enc), "tok-123");
  });
});

describe("applyBatch semantics (via a fake provider)", () => {
  const tx = (externalId: string, amount: number, extra = {}) => ({
    externalId, accountExternalId: "a1", date: "2026-11-01", amount, currency: "USD", description: externalId.toUpperCase(), merchant: externalId, ...extra,
  });

  test("sync never overwrites category_user or note; other fields update", async () => {
    const id = await fakeConn();
    fake.onSync = () => baseBatch({ transactions: { upsert: [tx("t1", -10, { category: "FOOD_AND_DRINK" })] } });
    await syncConnection(id, "connect");
    await T`update fin_transactions set category_user = 'TRAVEL', category_rule = 'RULE', note = 'mine' where external_id = 't1'`;
    fake.onSync = () => baseBatch({ transactions: { upsert: [tx("t1", -12.5, { category: "ENTERTAINMENT", pending: true })] } });
    await syncConnection(id, "cron");
    const [t] = await T`select * from fin_transactions where external_id = 't1'`;
    assert.equal(t.amount_cents, -1250);
    assert.equal(t.category_provider, "ENTERTAINMENT");
    assert.equal(t.pending, 1);
    assert.equal(t.category_user, "TRAVEL");
    // category_rule is owned by the rules engine (recomputed on every sync); no rules exist here.
    assert.equal(t.category_rule, null);
    assert.equal(t.note, "mine");
    const [v] = await T`select category from agent_transactions where id = ${t.id}`;
    assert.equal(v.category, "TRAVEL", "user category wins in the agent view");
  });

  test("removed transactions are deleted; duplicates in a batch collapse (last wins)", async () => {
    const id = await fakeConn();
    fake.onSync = () => baseBatch({ transactions: { upsert: [tx("t1", -1), tx("t2", -2), tx("t2", -3)] } });
    const s = await syncConnection(id, "connect");
    assert.equal(s.transactions?.upserted, 2);
    assert.equal((await T`select amount_cents from fin_transactions where external_id = 't2'`)[0].amount_cents, -300);
    fake.onSync = () => baseBatch({ transactions: { upsert: [], removeExternalIds: ["t1", "nope"] } });
    await syncConnection(id, "webhook");
    assert.deepEqual((await T`select external_id from fin_transactions`).map((r) => r.external_id), ["t2"]);
  });

  test("transactions for unknown accounts are skipped, not fatal", async () => {
    const id = await fakeConn();
    fake.onSync = () => baseBatch({ transactions: { upsert: [tx("t1", -1), tx("t9", -1, { accountExternalId: "ghost" })] } });
    const s = await syncConnection(id, "connect");
    assert.deepEqual(s.errors, []);
    assert.equal(await count("transactions"), 1);
  });

  test("accounts that vanish from a later batch keep their history", async () => {
    const id = await fakeConn();
    fake.onSync = () => baseBatch({ transactions: { upsert: [tx("t1", -1)] } });
    await syncConnection(id, "connect");
    fake.onSync = () => baseBatch({ accounts: [{ externalId: "a2", name: "Other", type: "depository", current: 5 }], transactions: { upsert: [] } });
    await syncConnection(id, "cron");
    assert.equal(await count("accounts"), 2);
    assert.equal(await count("transactions"), 1);
  });

  test("a failing batch rolls back completely: no partial data, cursor unchanged, status error, lease released", async () => {
    const id = await fakeConn();
    fake.onSync = () => baseBatch({ cursor: { n: 1 }, transactions: { upsert: [tx("t1", -1)] } });
    await syncConnection(id, "connect");
    fake.onSync = () => baseBatch({
      accounts: [{ externalId: "a1", name: "Renamed", type: "depository", current: 999 }],
      cursor: { n: 2 },
      transactions: { upsert: [tx("t2", -2), tx("t3", Number.NaN)] },
    });
    const s = await syncConnection(id, "cron");
    assert.ok(s.errors.length > 0);
    const c = await conn(id);
    assert.equal(c.status, "error");
    assert.ok(c.error);
    assert.deepEqual(c.cursor, { n: 1 }, "cursor must not advance past data that was not stored");
    assert.equal(c.sync_lease, null);
    assert.equal((await T`select name from fin_accounts`)[0].name, "Fake Checking", "account update rolled back");
    assert.deepEqual((await T`select external_id from fin_transactions order by external_id`).map((r) => r.external_id), ["t1"]);
  });

  test("a successful sync after a failure clears the error", async () => {
    const id = await fakeConn();
    fake.onSync = () => { throw new Error("bank on fire"); };
    const bad = await syncConnection(id, "cron");
    assert.deepEqual(bad.errors, ["bank on fire"]);
    assert.equal((await conn(id)).status, "error");
    fake.onSync = () => baseBatch();
    await syncConnection(id, "cron");
    const c = await conn(id);
    assert.equal(c.status, "ok");
    assert.equal(c.error, null);
  });

  test("ProviderError: needsReauth sets needs_reauth and shows the hint", async () => {
    const id = await fakeConn();
    fake.onSync = () => { throw new ProviderError("ITEM_LOGIN_REQUIRED: x", "ITEM_LOGIN_REQUIRED", true, "Sign in again."); };
    const s = await syncConnection(id, "cron");
    assert.deepEqual(s.errors, ["Sign in again."]);
    const c = await conn(id);
    assert.equal(c.status, "needs_reauth");
    assert.equal(c.error, "Sign in again.");
  });

  test("a batch with status needs_reauth still stores its data; warnings are kept without failing the sync", async () => {
    const id = await fakeConn();
    fake.onSync = () => baseBatch({ status: "needs_reauth", warnings: ["holdings: oops"], transactions: { upsert: [tx("t1", -1)] } });
    const s = await syncConnection(id, "cron");
    assert.deepEqual(s.errors, ["holdings: oops"]);
    const c = await conn(id);
    assert.equal(c.status, "needs_reauth");
    assert.equal(await count("transactions"), 1);
    fake.onSync = () => baseBatch({ warnings: ["w"] });
    await syncConnection(id, "cron");
    assert.equal((await conn(id)).status, "ok");
  });

  test("syncAll records ok=false when a connection reports errors, and an unknown provider is reported not thrown", async () => {
    const id = await fakeConn();
    fake.onSync = () => { throw new Error("nope"); };
    const res = await syncAll("cron");
    assert.equal(res.length, 1);
    const [run] = await T`select ok, summary from fin_sync_runs`;
    assert.equal(run.ok, 0);
    assert.equal(JSON.parse(run.summary)[0].connection, id);
    await T`update fin_connections set provider = 'does-not-exist' where id = ${id}`;
    const res2 = await syncAll("cron");
    assert.match(res2[0].errors[0], /Unknown provider/);
  });

  test("syncAll with unknown connectionId rejects with ConnectionNotFoundError and inserts no fin_sync_runs row", async () => {
    await assert.rejects(
      syncAll("refresh", { connectionId: "no-such-conn" }),
      (e: unknown) => e instanceof ConnectionNotFoundError && /Connection not found: no-such-conn/.test(e.message),
    );
    assert.equal(await count("sync_runs"), 0);
  });
});

describe("the sync lease", () => {
  test("concurrent calls produce one run plus a queued follow-up, and the follow-up runs", async () => {
    const id = await fakeConn();
    const entered = deferred(), gate = deferred();
    fake.onSync = async (n) => {
      if (n === 1) { entered.resolve(); await gate.promise; }
      return baseBatch({ cursor: { n } });
    };
    const first = syncConnection(id, "cron");
    await entered.promise; // the first run now holds the lease and is inside provider.sync

    const others = await Promise.all([1, 2, 3, 4].map(() => syncConnection(id, "webhook")));
    for (const o of others) assert.match(o.skipped ?? "", /queued a follow-up/);
    assert.ok((await conn(id)).sync_requested_at, "the request is recorded");
    assert.equal(fake.calls.sync, 1, "nobody else ran");

    gate.resolve();
    const result = await first;
    assert.equal(result.skipped, undefined);
    assert.equal(fake.calls.sync, 2, "exactly one follow-up run, however many requests queued");
    const c = await conn(id);
    assert.equal(c.sync_lease, null);
    assert.equal(c.sync_lease_until, null);
    assert.equal(c.sync_requested_at, null);
    assert.deepEqual(c.cursor, { n: 2 }, "the follow-up's data is what is stored");
  });

  test("simultaneous callers: exactly one wins the lease", async () => {
    const id = await fakeConn();
    const gate = deferred();
    fake.onSync = async () => { await gate.promise; return baseBatch(); };
    const all = [0, 1, 2, 3, 4, 5].map(() => syncConnection(id, "webhook"));
    // Give the losers time to return, then release the winner.
    await new Promise((r) => setTimeout(r, 300));
    gate.resolve();
    const res = await Promise.all(all);
    assert.equal(res.filter((r) => !r.skipped).length, 1);
    assert.equal(res.filter((r) => r.skipped).length, 5);
    assert.equal(fake.calls.sync, 2, "one run plus one follow-up");
  });

  test("no request while idle means no follow-up", async () => {
    const id = await fakeConn();
    await syncConnection(id, "cron");
    await syncConnection(id, "cron");
    assert.equal(fake.calls.sync, 2);
  });

  test("an expired lease can be taken over", async () => {
    const id = await fakeConn();
    await T`update fin_connections set sync_lease = ${crypto.randomUUID()}, sync_lease_until = ${Date.now() - 60_000} where id = ${id}`;
    const s = await syncConnection(id, "cron");
    assert.equal(s.skipped, undefined);
    assert.equal(fake.calls.sync, 1);
    assert.equal((await conn(id)).sync_lease, null);
  });

  test("a live lease held elsewhere blocks the run", async () => {
    const id = await fakeConn();
    await T`update fin_connections set sync_lease = ${crypto.randomUUID()}, sync_lease_until = ${Date.now() + 60_000} where id = ${id}`;
    const s = await syncConnection(id, "cron");
    assert.match(s.skipped ?? "", /in progress/);
    assert.equal(fake.calls.sync, 0);
    assert.ok((await conn(id)).sync_lease, "the other holder's lease is untouched");
  });

  test("the lease is released even when the provider throws", async () => {
    const id = await fakeConn();
    fake.onSync = () => { throw new Error("x"); };
    await syncConnection(id, "cron");
    assert.equal((await conn(id)).sync_lease, null);
    fake.onSync = () => baseBatch();
    await syncConnection(id, "cron");
    assert.equal(fake.calls.sync, 2);
  });

  test("a disconnected connection is never synced", async () => {
    const id = await fakeConn();
    await T`update fin_connections set status = 'disconnected' where id = ${id}`;
    const s = await syncConnection(id, "cron");
    assert.ok(s.skipped);
    assert.equal(fake.calls.sync, 0);
    assert.deepEqual(await syncAll("cron"), [], "syncAll skips it too");
  });

  test("requests arriving during every pass are not silently dropped", async () => {
    const id = await fakeConn();
    // Every run queues another request while it is in flight (a webhook storm).
    fake.onSync = async () => { await syncConnection(id, "webhook"); return baseBatch(); };
    await syncConnection(id, "webhook");
    const c = await conn(id);
    assert.equal(c.sync_lease, null);
    assert.ok(fake.calls.sync >= 3, `ran ${fake.calls.sync} times`);
    assert.ok(fake.calls.sync > 3 || c.sync_requested_at !== null, "the last queued request is either run or still recorded");
  });
});

describe("disconnectConnection", () => {
  test("keepHistory: credentials and cursor are wiped, data stays, syncing stops", async () => {
    const { id } = await seedDemo();
    await T`update fin_connections set secret_enc = 'abc' where id = ${id}`;
    const before = { acc: await count("accounts"), tx: await count("transactions"), snaps: await count("balance_snapshots"), hold: await count("holding_snapshots") };
    const r = await disconnectConnection(id, { keepHistory: true });
    assert.deepEqual(r, { removed: true, provider_error: null });
    const c = await conn(id);
    assert.equal(c.status, "disconnected");
    assert.equal(c.secret_enc, null);
    assert.equal(c.cursor, null);
    assert.equal(c.error, null);
    assert.deepEqual({ acc: await count("accounts"), tx: await count("transactions"), snaps: await count("balance_snapshots"), hold: await count("holding_snapshots") }, before);
    // History remains visible to agents; syncing does not resume.
    assert.equal((await T`select count(*) as n from agent_accounts`)[0].n, 5);
    assert.deepEqual(await syncAll("cron"), []);
  });

  test("without keepHistory: the connection and everything under it are deleted", async () => {
    const { id } = await seedDemo();
    const r = await disconnectConnection(id);
    assert.deepEqual(r, { removed: true, provider_error: null });
    for (const t of ["connections", "accounts", "transactions", "balance_snapshots", "holding_snapshots", "investment_transactions", "recurring_streams"]) {
      assert.equal(await count(t), 0, t);
    }
    assert.equal((await T`select count(*) as n from agent_accounts`)[0].n, 0);
  });

  test("other connections are untouched", async () => {
    const a = await seedDemo();
    const b = await seedDemo(); // a second demo household
    assert.notEqual(a.id, b.id);
    const accounts = await count("accounts");
    assert.equal(accounts, 10);
    await disconnectConnection(a.id);
    assert.equal(await count("accounts"), 5);
    assert.equal(await count("connections"), 1);
    assert.equal(await count("accounts", `connection_id = '${b.id}'`), 5);
  });

  test("the provider is told to revoke, with the decrypted secret; its failure is reported but does not block removal", async () => {
    const id = await fakeConn();
    let seen: unknown;
    fake.provider.disconnect = async (_c, ref) => { fake.calls.disconnect++; seen = ref.secret; throw new Error("plaid is down"); };
    const r = await disconnectConnection(id);
    assert.equal(fake.calls.disconnect, 1);
    assert.equal(seen, "tok-123");
    assert.deepEqual(r, { removed: true, provider_error: "plaid is down" });
    assert.equal(await count("connections"), 0);
  });

  test("keepHistory also revokes at the provider", async () => {
    const id = await fakeConn();
    fake.provider.disconnect = async () => { fake.calls.disconnect++; };
    await disconnectConnection(id, { keepHistory: true });
    assert.equal(fake.calls.disconnect, 1);
  });

  test("an unknown id is a no-op", async () => {
    assert.deepEqual(await disconnectConnection("00000000-0000-0000-0000-000000000000"), { removed: false, reason: "not found" });
  });
});
