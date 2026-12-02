// K1: owner-side transaction writes (lib/transactions.ts), review state, the `reviewed` filter, sync behaviour and the
// agent/MCP surface. Runs on D1 (npm test) and node:sqlite (test:node).
import { closeDb, resetData, seedDemo, startDb, T, W } from "../helpers/db";
import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { buildServer } from "../../lib/mcp";
import { serveMcp } from "../../src/mcp-endpoint";
import { createConnection, syncConnection } from "../../lib/sync";
import { baseBatch, makeFake } from "../helpers/fake-provider";
import { createCategory, listCategories } from "../../lib/categories";
import { bindEnv, getEnv } from "../../lib/db";
import { searchTransactions } from "../../lib/queries";
import { countUnreviewed, MAX_BATCH, setTransactionCategories, setTransactionsReviewed } from "../../lib/transactions";

const fake = makeFake();
before(async () => { await startDb(); fake.install(); });
after(closeDb);
beforeEach(async () => { await resetData(); await W`delete from fin_categories where builtin = 0`; fake.install(); });

const tx = (externalId: string, amount: number, extra = {}) => ({
  externalId, accountExternalId: "a1", date: "2026-11-01", amount, currency: "USD", description: externalId.toUpperCase(), merchant: externalId, ...extra,
});
const reviewedAt = async (ext: string) => (await T`select reviewed_at from fin_transactions where external_id = ${ext}`)[0].reviewed_at as string | null;
const idOf = async (ext: string) => String((await T`select id from fin_transactions where external_id = ${ext}`)[0].id);

async function seedSmall() {
  const id = await createConnection("fake", { externalId: "fake-1", institution: "Fake Bank", secret: "tok" });
  fake.onSync = () => baseBatch({ transactions: { upsert: [tx("t1", -10), tx("t2", -20), tx("t3", -30), tx("t4", -40)] } });
  await syncConnection(id, "connect");
  return id;
}

const ISO_UTC_RE = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/;

describe("review state and sync", () => {
  test("first import marks transactions reviewed; subsequent sync leaves new ones unreviewed and preserves existing reviewed_at", async () => {
    const id = await seedSmall();
    for (const ext of ["t1", "t2", "t3", "t4"]) {
      assert.match((await reviewedAt(ext))!, ISO_UTC_RE, `${ext} reviewed on first import`);
    }
    assert.equal(await countUnreviewed(), 0);

    const t1Stamp = await reviewedAt("t1");
    // Owner manually un-reviews t2; subsequent sync must preserve both t1's timestamp and t2's null.
    await setTransactionsReviewed([await idOf("t2")], false);
    assert.equal(await reviewedAt("t2"), null);

    fake.onSync = () => baseBatch({ transactions: { upsert: [tx("t1", -11.5, { pending: true }), tx("t2", -20), tx("t5", -5)] } });
    await syncConnection(id, "cron");
    assert.equal((await T`select amount_cents from fin_transactions where external_id = 't1'`)[0].amount_cents, -1150, "the row did change");
    assert.equal(await reviewedAt("t1"), t1Stamp);
    assert.equal(await reviewedAt("t2"), null);
    assert.equal(await reviewedAt("t5"), null);
  });

  test("a brand-new account added in a later sync has its first batch marked reviewed", async () => {
    const id = await seedSmall();
    fake.onSync = () => ({
      accounts: [
        { externalId: "a1", name: "Fake Checking", type: "depository", currency: "USD", current: 100, available: 100 },
        { externalId: "a2", name: "Fake Savings", type: "depository", currency: "USD", current: 500, available: 500 },
      ],
      cursor: { n: 2 },
      transactions: {
        upsert: [
          tx("t5", -5),
          tx("s1", -15, { accountExternalId: "a2" }),
          tx("s2", -25, { accountExternalId: "a2" }),
        ],
      },
    });
    await syncConnection(id, "cron");
    assert.equal(await reviewedAt("t5"), null, "existing account's new transaction is unreviewed");
    assert.match((await reviewedAt("s1"))!, ISO_UTC_RE, "new account's first batch is reviewed");
    assert.match((await reviewedAt("s2"))!, ISO_UTC_RE, "new account's first batch is reviewed");
    assert.equal(await countUnreviewed(), 1);
  });

  test("Plaid PRODUCT_NOT_READY: account created with no transactions, then first tx batch is marked reviewed", async () => {
    const id = await createConnection("fake", { externalId: "fake-pnr", institution: "Fake Bank", secret: "tok" });
    fake.onSync = () => baseBatch({ transactions: undefined });
    await syncConnection(id, "connect");
    assert.equal(await countUnreviewed(), 0);

    fake.onSync = () => baseBatch({ transactions: { upsert: [tx("t1", -10), tx("t2", -20)] } });
    await syncConnection(id, "webhook");
    assert.match((await reviewedAt("t1"))!, ISO_UTC_RE);
    assert.match((await reviewedAt("t2"))!, ISO_UTC_RE);
    assert.equal(await countUnreviewed(), 0);

    fake.onSync = () => baseBatch({ transactions: { upsert: [tx("t3", -30)] } });
    await syncConnection(id, "cron");
    assert.equal(await reviewedAt("t3"), null);
    assert.equal(await countUnreviewed(), 1);
  });

  test("demo seed marks all initial transactions reviewed (countUnreviewed === 0)", async () => {
    await seedDemo();
    assert.equal(await countUnreviewed(), 0);
  });
});

describe("setTransactionCategories", () => {
  test("mixed keys (built-in, custom, null), unknown ids reported, previous returned", async () => {
    await seedSmall();
    const pets = await createCategory({ label: "Pets" });
    const [a, b, c] = [await idOf("t1"), await idOf("t2"), await idOf("t3")];
    await W`update fin_transactions set category_user = 'MEDICAL' where id = ${c}`;
    const res = await setTransactionCategories([{ id: a, key: "TRAVEL" }, { id: b, key: pets.key }, { id: c, key: null }, { id: "nope", key: "TRAVEL" }]);
    assert.equal(res.updated, 3);
    assert.deepEqual(res.unknown, ["nope"]);
    assert.deepEqual(res.previous, [{ id: a, key: null }, { id: b, key: null }, { id: c, key: "MEDICAL" }]);
    const got = Object.fromEntries((await T`select id, category_user from fin_transactions where id in (${a}, ${b}, ${c})`).map((r) => [r.id, r.category_user]));
    assert.deepEqual(got, { [a]: "TRAVEL", [b]: pets.key, [c]: null });
    assert.equal((await T`select category from agent_transactions where id = ${b}`)[0].category, pets.key);
  });

  test("101 items are rejected with no writes; 100 are fine; duplicate ids are rejected", async () => {
    await seedSmall();
    const a = await idOf("t1");
    const many = Array.from({ length: MAX_BATCH + 1 }, (_, i) => ({ id: i === 0 ? a : `x${i}`, key: "TRAVEL" }));
    await assert.rejects(() => setTransactionCategories(many), /At most 100/);
    assert.equal((await T`select category_user from fin_transactions where id = ${a}`)[0].category_user, null);
    const hundred = many.slice(0, MAX_BATCH);
    const ok = await setTransactionCategories(hundred);
    assert.equal(ok.updated, 1);
    assert.equal(ok.unknown.length, 99);
    await assert.rejects(() => setTransactionCategories([{ id: a, key: "TRAVEL" }, { id: a, key: "MEDICAL" }]), /Duplicate/);
    await assert.rejects(() => setTransactionsReviewed(Array.from({ length: 101 }, (_, i) => `x${i}`), true), /At most 100/);
    await assert.rejects(() => setTransactionsReviewed([a, a], true), /Duplicate/);
    const beforeRev = await reviewedAt("t1");
    for (const bad of ["false", "true", 0, 1, null, undefined]) await assert.rejects(() => setTransactionsReviewed([a], bad as never), /true or false/, String(bad));
    assert.equal(await reviewedAt("t1"), beforeRev, "a non-boolean never writes");
  });

  test("an unknown category key is rejected before any write", async () => {
    await seedSmall();
    const [a, b] = [await idOf("t1"), await idOf("t2")];
    await assert.rejects(() => setTransactionCategories([{ id: a, key: "TRAVEL" }, { id: b, key: "NOT_A_CATEGORY" }]), /Unknown category/);
    assert.equal(Number((await T`select count(*) as n from fin_transactions where category_user is not null`)[0].n), 0);
  });

  test("a category deleted between pre-check and batch aborts the batch and rolls back every update", async () => {
    await seedSmall();
    const pets = await createCategory({ label: "Pets" });
    const [a, b] = [await idOf("t1"), await idOf("t2")];
    const env = getEnv();
    const origDb = env.DB;
    const hookedDb = new Proxy(origDb, {
      get(target, prop) {
        if (prop === "batch") {
          return async (stmts: Parameters<typeof origDb.batch>[0]) => {
            await origDb.prepare("delete from fin_categories where key = ?").bind(pets.key).run();
            return origDb.batch(stmts);
          };
        }
        const v = (target as unknown as Record<string | symbol, unknown>)[prop];
        return typeof v === "function" ? (v as (...args: unknown[]) => unknown).bind(target) : v;
      },
    });
    bindEnv({ ...env, DB: hookedDb });
    try {
      await assert.rejects(
        () => setTransactionCategories([{ id: a, key: "TRAVEL" }, { id: b, key: pets.key }]),
        /CHECK constraint failed/i,
      );
    } finally {
      bindEnv(env);
    }
    assert.equal(Number((await T`select count(*) as n from fin_transactions where category_user is not null`)[0].n), 0);
    assert.equal(Number((await T`select count(*) as n from fin_transactions where category_user = ${pets.key}`)[0].n), 0);
  });

  test("undo through previous restores the exact prior state", async () => {
    await seedSmall();
    const [a, b, c] = [await idOf("t1"), await idOf("t2"), await idOf("t3")];
    await W`update fin_transactions set category_user = 'MEDICAL' where id = ${b}`;
    const snap = async () => JSON.stringify(await T`select id, category_user, category_rule, reviewed_at from fin_transactions order by id`);
    const before = await snap();
    const { previous } = await setTransactionCategories([{ id: a, key: "TRAVEL" }, { id: b, key: null }, { id: c, key: "MEDICAL" }]);
    assert.notEqual(await snap(), before);
    const undo = await setTransactionCategories(previous);
    assert.equal(undo.updated, 3);
    assert.equal(await snap(), before);
  });
});

describe("review count and filter", () => {
  test("setTransactionsReviewed, countUnreviewed and the reviewed filter agree; pending and transfers are excluded", async () => {
    const id = await createConnection("fake", { externalId: "fake-1", institution: "Fake Bank", secret: "tok" });
    fake.onSync = () => baseBatch({ transactions: { upsert: [tx("seed0", -1)] } });
    await syncConnection(id, "connect");
    const seed0 = await idOf("seed0");

    fake.onSync = () => baseBatch({ transactions: { upsert: [
      tx("t1", -10), tx("t2", -20), tx("t3", -30), tx("pend", -5, { pending: true }), tx("xfer", -50, { isTransfer: true }), tx("xrule", -60),
    ] } });
    await syncConnection(id, "cron");
    // A rule-driven transfer (is_transfer_rule overrides the provider flag), and a provider transfer flipped back by a rule.
    await W`update fin_transactions set is_transfer_rule = 1 where external_id = 'xrule'`;
    const flagged = Number((await T`select count(*) as n from fin_transactions where is_transfer = 1`)[0].n);
    assert.ok(flagged >= 1, "provider transfer flag stored");
    const filterIds = async (reviewed: boolean) => (await searchTransactions({ reviewed, include_pending: true, limit: 500 })).transactions.map((t) => String(t.id));
    const toReview = async () => (await filterIds(false)).sort();
    const expectIds = (await Promise.all(["t1", "t2", "t3"].map(idOf))).sort();
    assert.deepEqual(await toReview(), expectIds, "pending and both transfers are not 'to review'");
    assert.equal(await countUnreviewed(), 3);
    assert.deepEqual(await filterIds(true), [seed0]);

    const [t1, t2] = [await idOf("t1"), await idOf("t2")];
    const res = await setTransactionsReviewed([t1, t2, "ghost"], true);
    assert.equal(res.updated, 2);
    assert.deepEqual(res.unknown, ["ghost"]);
    assert.deepEqual(res.previous, [{ id: t1, reviewed_at: null }, { id: t2, reviewed_at: null }]);
    assert.equal(await countUnreviewed(), 1);
    assert.deepEqual(await toReview(), [await idOf("t3")]);
    assert.deepEqual((await filterIds(true)).sort(), [seed0, t1, t2].sort());

    // Marking a pending row or a transfer reviewed does not change the unreviewed count; un-marking restores.
    await setTransactionsReviewed([await idOf("pend"), await idOf("xfer")], true);
    assert.equal(await countUnreviewed(), 1);
    assert.deepEqual((await filterIds(true)).length, 5);
    const back = await setTransactionsReviewed([t1, t2], false);
    assert.equal(back.previous.every((p) => typeof p.reviewed_at === "string"), true);
    assert.equal(await countUnreviewed(), 3);
    assert.equal(await reviewedAt("t1"), null);
    // Once the pending row settles it becomes reviewable.
    await W`update fin_transactions set pending = 0, reviewed_at = null where external_id = 'pend'`;
    assert.equal(await countUnreviewed(), 4);
  });

  test("coalesce semantics: a provider transfer that a rule flips back (is_transfer = 1, is_transfer_rule = 0) is to review", async () => {
    const id = await createConnection("fake", { externalId: "fake-1", institution: "Fake Bank", secret: "tok" });
    fake.onSync = () => baseBatch({ transactions: { upsert: [tx("seed0", -1)] } });
    await syncConnection(id, "connect");
    fake.onSync = () => baseBatch({ transactions: { upsert: [tx("plain", -10), tx("xback", -70, { isTransfer: true }), tx("xstay", -80, { isTransfer: true })] } });
    await syncConnection(id, "cron");
    await W`update fin_transactions set is_transfer_rule = 0 where external_id = 'xback'`;
    const row = (await T`select is_transfer, is_transfer_rule from fin_transactions where external_id = 'xback'`)[0];
    assert.equal(Number(row.is_transfer), 1, "provider flag is stored as a transfer");
    assert.equal(Number(row.is_transfer_rule), 0);
    const ids = (await searchTransactions({ reviewed: false, include_pending: true, limit: 500 })).transactions.map((t) => String(t.id)).sort();
    assert.deepEqual(ids, (await Promise.all(["plain", "xback"].map(idOf))).sort(), "xback is to review, xstay is not");
    assert.equal(await countUnreviewed(), 2);
  });

  test("reviewed_at is on owner rows only when asked for", async () => {
    await seedSmall();
    const plain = (await searchTransactions({ limit: 1 })).transactions[0];
    const withState = (await searchTransactions({ limit: 1 }, { reviewState: true })).transactions[0];
    assert.ok(!("reviewed_at" in plain));
    assert.ok("reviewed_at" in withState);
  });
});

describe("agent surface", () => {
  let rid = 0;
  async function rpc(method: string, params: unknown = {}) {
    const res = await serveMcp(new Request("http://localhost/api/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++rid, method, params }),
    }), buildServer);
    const body = (await res.json()) as { result?: any; error?: any }; // eslint-disable-line @typescript-eslint/no-explicit-any
    assert.equal(res.status, 200, JSON.stringify(body));
    return body;
  }

  test("the MCP tool list has no write tool and is unchanged", async () => {
    const { result } = await rpc("tools/list");
    const names: string[] = result.tools.map((t: { name: string }) => t.name).sort();
    assert.deepEqual(names, [
      "find_recurring", "get_holdings", "get_investment_activity", "get_net_worth", "get_portfolio_history", "list_accounts",
      "list_saved_queries", "overview", "query_sql", "refresh", "search_transactions", "spending_summary",
      "q_largest_merchants", "q_monthly_category_spend", // seeded by migrations/0003_seed_queries.sql
    ].sort());
    for (const n of names) assert.doesNotMatch(n, /^(set|update|delete|create|review|mark)_|_(set|update|delete|create)$/, n);
    const readOnly = result.tools.filter((t: { name: string; annotations?: { readOnlyHint?: boolean } }) => t.name !== "refresh");
    assert.ok(readOnly.every((t: { annotations?: { readOnlyHint?: boolean } }) => t.annotations?.readOnlyHint === true));
  });

  test("MCP search_transactions keeps its row shape and ignores a reviewed argument", async () => {
    await seedSmall();
    const call = async (args: Record<string, unknown>) => {
      const { result } = await rpc("tools/call", { name: "search_transactions", arguments: args });
      return JSON.parse(result.content[0].text);
    };
    const all = await call({});
    const rows = (all.data?.transactions ?? all.transactions) as Record<string, unknown>[];
    assert.ok(rows.length > 0);
    assert.ok(rows.every((r) => !("reviewed_at" in r)));
    await setTransactionsReviewed([await idOf("t1")], true);
    const filtered = await call({ reviewed: false });
    const rows2 = (filtered.data?.transactions ?? filtered.transactions) as unknown[];
    assert.equal(rows2.length, rows.length, "unknown arguments are stripped, not applied");
  });

  test("agent wording: provider-agnostic, SQLite dialect, categories listed", async () => {
    const { result } = await rpc("tools/list");
    const text = JSON.stringify(result.tools);
    assert.doesNotMatch(text, /plaid/i);
    const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } });
    const instr: string = init.result.instructions;
    assert.ok(instr.startsWith("Read-only access to the owner's synced bank, credit card and brokerage data."));
    assert.doesNotMatch(instr, /plaid|cloudflare|d1/i);
    const qs = result.tools.find((t: { name: string }) => t.name === "query_sql").description as string;
    assert.match(qs, /SQLite dialect\./);
    assert.doesNotMatch(qs, /cloudflare|d1\b/i);
    assert.match(qs, /agent_categories\(key, label, kind, builtin\)/);
    assert.match(qs, /the owner defined/i);
    const pets = await createCategory({ label: "Pets" });
    const r = await rpc("tools/call", { name: "query_sql", arguments: { sql: "select key from agent_categories where builtin = 0" } });
    assert.match(JSON.stringify(r.result), new RegExp(pets.key));
    assert.equal((await listCategories()).length, 18);
  });
});
