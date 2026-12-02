import { closeDb, daysAgo, resetData, seedDemo, startDb, T, W } from "../helpers/db";
import { makeFake } from "../helpers/fake-provider";
import { test, describe, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { bindEnv, getEnv, readonlyQuery } from "../../lib/db";
import { getSetting, setSetting } from "../../lib/settings";
import { createConnection, syncAll } from "../../lib/sync";
import {
  CURSOR_KEY,
  LEASE_KEY,
  TRANSFER_CLASSIFIER_VERSION,
  VERSION_KEY,
  logKey,
  logShardKey,
  reclassifyExistingTransfers,
  revertTransferBackfill,
  type BackfillCursor,
  type BackfillLog,
} from "../../lib/transfer-backfill";

const fake = makeFake("fakebackfill");

before(async () => {
  await startDb();
  fake.install();
});

beforeEach(async () => {
  await resetData();
  fake.install();
});

after(closeDb);

type InsertTxOpts = {
  id?: string;
  connId: string;
  accountId: string;
  extId: string;
  date: string;
  amountCents: number;
  merchant?: string | null;
  description?: string | null;
  categoryProvider?: string | null;
  categoryDetailed?: string | null;
  paymentChannel?: string | null;
  isTransfer?: 0 | 1;
  isTransferRule?: 0 | 1 | null;
};

async function insertTx(o: InsertTxOpts): Promise<string> {
  const id = o.id ?? crypto.randomUUID();
  await W`
    insert into fin_transactions (
      id, connection_id, external_id, account_id, date, amount_cents, currency,
      description, merchant, category_provider, category_detailed, payment_channel,
      is_transfer, is_transfer_rule
    ) values (
      ${id}, ${o.connId}, ${o.extId}, ${o.accountId}, ${o.date}, ${o.amountCents}, 'USD',
      ${o.description ?? null}, ${o.merchant ?? null}, ${o.categoryProvider ?? null},
      ${o.categoryDetailed ?? null}, ${o.paymentChannel ?? null},
      ${o.isTransfer ?? 0}, ${o.isTransferRule ?? null}
    )`;
  return id;
}

async function createAccount(connId: string, extId: string, name: string, type: string, subtype: string | null): Promise<string> {
  const id = crypto.randomUUID();
  await W`
    insert into fin_accounts (id, connection_id, external_id, name, type, subtype, currency)
    values (${id}, ${connId}, ${extId}, ${name}, ${type}, ${subtype}, 'USD')`;
  return id;
}

describe("transfer classification backfill (DB)", () => {
  test("end-to-end backfill covers Findings 1, 2, 6a while preserving non-6a transfers and user rules", async () => {
    const bankConn = await createConnection("fakebackfill", { externalId: "bank-1", institution: "Harbor Bank" });
    const cardConn = await createConnection("fakebackfill", { externalId: "card-1", institution: "Summit Card" });
    const invConn = await createConnection("fakebackfill", { externalId: "inv-1", institution: "Crescent Wealth" });

    const chkAcct = await createAccount(bankConn, "chk", "Harbor Checking", "depository", "checking");
    const ccAcct = await createAccount(cardConn, "cc", "Summit Rewards", "credit", "credit card");
    await createAccount(invConn, "brk", "Crescent Brokerage", "investment", "brokerage");

    const d1 = daysAgo(40);
    const d2 = daysAgo(20);

    // Finding 1: rent-by-card pass-through pair (both initially is_transfer = 0)
    const f1CardId = await insertTx({
      connId: cardConn, accountId: ccAcct, extId: "f1-card", date: d1, amountCents: -250000,
      merchant: "Northside Housing Payment", description: "NORTHSIDE HOUSING PAYMENT",
      categoryProvider: "RENT_AND_UTILITIES", paymentChannel: "online", isTransfer: 0,
    });
    const f1ChkId = await insertTx({
      connId: bankConn, accountId: chkAcct, extId: "f1-chk", date: d1, amountCents: -250000,
      merchant: null, description: "NORTHSIDE HOUSING ~ Tran: ACHDW 88412",
      categoryProvider: "RENT_AND_UTILITIES", paymentChannel: "other", isTransfer: 0,
    });

    // Finding 2: brokerage transfer, connected investment institution match, and card autopay (initially 0)
    const f2BrokId = await insertTx({
      connId: bankConn, accountId: chkAcct, extId: "f2-brok", date: d1, amountCents: -50000,
      merchant: "Apex Brokerage Auto Invest", description: "APEX BROKERAGE AUTO INVEST",
      categoryProvider: "GENERAL_SERVICES", isTransfer: 0,
    });
    const f2InstId = await insertTx({
      connId: bankConn, accountId: chkAcct, extId: "f2-inst", date: d2, amountCents: -30000,
      merchant: "Crescent Wealth", description: "CRESCENT WEALTH ACH",
      categoryProvider: "GENERAL_SERVICES", isTransfer: 0,
    });
    const f2CardPayId = await insertTx({
      connId: bankConn, accountId: chkAcct, extId: "f2-autopay", date: d2, amountCents: -45000,
      merchant: "Summit Card Autopay", description: "SUMMIT CARD AUTOPAY",
      categoryProvider: "LOAN_PAYMENTS", isTransfer: 0,
    });

    // Finding 6a: TRANSFER_OUT_OTHER_TRANSFER_OUT (and null detailed) on real non-financial merchants (initially 1)
    const f6aOtherId = await insertTx({
      connId: bankConn, accountId: chkAcct, extId: "f6a-other", date: d1, amountCents: -1999,
      merchant: "Orbit Cloud Backup", description: "ORBIT CLOUD BACKUP",
      categoryProvider: "TRANSFER_OUT", categoryDetailed: "TRANSFER_OUT_OTHER_TRANSFER_OUT", isTransfer: 1,
    });
    const f6aNullDetId = await insertTx({
      connId: bankConn, accountId: chkAcct, extId: "f6a-nulldet", date: d2, amountCents: -1400,
      merchant: "DomainForge Registrar", description: "DOMAINFORGE REGISTRAR",
      categoryProvider: "TRANSFER_OUT", categoryDetailed: null, isTransfer: 1,
    });

    // Untouched transfers: TRANSFER_OUT_SAVINGS, TRANSFER_IN, LOAN_PAYMENTS, SimpleFIN/CSV null-category row
    const keepSavingsId = await insertTx({
      connId: bankConn, accountId: chkAcct, extId: "keep-sav", date: d1, amountCents: -100000,
      merchant: "Harbor Savings", description: "TRANSFER TO SAVINGS",
      categoryProvider: "TRANSFER_OUT", categoryDetailed: "TRANSFER_OUT_SAVINGS", isTransfer: 1,
    });
    const keepTransferInId = await insertTx({
      connId: bankConn, accountId: chkAcct, extId: "keep-in", date: d1, amountCents: 100000,
      merchant: "Harbor Savings", description: "TRANSFER FROM SAVINGS",
      categoryProvider: "TRANSFER_IN", categoryDetailed: "TRANSFER_IN_SAVINGS", isTransfer: 1,
    });
    const keepLoanId = await insertTx({
      connId: cardConn, accountId: ccAcct, extId: "keep-loan", date: d2, amountCents: 45000,
      merchant: "Summit Card", description: "PAYMENT THANK YOU",
      categoryProvider: "LOAN_PAYMENTS", categoryDetailed: "LOAN_PAYMENTS_CREDIT_CARD_PAYMENT", isTransfer: 1,
    });
    const keepCsvId = await insertTx({
      connId: bankConn, accountId: chkAcct, extId: "keep-csv", date: d2, amountCents: -7500,
      merchant: "Manual Bank Move", description: "MANUAL BANK MOVE",
      categoryProvider: null, categoryDetailed: null, isTransfer: 1,
    });

    // User-rule-governed rows (must NEVER be touched)
    const ruleKeep0Id = await insertTx({
      connId: bankConn, accountId: chkAcct, extId: "rule-0", date: d2, amountCents: -25000,
      merchant: "Summit Card Autopay", description: "SUMMIT CARD AUTOPAY",
      categoryProvider: "LOAN_PAYMENTS", isTransfer: 0, isTransferRule: 0,
    });
    const ruleKeep1Id = await insertTx({
      connId: bankConn, accountId: chkAcct, extId: "rule-1", date: d2, amountCents: -1999,
      merchant: "Orbit Cloud Backup", description: "ORBIT CLOUD BACKUP",
      categoryProvider: "TRANSFER_OUT", categoryDetailed: "TRANSFER_OUT_OTHER_TRANSFER_OUT",
      isTransfer: 1, isTransferRule: 1,
    });

    const res = await reclassifyExistingTransfers();
    assert.equal(res.done, true);
    assert.equal(res.skipped, false);
    assert.equal(res.toTransfer, 4);
    assert.equal(res.toSpending, 2);
    assert.equal(res.chunks, 1);

    const byExt = Object.fromEntries(
      (await T`select external_id, is_transfer, is_transfer_rule from fin_transactions`).map((r) => [r.external_id, r]),
    );

    // Finding 1
    assert.equal(byExt["f1-chk"].is_transfer, 1);
    assert.equal(byExt["f1-card"].is_transfer, 0);
    // Finding 2
    assert.equal(byExt["f2-brok"].is_transfer, 1);
    assert.equal(byExt["f2-inst"].is_transfer, 1);
    assert.equal(byExt["f2-autopay"].is_transfer, 1);
    // Finding 6a
    assert.equal(byExt["f6a-other"].is_transfer, 0);
    assert.equal(byExt["f6a-nulldet"].is_transfer, 0);
    // Preserved transfers
    assert.equal(byExt["keep-sav"].is_transfer, 1);
    assert.equal(byExt["keep-in"].is_transfer, 1);
    assert.equal(byExt["keep-loan"].is_transfer, 1);
    assert.equal(byExt["keep-csv"].is_transfer, 1);
    // User rules respected
    assert.equal(byExt["rule-0"].is_transfer, 0);
    assert.equal(byExt["rule-0"].is_transfer_rule, 0);
    assert.equal(byExt["rule-1"].is_transfer, 1);
    assert.equal(byExt["rule-1"].is_transfer_rule, 1);

    // Settings state: version marker set, cursor cleared, sharded log populated accurately, and hidden from agent_data
    assert.equal(await getSetting<number>(VERSION_KEY), TRANSFER_CLASSIFIER_VERSION);
    assert.equal(await getSetting(CURSOR_KEY), undefined);
    assert.equal(await getSetting(logKey(TRANSFER_CLASSIFIER_VERSION)), undefined);
    const log = await getSetting<BackfillLog>(logShardKey(TRANSFER_CLASSIFIER_VERSION, 0));
    assert.deepEqual(log?.version, TRANSFER_CLASSIFIER_VERSION);
    assert.deepEqual(new Set(log?.to_transfer), new Set([f1ChkId, f2BrokId, f2InstId, f2CardPayId]));
    assert.deepEqual(new Set(log?.to_spending), new Set([f6aOtherId, f6aNullDetId]));

    // Ensure non-flipped IDs are absent from log
    for (const untouched of [f1CardId, keepSavingsId, keepTransferInId, keepLoanId, keepCsvId, ruleKeep0Id, ruleKeep1Id]) {
      assert.equal(log?.to_transfer.includes(untouched), false);
      assert.equal(log?.to_spending.includes(untouched), false);
    }

    const agentData = await readonlyQuery("select * from agent_data");
    assert.equal(agentData.rows.length, 0);
  });

  test("idempotency: second call short-circuits in a single settings read and writes nothing", async () => {
    const bankConn = await createConnection("fakebackfill", { externalId: "bank-1", institution: "Harbor Bank" });
    const chkAcct = await createAccount(bankConn, "chk", "Harbor Checking", "depository", "checking");
    await insertTx({
      connId: bankConn, accountId: chkAcct, extId: "b1", date: daysAgo(10), amountCents: -10000,
      merchant: "Apex Brokerage Auto Invest", description: "APEX BROKERAGE AUTO INVEST", isTransfer: 0,
    });

    const firstRun = await reclassifyExistingTransfers();
    assert.equal(firstRun.done, true);
    assert.equal(firstRun.toTransfer, 1);

    // Instrument DB to count prepares/queries on the second call
    const env = getEnv();
    const origDb = env.DB;
    const queries: string[] = [];
    const countedDb = new Proxy(origDb, {
      get(target, prop) {
        if (prop === "prepare") {
          return (q: string) => {
            queries.push(q.replace(/\s+/g, " ").trim());
            return origDb.prepare(q);
          };
        }
        const v = (target as unknown as Record<string | symbol, unknown>)[prop];
        return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
      },
    });
    bindEnv({ ...env, DB: countedDb });
    try {
      const secondRun = await reclassifyExistingTransfers();
      assert.deepEqual(secondRun, { done: true, skipped: true, toTransfer: 0, toSpending: 0, chunks: 0 });
    } finally {
      bindEnv(env);
    }
    assert.equal(queries.length, 1);
    assert.match(queries[0], /from fin_settings where key = \?/i);
  });

  test("chunked resumability catches a rent-by-card pair straddling the 90-day chunk boundary", async () => {
    const bankConn = await createConnection("fakebackfill", { externalId: "bank-1", institution: "Harbor Bank" });
    const cardConn = await createConnection("fakebackfill", { externalId: "card-1", institution: "Summit Card" });
    const chkAcct = await createAccount(bankConn, "chk", "Harbor Checking", "depository", "checking");
    const ccAcct = await createAccount(cardConn, "cc", "Summit Rewards", "credit", "credit card");

    // Span 250 days: day 0 = daysAgo(250), day 89 = daysAgo(161) [day 90 of span], day 90 = daysAgo(160) [day 91 of span], day 250 = daysAgo(0)
    await insertTx({
      connId: bankConn, accountId: chkAcct, extId: "start-spend", date: daysAgo(250), amountCents: -1999,
      merchant: "Orbit Cloud Backup", description: "ORBIT CLOUD BACKUP",
      categoryProvider: "TRANSFER_OUT", categoryDetailed: "TRANSFER_OUT_OTHER_TRANSFER_OUT", isTransfer: 1,
    });

    // Boundary-straddling pair: card leg on day 90 of chunk 1, checking leg on day 91 (first day of chunk 2)
    await insertTx({
      connId: cardConn, accountId: ccAcct, extId: "boundary-card", date: daysAgo(161), amountCents: -220000,
      merchant: "Northside Housing Payment", description: "NORTHSIDE HOUSING PAYMENT",
      categoryProvider: "RENT_AND_UTILITIES", paymentChannel: "online", isTransfer: 0,
    });
    await insertTx({
      connId: bankConn, accountId: chkAcct, extId: "boundary-chk", date: daysAgo(160), amountCents: -220000,
      merchant: null, description: "NORTHSIDE HOUSING ~ Tran: ACHDW 44120",
      categoryProvider: "RENT_AND_UTILITIES", paymentChannel: "other", isTransfer: 0,
    });

    await insertTx({
      connId: bankConn, accountId: chkAcct, extId: "end-autopay", date: daysAgo(0), amountCents: -55000,
      merchant: "Summit Card Autopay", description: "SUMMIT CARD AUTOPAY",
      categoryProvider: "LOAN_PAYMENTS", isTransfer: 0,
    });

    // Chunk 1: covers [daysAgo(250), daysAgo(161)] -> flips start-spend (1 -> 0); boundary-chk is in chunk 2
    const run1 = await reclassifyExistingTransfers({ windowDays: 90, maxChunks: 1 });
    assert.equal(run1.done, false);
    assert.equal(run1.skipped, false);
    assert.equal(run1.chunks, 1);
    assert.equal(run1.toSpending, 1);
    assert.equal(run1.toTransfer, 0);
    assert.equal(await getSetting(VERSION_KEY), undefined, "version marker must not be set before completion");
    const cursor1 = await getSetting<BackfillCursor>(CURSOR_KEY);
    assert.deepEqual(cursor1, { version: 1, nextDate: daysAgo(160) });

    // Chunk 2: covers [daysAgo(160), daysAgo(71)] -> sees card leg on daysAgo(161) via -3d lookbehind and catches boundary-chk!
    const run2 = await reclassifyExistingTransfers({ windowDays: 90, maxChunks: 1 });
    assert.equal(run2.done, false);
    assert.equal(run2.skipped, false);
    assert.equal(run2.chunks, 1);
    assert.equal(run2.toTransfer, 1);
    assert.equal(run2.toSpending, 0);
    assert.equal(await getSetting(VERSION_KEY), undefined);
    assert.deepEqual(await getSetting<BackfillCursor>(CURSOR_KEY), { version: 1, nextDate: daysAgo(70) });

    // Chunk 3: covers [daysAgo(70), daysAgo(0)] -> flips end-autopay and finishes
    const run3 = await reclassifyExistingTransfers({ windowDays: 90, maxChunks: 1 });
    assert.equal(run3.done, true);
    assert.equal(run3.skipped, false);
    assert.equal(run3.chunks, 1);
    assert.equal(run3.toTransfer, 1);
    assert.equal(run3.toSpending, 0);
    assert.equal(await getSetting<number>(VERSION_KEY), 1);
    assert.equal(await getSetting(CURSOR_KEY), undefined);

    const byExt = Object.fromEntries(
      (await T`select external_id, is_transfer from fin_transactions`).map((r) => [r.external_id, r.is_transfer]),
    );
    assert.equal(byExt["start-spend"], 0);
    assert.equal(byExt["boundary-card"], 0);
    assert.equal(byExt["boundary-chk"], 1);
    assert.equal(byExt["end-autopay"], 1);

    const shardRows = await T`
      select key, value from fin_settings where key like ${logKey(1) + ":%"} order by key`;
    assert.equal(shardRows.length, 3);
    assert.deepEqual(shardRows.map((r) => r.key), [logShardKey(1, 0), logShardKey(1, 1), logShardKey(1, 2)]);
    const allToTransfer = shardRows.flatMap((r) => (JSON.parse(r.value as string) as BackfillLog).to_transfer);
    const allToSpending = shardRows.flatMap((r) => (JSON.parse(r.value as string) as BackfillLog).to_spending);
    assert.equal(allToTransfer.length, 2);
    assert.equal(allToSpending.length, 1);
  });

  test("reversibility: revertTransferBackfill restores original flags, respects rules, and clears settings", async () => {
    const bankConn = await createConnection("fakebackfill", { externalId: "bank-1", institution: "Harbor Bank" });
    const chkAcct = await createAccount(bankConn, "chk", "Harbor Checking", "depository", "checking");

    const toTransferId = await insertTx({
      connId: bankConn, accountId: chkAcct, extId: "rev-t", date: daysAgo(10), amountCents: -25000,
      merchant: "Apex Brokerage Auto Invest", description: "APEX BROKERAGE AUTO INVEST", isTransfer: 0,
    });
    const toSpendingId = await insertTx({
      connId: bankConn, accountId: chkAcct, extId: "rev-s", date: daysAgo(10), amountCents: -1999,
      merchant: "Orbit Cloud Backup", description: "ORBIT CLOUD BACKUP",
      categoryProvider: "TRANSFER_OUT", categoryDetailed: "TRANSFER_OUT_OTHER_TRANSFER_OUT", isTransfer: 1,
    });
    const laterRuledId = await insertTx({
      connId: bankConn, accountId: chkAcct, extId: "rev-later-rule", date: daysAgo(10), amountCents: -30000,
      merchant: "Summit Card Autopay", description: "SUMMIT CARD AUTOPAY", isTransfer: 0,
    });

    await reclassifyExistingTransfers();
    assert.equal((await T`select is_transfer from fin_transactions where id = ${toTransferId}`)[0].is_transfer, 1);
    assert.equal((await T`select is_transfer from fin_transactions where id = ${toSpendingId}`)[0].is_transfer, 0);
    assert.equal((await T`select is_transfer from fin_transactions where id = ${laterRuledId}`)[0].is_transfer, 1);

    // Simulate a user rule created after backfill on one row; revert must leave it untouched.
    await W`update fin_transactions set is_transfer_rule = 1 where id = ${laterRuledId}`;

    const reverted = await revertTransferBackfill(1);
    assert.deepEqual(reverted, { revertedFromTransfer: 1, revertedFromSpending: 1 });

    assert.equal((await T`select is_transfer from fin_transactions where id = ${toTransferId}`)[0].is_transfer, 0);
    assert.equal((await T`select is_transfer from fin_transactions where id = ${toSpendingId}`)[0].is_transfer, 1);
    assert.equal((await T`select is_transfer from fin_transactions where id = ${laterRuledId}`)[0].is_transfer, 1);

    assert.equal(await getSetting(VERSION_KEY), undefined);
    assert.equal(await getSetting(CURSOR_KEY), undefined);
    assert.equal(await getSetting(LEASE_KEY), undefined);
    assert.equal(await getSetting(logKey(1)), undefined);
    assert.equal(await getSetting(logShardKey(1, 0)), undefined);

    // After revert, backfill can run cleanly again.
    const rerun = await reclassifyExistingTransfers();
    assert.equal(rerun.done, true);
    assert.equal(rerun.skipped, false);
    assert.equal(rerun.toTransfer, 1);
    assert.equal(rerun.toSpending, 1);
  });

  test("empty DB marks version immediately; active lease blocks concurrent run and expired lease recovers", async () => {
    const emptyRes = await reclassifyExistingTransfers();
    assert.deepEqual(emptyRes, { done: true, skipped: false, toTransfer: 0, toSpending: 0, chunks: 0 });
    assert.equal(await getSetting<number>(VERSION_KEY), 1);

    await resetData();
    const bankConn = await createConnection("fakebackfill", { externalId: "bank-1", institution: "Harbor Bank" });
    const chkAcct = await createAccount(bankConn, "chk", "Harbor Checking", "depository", "checking");
    await insertTx({
      connId: bankConn, accountId: chkAcct, extId: "lease-tx", date: daysAgo(5), amountCents: -10000,
      merchant: "Summit Card Autopay", description: "SUMMIT CARD AUTOPAY", isTransfer: 0,
    });

    await setSetting(LEASE_KEY, { id: "other-worker", until: Date.now() + 60_000 });
    const blocked = await reclassifyExistingTransfers();
    assert.deepEqual(blocked, { done: false, skipped: true, toTransfer: 0, toSpending: 0, chunks: 0 });
    assert.equal((await T`select is_transfer from fin_transactions where external_id = 'lease-tx'`)[0].is_transfer, 0);

    // Expired lease can be taken over and released cleanly on completion.
    await setSetting(LEASE_KEY, { id: "crashed-worker", until: Date.now() - 60_000 });
    const recovered = await reclassifyExistingTransfers();
    assert.equal(recovered.done, true);
    assert.equal(recovered.skipped, false);
    assert.equal(recovered.toTransfer, 1);
    assert.equal(await getSetting(LEASE_KEY), undefined);
    assert.equal((await T`select is_transfer from fin_transactions where external_id = 'lease-tx'`)[0].is_transfer, 1);
  });

  test("demo seed data flips zero rows and syncAll triggers backfill automatically", async () => {
    const { id } = await seedDemo();
    // Clear version marker and run backfill explicitly over full demo history to verify zero changes on demo data.
    await W`delete from fin_settings where key in (${VERSION_KEY}, ${CURSOR_KEY})`;
    const demoRes = await reclassifyExistingTransfers({ windowDays: 90, maxChunks: 10 });
    assert.equal(demoRes.done, true);
    assert.equal(demoRes.toTransfer, 0);
    assert.equal(demoRes.toSpending, 0);

    // Reset version marker, insert a historical misclassified row, and verify syncAll self-heals across chunks.
    await W`delete from fin_settings where key in (${VERSION_KEY}, ${CURSOR_KEY})`;
    const [chk] = await T`select id from fin_accounts where connection_id = ${id} and external_id = 'chk'`;
    await insertTx({
      connId: id, accountId: chk.id, extId: "hist-misclass", date: daysAgo(5), amountCents: -1999,
      merchant: "Orbit Cloud Backup", description: "ORBIT CLOUD BACKUP",
      categoryProvider: "TRANSFER_OUT", categoryDetailed: "TRANSFER_OUT_OTHER_TRANSFER_OUT", isTransfer: 1,
    });

    // 400 days of demo history takes 5 x 90-day chunks (4 on the first syncAll, 1 on the second).
    await syncAll("cron", { connectionId: id });
    await syncAll("cron", { connectionId: id });
    assert.equal((await T`select is_transfer from fin_transactions where external_id = 'hist-misclass'`)[0].is_transfer, 0);
    assert.equal(await getSetting<number>(VERSION_KEY), 1);
  });

  test("malformed dates and corrupted cursor JSON are ignored safely without skipping valid rows", async () => {
    const bankConn = await createConnection("fakebackfill", { externalId: "bank-1", institution: "Harbor Bank" });
    const chkAcct = await createAccount(bankConn, "chk", "Harbor Checking", "depository", "checking");

    // Only malformed dates -> completes cleanly with zero flips.
    await insertTx({
      connId: bankConn, accountId: chkAcct, extId: "bad-cal", date: "2026-13-01", amountCents: -10000,
      merchant: "Summit Card Autopay", description: "SUMMIT CARD AUTOPAY", isTransfer: 0,
    });
    await insertTx({
      connId: bankConn, accountId: chkAcct, extId: "bad-unk", date: "unknown", amountCents: -10000,
      merchant: "Summit Card Autopay", description: "SUMMIT CARD AUTOPAY", isTransfer: 0,
    });
    await insertTx({
      connId: bankConn, accountId: chkAcct, extId: "bad-empty", date: "", amountCents: -10000,
      merchant: "Summit Card Autopay", description: "SUMMIT CARD AUTOPAY", isTransfer: 0,
    });

    const onlyBad = await reclassifyExistingTransfers();
    assert.deepEqual(onlyBad, { done: true, skipped: false, toTransfer: 0, toSpending: 0, chunks: 0 });
    assert.equal(await getSetting<number>(VERSION_KEY), 1);

    // Clear version, insert valid rows alongside malformed rows, and corrupt cursor JSON.
    await W`delete from fin_settings where key = ${VERSION_KEY}`;
    await W`insert into fin_settings (key, value) values (${CURSOR_KEY}, '{corrupt json')`;

    await insertTx({
      connId: bankConn, accountId: chkAcct, extId: "valid-autopay", date: daysAgo(15), amountCents: -40000,
      merchant: "Summit Card Autopay", description: "SUMMIT CARD AUTOPAY", isTransfer: 0,
    });
    await insertTx({
      connId: bankConn, accountId: chkAcct, extId: "valid-6a", date: daysAgo(10), amountCents: -1999,
      merchant: "Orbit Cloud Backup", description: "ORBIT CLOUD BACKUP",
      categoryProvider: "TRANSFER_OUT", categoryDetailed: "TRANSFER_OUT_OTHER_TRANSFER_OUT", isTransfer: 1,
    });

    // Also verify non-finite options fall back safely.
    const res1 = await reclassifyExistingTransfers({ windowDays: Number.NaN, maxChunks: Number.POSITIVE_INFINITY });
    assert.equal(res1.done, true);
    assert.equal(res1.toTransfer, 1);
    assert.equal(res1.toSpending, 1);

    // Invalid calendar nextDate in cursor also falls back to minDate on a fresh run.
    await revertTransferBackfill(1);
    await setSetting(CURSOR_KEY, { version: 1, nextDate: "2026-13-01" });
    const res2 = await reclassifyExistingTransfers();
    assert.equal(res2.done, true);
    assert.equal(res2.toTransfer, 1);
    assert.equal(res2.toSpending, 1);

    const byExt = Object.fromEntries(
      (await T`select external_id, is_transfer from fin_transactions`).map((r) => [r.external_id, r.is_transfer]),
    );
    assert.equal(byExt["valid-autopay"], 1);
    assert.equal(byExt["valid-6a"], 0);
    assert.equal(byExt["bad-cal"], 0);
    assert.equal(byExt["bad-unk"], 0);
    assert.equal(byExt["bad-empty"], 0);
  });

  test("active lease blocks revertTransferBackfill; expired lease allows revert and preserves newer version", async () => {
    const bankConn = await createConnection("fakebackfill", { externalId: "bank-1", institution: "Harbor Bank" });
    const chkAcct = await createAccount(bankConn, "chk", "Harbor Checking", "depository", "checking");
    const txId = await insertTx({
      connId: bankConn, accountId: chkAcct, extId: "rev-lease", date: daysAgo(5), amountCents: -15000,
      merchant: "Apex Brokerage Auto Invest", description: "APEX BROKERAGE AUTO INVEST", isTransfer: 0,
    });

    await reclassifyExistingTransfers();
    assert.equal((await T`select is_transfer from fin_transactions where id = ${txId}`)[0].is_transfer, 1);

    await setSetting(LEASE_KEY, { id: "active-worker", until: Date.now() + 60_000 });
    await assert.rejects(() => revertTransferBackfill(1), /active lease/i);
    assert.equal((await T`select is_transfer from fin_transactions where id = ${txId}`)[0].is_transfer, 1);
    assert.equal((await getSetting<{ id: string }>(LEASE_KEY))?.id, "active-worker");

    // Expired lease allows revert; newer VERSION_KEY (2) is preserved when reverting v1.
    await setSetting(LEASE_KEY, { id: "stale-worker", until: Date.now() - 60_000 });
    await setSetting(VERSION_KEY, 2);
    const reverted = await revertTransferBackfill(1);
    assert.deepEqual(reverted, { revertedFromTransfer: 1, revertedFromSpending: 0 });
    assert.equal((await T`select is_transfer from fin_transactions where id = ${txId}`)[0].is_transfer, 0);
    assert.equal(await getSetting(LEASE_KEY), undefined);
    assert.equal(await getSetting<number>(VERSION_KEY), 2);
  });

  test("sharded logs across multiple chunks (skipping empty chunks), lease renewal, and legacy key revert", async () => {
    const bankConn = await createConnection("fakebackfill", { externalId: "bank-1", institution: "Harbor Bank" });
    const chkAcct = await createAccount(bankConn, "chk", "Harbor Checking", "depository", "checking");

    // Chunk 0 [daysAgo(240)..daysAgo(151)]: 1 flip; Chunk 1 [daysAgo(150)..daysAgo(61)]: 0 flips; Chunk 2 [daysAgo(60)..daysAgo(0)]: 1 flip.
    const c0Id = await insertTx({
      connId: bankConn, accountId: chkAcct, extId: "c0-flip", date: daysAgo(240), amountCents: -20000,
      merchant: "Apex Brokerage Auto Invest", description: "APEX BROKERAGE AUTO INVEST", isTransfer: 0,
    });
    await insertTx({
      connId: bankConn, accountId: chkAcct, extId: "c1-noop", date: daysAgo(120), amountCents: -1200,
      merchant: "Harbor Coffee", description: "HARBOR COFFEE", categoryProvider: "FOOD_AND_DRINK", isTransfer: 0,
    });
    const c2Id = await insertTx({
      connId: bankConn, accountId: chkAcct, extId: "c2-flip", date: daysAgo(5), amountCents: -1999,
      merchant: "Orbit Cloud Backup", description: "ORBIT CLOUD BACKUP",
      categoryProvider: "TRANSFER_OUT", categoryDetailed: "TRANSFER_OUT_OTHER_TRANSFER_OUT", isTransfer: 1,
    });

    // Spy on lease renewal statements inside chunk batches.
    const env = getEnv();
    const origDb = env.DB;
    const leaseUpdates: string[] = [];
    const spyDb = new Proxy(origDb, {
      get(target, prop) {
        if (prop === "prepare") {
          return (q: string) => {
            const norm = q.replace(/\s+/g, " ").trim();
            if (/^update fin_settings set value = \?/i.test(norm) && /json_extract\(value, '\$\.id'\) = \?/i.test(norm)) {
              leaseUpdates.push(norm);
            }
            return origDb.prepare(q);
          };
        }
        const v = (target as unknown as Record<string | symbol, unknown>)[prop];
        return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
      },
    });
    bindEnv({ ...env, DB: spyDb });
    try {
      const res = await reclassifyExistingTransfers({ windowDays: 90, maxChunks: 5 });
      assert.deepEqual(res, { done: true, skipped: false, toTransfer: 1, toSpending: 1, chunks: 3 });
    } finally {
      bindEnv(env);
    }
    assert.equal(leaseUpdates.length, 3);

    // Only 2 shards written (:0000 and :0001); empty chunk 1 wrote nothing.
    const shards = await T`
      select key, value from fin_settings where key like ${logKey(1) + ":%"} order by key`;
    assert.deepEqual(shards.map((r) => r.key), [logShardKey(1, 0), logShardKey(1, 1)]);
    assert.deepEqual((JSON.parse(shards[0].value as string) as BackfillLog).to_transfer, [c0Id]);
    assert.deepEqual((JSON.parse(shards[1].value as string) as BackfillLog).to_spending, [c2Id]);

    // Also place a legacy single-key log entry for an extra row to verify combined legacy + shard revert.
    const legacyId = await insertTx({
      connId: bankConn, accountId: chkAcct, extId: "legacy-flip", date: daysAgo(3), amountCents: -30000,
      merchant: "Summit Card Autopay", description: "SUMMIT CARD AUTOPAY", isTransfer: 1,
    });
    await setSetting(logKey(1), { version: 1, to_transfer: [legacyId], to_spending: [] } satisfies BackfillLog);

    const reverted = await revertTransferBackfill(1);
    assert.deepEqual(reverted, { revertedFromTransfer: 2, revertedFromSpending: 1 });
    assert.equal((await T`select is_transfer from fin_transactions where id = ${c0Id}`)[0].is_transfer, 0);
    assert.equal((await T`select is_transfer from fin_transactions where id = ${c2Id}`)[0].is_transfer, 1);
    assert.equal((await T`select is_transfer from fin_transactions where id = ${legacyId}`)[0].is_transfer, 0);
    assert.equal(await getSetting(logKey(1)), undefined);
    assert.equal(await getSetting(logShardKey(1, 0)), undefined);
    assert.equal(await getSetting(logShardKey(1, 1)), undefined);
    assert.equal(await getSetting(CURSOR_KEY), undefined);
    assert.equal(await getSetting(VERSION_KEY), undefined);
  });

  test("more than 100 flipped IDs in a single chunk work via json_each on backfill and revert", async () => {
    const bankConn = await createConnection("fakebackfill", { externalId: "bank-1", institution: "Harbor Bank" });
    const chkAcct = await createAccount(bankConn, "chk", "Harbor Checking", "depository", "checking");
    const d = daysAgo(5);

    const toTransferIds: string[] = [];
    for (let i = 0; i < 80; i++) {
      toTransferIds.push(
        await insertTx({
          connId: bankConn, accountId: chkAcct, extId: `bulk-t-${i}`, date: d, amountCents: -1000 - i,
          merchant: "Summit Card Autopay", description: "SUMMIT CARD AUTOPAY", isTransfer: 0,
        }),
      );
    }

    const toSpendingIds: string[] = [];
    for (let i = 0; i < 45; i++) {
      toSpendingIds.push(
        await insertTx({
          connId: bankConn, accountId: chkAcct, extId: `bulk-s-${i}`, date: d, amountCents: -2000 - i,
          merchant: "Orbit Cloud Backup", description: "ORBIT CLOUD BACKUP",
          categoryProvider: "TRANSFER_OUT", categoryDetailed: "TRANSFER_OUT_OTHER_TRANSFER_OUT", isTransfer: 1,
        }),
      );
    }

    const res = await reclassifyExistingTransfers();
    assert.deepEqual(res, { done: true, skipped: false, toTransfer: 80, toSpending: 45, chunks: 1 });

    const shard = await getSetting<BackfillLog>(logShardKey(1, 0));
    assert.equal(shard?.to_transfer.length, 80);
    assert.equal(shard?.to_spending.length, 45);
    assert.equal((await T`select count(*) as n from fin_transactions where is_transfer = 1`)[0].n, 80);
    assert.equal((await T`select count(*) as n from fin_transactions where is_transfer = 0`)[0].n, 45);

    const reverted = await revertTransferBackfill(1);
    assert.deepEqual(reverted, { revertedFromTransfer: 80, revertedFromSpending: 45 });
    assert.equal((await T`select count(*) as n from fin_transactions where is_transfer = 0`)[0].n, 80);
    assert.equal((await T`select count(*) as n from fin_transactions where is_transfer = 1`)[0].n, 45);
  });
});
