import { closeDb, daysAgo, resetData, startDb, T, W, today } from "../helpers/db";
import { makeFake } from "../helpers/fake-provider";
import { test, describe, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import type { Transaction } from "plaid/legacy";
import { createConnection, syncConnection } from "../../lib/sync";
import { txIn } from "../../lib/providers/plaid";
import { applyRulesToAll, insertRule, parseRule, setMerchantCategory } from "../../lib/rules";
import { listCategories } from "../../lib/categories";
import * as q from "../../lib/queries";
import { buildServer } from "../../lib/mcp";
import { serveMcp } from "../../src/mcp-endpoint";

const fakeBank = makeFake("fakebank");
const fakeCard = makeFake("fakecard");
const fakeBrok = makeFake("fakebrok");

before(async () => {
  await startDb();
  fakeBank.install();
  fakeCard.install();
  fakeBrok.install();
});

beforeEach(async () => {
  await resetData();
  fakeBank.install();
  fakeCard.install();
  fakeBrok.install();
});

after(closeDb);

const near = (a: number, b: number, msg?: string) =>
  assert.ok(Math.abs(a - b) < 0.011, `${msg ?? ""} ${a} vs ${b}`);

describe("recurring and transfer accuracy (DB)", () => {
  test("Finding 1: rent-by-card pair flags checking leg as transfer on sync, deduplicates stream, and avoids double-counted spending", async () => {
    const chkConn = await createConnection("fakebank", { externalId: "bank-1", institution: "Harbor Bank" });
    const ccConn = await createConnection("fakecard", { externalId: "card-1", institution: "Summit Card" });

    const d = daysAgo(5);
    const next = daysAgo(-10);

    fakeBank.onSync = () => ({
      accounts: [{ externalId: "chk", name: "Harbor Checking", type: "depository", subtype: "checking", currency: "USD", current: 5000 }],
      transactions: {
        upsert: [{
          externalId: "chk-rent",
          accountExternalId: "chk",
          date: d,
          amount: -2500,
          currency: "USD",
          description: "NORTHSIDE HOUSING ~ Tran: ACHDW 88412",
          merchant: null,
          category: "RENT_AND_UTILITIES",
          paymentChannel: "other",
        }],
      },
      recurring: [{
        externalId: "s-chk-rent",
        accountExternalId: "chk",
        direction: "outflow",
        description: "NORTHSIDE HOUSING ~ Tran: ACHDW 88412",
        merchant: "",
        category: "RENT_AND_UTILITIES",
        frequency: "MONTHLY",
        averageAmount: -2500,
        lastAmount: -2500,
        lastDate: d,
        predictedNextDate: next,
        isActive: true,
        status: "MATURE",
      }],
      cursor: { n: 1 },
    });

    fakeCard.onSync = () => ({
      accounts: [{ externalId: "cc", name: "Summit Rewards", type: "credit", subtype: "credit card", currency: "USD", current: 2500 }],
      transactions: {
        upsert: [{
          externalId: "cc-rent",
          accountExternalId: "cc",
          date: d,
          amount: -2500,
          currency: "USD",
          description: "NORTHSIDE HOUSING PAYMENT",
          merchant: "Northside Housing Payment",
          category: "RENT_AND_UTILITIES",
          paymentChannel: "online",
        }],
      },
      recurring: [{
        externalId: "s-cc-rent",
        accountExternalId: "cc",
        direction: "outflow",
        description: "NORTHSIDE HOUSING PAYMENT",
        merchant: "Northside Housing Payment",
        category: "RENT_AND_UTILITIES",
        frequency: "MONTHLY",
        averageAmount: -2500,
        lastAmount: -2500,
        lastDate: d,
        predictedNextDate: next,
        isActive: true,
        status: "MATURE",
      }],
      cursor: { n: 1 },
    });

    await syncConnection(chkConn, "connect");
    await syncConnection(ccConn, "connect");

    const txs = await T`select external_id, is_transfer from fin_transactions order by external_id`;
    assert.deepEqual(
      txs.map((r) => ({ id: r.external_id, xfer: r.is_transfer })),
      [
        { id: "cc-rent", xfer: 0 },
        { id: "chk-rent", xfer: 1 },
      ],
    );

    const spend = await q.spendingSummary({ start_date: daysAgo(10), end_date: today(), group_by: "month" });
    near(Number(spend.totals.spent), 2500, "spending not double-counted");

    const rec = await q.recurring({ direction: "outflow" });
    assert.equal(rec.streams.length, 1);
    assert.equal(rec.streams[0].merchant, "Northside Housing Payment");
    near(rec.monthly_outflow, -2500, "monthly_outflow not double-counted");

    const ov = await q.overview();
    assert.equal(ov.upcoming_bills_14d.length, 1);
    assert.equal(ov.upcoming_bills_14d[0].merchant, "Northside Housing Payment");
  });

  test("Finding 1: stream-level dedupe works even without synced transactions", async () => {
    const chkConn = await createConnection("fakebank", { externalId: "bank-s1", institution: "Harbor Bank" });
    const ccConn = await createConnection("fakecard", { externalId: "card-s1", institution: "Summit Card" });
    const d = daysAgo(5);
    const next = daysAgo(-10);

    fakeBank.onSync = () => ({
      accounts: [{ externalId: "chk", name: "Harbor Checking", type: "depository", currency: "USD", current: 5000 }],
      recurring: [{
        externalId: "s-chk", accountExternalId: "chk", direction: "outflow",
        description: "NORTHSIDE HOUSING ACH", merchant: "", category: "RENT_AND_UTILITIES",
        frequency: "MONTHLY", averageAmount: -2500, lastAmount: -2500, lastDate: d, predictedNextDate: next, isActive: true,
      }],
      cursor: { n: 1 },
    });
    fakeCard.onSync = () => ({
      accounts: [{ externalId: "cc", name: "Summit Card", type: "credit", currency: "USD", current: 2500 }],
      recurring: [{
        externalId: "s-cc", accountExternalId: "cc", direction: "outflow",
        description: "NORTHSIDE HOUSING", merchant: "Northside Housing Payment", category: "RENT_AND_UTILITIES",
        frequency: "MONTHLY", averageAmount: -2500, lastAmount: -2500, lastDate: d, predictedNextDate: next, isActive: true,
      }],
      cursor: { n: 1 },
    });

    await syncConnection(chkConn, "connect");
    await syncConnection(ccConn, "connect");

    const rec = await q.recurring({ direction: "outflow" });
    assert.equal(rec.streams.length, 1);
    assert.equal(rec.streams[0].account, "Summit Card");
    near(rec.monthly_outflow, -2500);
  });

  test("Finding 2: brokerage transfers, card autopay, and user-rule transfers are excluded and never overwrite is_transfer_rule", async () => {
    const brokConn = await createConnection("fakebrok", { externalId: "brok-1", institution: "Apex Wealth" });
    const bankConn = await createConnection("fakebank", { externalId: "bank-2", institution: "Harbor Bank" });
    const d = daysAgo(4);
    const next = daysAgo(-10);

    fakeBrok.onSync = () => ({
      accounts: [{ externalId: "inv1", name: "Apex Brokerage", type: "investment", currency: "USD", current: 25000 }],
      cursor: { n: 1 },
    });
    fakeBank.onSync = () => ({
      accounts: [{ externalId: "chk", name: "Harbor Checking", type: "depository", currency: "USD", current: 8000 }],
      transactions: {
        upsert: [
          { externalId: "t-brok1", accountExternalId: "chk", date: d, amount: -500, currency: "USD", description: "APEX BROKERAGE AUTO INVEST", merchant: "Apex Brokerage Auto Invest", category: "GENERAL_SERVICES" },
          { externalId: "t-brok2", accountExternalId: "chk", date: d, amount: -300, currency: "USD", description: "APEX WEALTH RECURRING", merchant: "Apex Wealth", category: "GENERAL_SERVICES" },
          { externalId: "t-autopay", accountExternalId: "chk", date: d, amount: -1200, currency: "USD", description: "SUMMIT CARD AUTOPAY", merchant: "Summit Card Autopay", category: "LOAN_PAYMENTS" },
          { externalId: "t-electric", accountExternalId: "chk", date: d, amount: -90, currency: "USD", description: "CITY ELECTRIC AUTOPAY", merchant: "City Electric Autopay", category: "RENT_AND_UTILITIES" },
          { externalId: "t-club", accountExternalId: "chk", date: d, amount: -45, currency: "USD", description: "HARBOR CLUB", merchant: "Harbor Club", category: "ENTERTAINMENT" },
        ],
      },
      recurring: [
        { externalId: "r-brok1", accountExternalId: "chk", direction: "outflow", description: "APEX BROKERAGE AUTO INVEST", merchant: "Apex Brokerage Auto Invest", category: "GENERAL_SERVICES", frequency: "BIWEEKLY", averageAmount: -500, lastAmount: -500, lastDate: d, predictedNextDate: next, isActive: true },
        { externalId: "r-brok2", accountExternalId: "chk", direction: "outflow", description: "APEX WEALTH RECURRING", merchant: "Apex Wealth", category: "GENERAL_SERVICES", frequency: "MONTHLY", averageAmount: -300, lastAmount: -300, lastDate: d, predictedNextDate: next, isActive: true },
        { externalId: "r-autopay", accountExternalId: "chk", direction: "outflow", description: "SUMMIT CARD AUTOPAY", merchant: "Summit Card Autopay", category: "LOAN_PAYMENTS", frequency: "MONTHLY", averageAmount: -1200, lastAmount: -1200, lastDate: d, predictedNextDate: next, isActive: true },
        { externalId: "r-electric", accountExternalId: "chk", direction: "outflow", description: "CITY ELECTRIC AUTOPAY", merchant: "City Electric Autopay", category: "RENT_AND_UTILITIES", frequency: "MONTHLY", averageAmount: -90, lastAmount: -90, lastDate: d, predictedNextDate: next, isActive: true },
        { externalId: "r-club", accountExternalId: "chk", direction: "outflow", description: "HARBOR CLUB", merchant: "Harbor Club", category: "ENTERTAINMENT", frequency: "MONTHLY", averageAmount: -45, lastAmount: -45, lastDate: d, predictedNextDate: next, isActive: true },
      ],
      cursor: { n: 1 },
    });

    await syncConnection(brokConn, "connect");
    await syncConnection(bankConn, "connect");

    const xferRows = await T`select external_id, is_transfer from fin_transactions order by external_id`;
    assert.deepEqual(
      xferRows.map((r) => ({ id: r.external_id, xfer: r.is_transfer })),
      [
        { id: "t-autopay", xfer: 1 },
        { id: "t-brok1", xfer: 1 },
        { id: "t-brok2", xfer: 1 },
        { id: "t-club", xfer: 0 },
        { id: "t-electric", xfer: 0 },
      ],
    );

    let rec = await q.recurring({ direction: "outflow" });
    assert.deepEqual(rec.streams.map((s) => s.merchant).sort(), ["City Electric Autopay", "Harbor Club"]);
    near(rec.monthly_outflow, -135);

    // User rule marks "Harbor Club" as transfer -> stream is excluded; rule on "Apex Wealth" with is_transfer=false restores the stream and is preserved across sync.
    const cats = await listCategories();
    await insertRule(parseRule({ match: { merchant_contains: "Harbor Club" }, action: { is_transfer: true } }, cats));
    await insertRule(parseRule({ match: { merchant_contains: "Apex Wealth" }, action: { is_transfer: false } }, cats));
    await applyRulesToAll();

    rec = await q.recurring({ direction: "outflow" });
    assert.deepEqual(rec.streams.map((s) => s.merchant).sort(), ["Apex Wealth", "City Electric Autopay"]);
    near(rec.monthly_outflow, -390);

    // Re-sync respects is_transfer_rule (never clobbers rule decision).
    await syncConnection(bankConn, "cron");
    const [apexRuleRow] = await T`select is_transfer_rule from fin_transactions where external_id = 't-brok2'`;
    assert.equal(apexRuleRow.is_transfer_rule, 0);
  });

  test("Finding 3: stale streams are marked inactive and excluded from active_only and monthly_outflow", async () => {
    const connId = await createConnection("fakebank", { externalId: "bank-3", institution: "Harbor Bank" });
    fakeBank.onSync = () => ({
      accounts: [{ externalId: "chk", name: "Harbor Checking", type: "depository", currency: "USD", current: 3000 }],
      recurring: [
        { externalId: "m-stale", accountExternalId: "chk", direction: "outflow", merchant: "Old Monthly Box", frequency: "MONTHLY", averageAmount: -40, lastAmount: -40, lastDate: daysAgo(66), predictedNextDate: daysAgo(35), isActive: true },
        { externalId: "a-grace", accountExternalId: "chk", direction: "outflow", merchant: "Annual Domain", frequency: "ANNUALLY", averageAmount: -120, lastAmount: -120, lastDate: daysAgo(406), predictedNextDate: daysAgo(40), isActive: true },
        { externalId: "a-stale", accountExternalId: "chk", direction: "outflow", merchant: "Expired Annual", frequency: "ANNUALLY", averageAmount: -240, lastAmount: -240, lastDate: daysAgo(766), predictedNextDate: daysAgo(400), isActive: true },
        { externalId: "w-grace", accountExternalId: "chk", direction: "outflow", merchant: "Weekly Produce", frequency: "WEEKLY", averageAmount: -30, lastAmount: -30, lastDate: daysAgo(27), predictedNextDate: daysAgo(20), isActive: true },
        { externalId: "w-stale", accountExternalId: "chk", direction: "outflow", merchant: "Old Weekly Paper", frequency: "WEEKLY", averageAmount: -15, lastAmount: -15, lastDate: daysAgo(42), predictedNextDate: daysAgo(35), isActive: true },
      ],
      cursor: { n: 1 },
    });
    await syncConnection(connId, "connect");

    const active = await q.recurring({ direction: "outflow" });
    assert.deepEqual(active.streams.map((s) => s.merchant).sort(), ["Annual Domain", "Weekly Produce"]);
    const expectedMonthly = Math.round((-120 / 12 - 30 * (52 / 12)) * 100) / 100;
    near(active.monthly_outflow, expectedMonthly);

    const all = await q.recurring({ direction: "outflow", active_only: false });
    assert.equal(all.streams.length, 5);
    assert.equal(all.streams.find((s) => s.merchant === "Old Monthly Box")!.is_active, false);
    assert.equal(all.streams.find((s) => s.merchant === "Expired Annual")!.is_active, false);
    assert.equal(all.streams.find((s) => s.merchant === "Old Weekly Paper")!.is_active, false);
    assert.equal(all.streams.find((s) => s.merchant === "Annual Domain")!.is_active, true);
    assert.equal(all.streams.find((s) => s.merchant === "Weekly Produce")!.is_active, true);
    near(all.monthly_outflow, expectedMonthly, "inactive streams never inflate monthly_outflow");
  });

  test("Finding 4: merges same subscription split across accounts, preserves earliest first_date, and keeps distinct merchants apart", async () => {
    const connA = await createConnection("fakebank", { externalId: "card-a", institution: "Old Issuer" });
    const connB = await createConnection("fakecard", { externalId: "card-b", institution: "New Issuer" });

    fakeBank.onSync = () => ({
      accounts: [{ externalId: "oldcc", name: "Old Card", type: "credit", currency: "USD", current: 100 }],
      recurring: [
        { externalId: "cs-old", accountExternalId: "oldcc", direction: "outflow", merchant: "CloudStream *4821", frequency: "MONTHLY", averageAmount: -19.99, lastAmount: -19.99, firstDate: daysAgo(365), lastDate: daysAgo(60), predictedNextDate: daysAgo(30), isActive: true },
        { externalId: "gym", accountExternalId: "oldcc", direction: "outflow", merchant: "Metro Gym", frequency: "MONTHLY", averageAmount: -19.99, lastAmount: -19.99, firstDate: daysAgo(180), lastDate: daysAgo(10), predictedNextDate: daysAgo(-20), isActive: true },
      ],
      cursor: { n: 1 },
    });
    fakeCard.onSync = () => ({
      accounts: [{ externalId: "newcc", name: "New Card", type: "credit", currency: "USD", current: 50 }],
      recurring: [
        { externalId: "cs-new", accountExternalId: "newcc", direction: "outflow", merchant: "CloudStream Inc", frequency: "MONTHLY", averageAmount: -19.99, lastAmount: -19.99, firstDate: daysAgo(45), lastDate: daysAgo(5), predictedNextDate: daysAgo(-25), isActive: true },
      ],
      cursor: { n: 1 },
    });

    await syncConnection(connA, "connect");
    await syncConnection(connB, "connect");

    const rec = await q.recurring({ direction: "outflow" });
    assert.equal(rec.streams.length, 2);
    const cs = rec.streams.find((s) => s.account === "New Card")!;
    assert.equal(cs.merchant, "CloudStream Inc");
    assert.equal(cs.first_date, daysAgo(365));
    assert.ok(rec.streams.some((s) => s.merchant === "Metro Gym"));
    near(rec.monthly_outflow, -39.98);
  });

  test("Finding 6a: Plaid TRANSFER_OUT_OTHER_TRANSFER_OUT on real merchants stays spending and recurring", async () => {
    const connId = await createConnection("fakebank", { externalId: "bank-6a", institution: "Harbor Bank" });
    const d = daysAgo(5);
    const next = daysAgo(-10);

    const plaidTx = (id: string, merchant: string, detailed: string) =>
      txIn({
        transaction_id: id,
        account_id: "chk",
        date: d,
        amount: 15,
        iso_currency_code: "USD",
        name: merchant.toUpperCase(),
        merchant_name: merchant,
        pending: false,
        payment_channel: "online",
        personal_finance_category: { primary: "TRANSFER_OUT", detailed, confidence_level: "MEDIUM" },
      } as unknown as Transaction);

    fakeBank.onSync = () => ({
      accounts: [{ externalId: "chk", name: "Harbor Checking", type: "depository", currency: "USD", current: 2000 }],
      transactions: {
        upsert: [
          plaidTx("t-orbit", "Orbit Cloud Backup", "TRANSFER_OUT_OTHER_TRANSFER_OUT"),
          plaidTx("t-domain", "DomainForge Registrar", "TRANSFER_OUT_OTHER_TRANSFER_OUT"),
          plaidTx("t-news", "Daily Dispatch News", "TRANSFER_OUT_OTHER_TRANSFER_OUT"),
          plaidTx("t-sav", "Vault Savings", "TRANSFER_OUT_SAVINGS"),
          plaidTx("t-inv", "Apex Brokerage", "TRANSFER_OUT_INVESTMENT_AND_RETIREMENT_FUNDS"),
        ],
      },
      recurring: [
        { externalId: "r-orbit", accountExternalId: "chk", direction: "outflow", merchant: "Orbit Cloud Backup", description: "ORBIT CLOUD BACKUP", category: "TRANSFER_OUT", frequency: "MONTHLY", averageAmount: -15, lastAmount: -15, lastDate: d, predictedNextDate: next, isActive: true },
        { externalId: "r-sav", accountExternalId: "chk", direction: "outflow", merchant: "Vault Savings", description: "VAULT SAVINGS", category: "TRANSFER_OUT", frequency: "MONTHLY", averageAmount: -15, lastAmount: -15, lastDate: d, predictedNextDate: next, isActive: true },
      ],
      cursor: { n: 1 },
    });

    await syncConnection(connId, "connect");

    const rows = await T`select external_id, is_transfer from fin_transactions order by external_id`;
    assert.deepEqual(
      rows.map((r) => ({ id: r.external_id, xfer: r.is_transfer })),
      [
        { id: "t-domain", xfer: 0 },
        { id: "t-inv", xfer: 1 },
        { id: "t-news", xfer: 0 },
        { id: "t-orbit", xfer: 0 },
        { id: "t-sav", xfer: 1 },
      ],
    );

    const spend = await q.spendingSummary({ start_date: daysAgo(10), end_date: today(), group_by: "month" });
    near(Number(spend.totals.spent), 45, "real TRANSFER_OUT merchants count as spending");

    const rec = await q.recurring({ direction: "outflow" });
    assert.deepEqual(rec.streams.map((s) => s.merchant), ["Orbit Cloud Backup"]);
    near(rec.monthly_outflow, -15);
  });

  test("Finding 7: blank merchants normalize to null on sync and clean raw ACH descriptions in recurring and overview", async () => {
    const connId = await createConnection("fakebank", { externalId: "bank-7", institution: "Harbor Bank" });
    const d = daysAgo(5);
    const next = daysAgo(-7);

    fakeBank.onSync = () => ({
      accounts: [{ externalId: "chk", name: "Harbor Checking", type: "depository", currency: "USD", current: 4000 }],
      transactions: {
        upsert: [
          { externalId: "t-blank", accountExternalId: "chk", date: d, amount: -1400, currency: "USD", description: "NORTHSIDE HOUSING ~ Tran: ACHDW 00918234", merchant: "   ", category: "RENT_AND_UTILITIES" },
        ],
      },
      recurring: [
        { externalId: "r-ach", accountExternalId: "chk", direction: "outflow", description: "NORTHSIDE HOUSING ~ Tran: ACHDW 00918234", merchant: "", category: "RENT_AND_UTILITIES", frequency: "MONTHLY", averageAmount: -1400, lastAmount: -1400, lastDate: d, predictedNextDate: next, isActive: true },
        { externalId: "r-fee", accountExternalId: "chk", direction: "outflow", description: "ANNUAL MEMBERSHIP FEE #99281", merchant: null, category: "GENERAL_SERVICES", frequency: "ANNUALLY", averageAmount: -120, lastAmount: -120, lastDate: d, predictedNextDate: next, isActive: true },
      ],
      cursor: { n: 1 },
    });

    await syncConnection(connId, "connect");

    const [txRow] = await T`select id, merchant from fin_transactions where external_id = 't-blank'`;
    assert.equal(txRow.merchant, null, "whitespace merchant stored as null");
    const [viewRow] = await T`select merchant from agent_transactions where id = ${txRow.id}`;
    assert.equal(viewRow.merchant, "NORTHSIDE HOUSING ~ Tran: ACHDW 00918234", "coalesce(merchant, description) never returns empty string");

    const rec = await q.recurring({ direction: "outflow" });
    assert.deepEqual(rec.streams.map((s) => s.merchant).sort(), ["ANNUAL MEMBERSHIP FEE", "NORTHSIDE HOUSING"]);

    const ov = await q.overview();
    assert.deepEqual(ov.upcoming_bills_14d.map((b) => b.merchant).sort(), ["ANNUAL MEMBERSHIP FEE", "NORTHSIDE HOUSING"]);

    // Verify MCP find_recurring returns the cleaned streams too.
    const res = await serveMcp(
      new Request("http://localhost/api/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "find_recurring", arguments: { direction: "outflow" } } }),
      }),
      buildServer,
    );
    const mcpData = JSON.parse((await res.json() as { result: { content: { text: string }[] } }).result.content[0].text);
    assert.deepEqual(mcpData.streams.map((s: { merchant: string }) => s.merchant).sort(), ["ANNUAL MEMBERSHIP FEE", "NORTHSIDE HOUSING"]);
  });

  test("pre-existing DB row with empty-string merchant is still cleaned by recurring()", async () => {
    const connId = await createConnection("fakebank", { externalId: "bank-7b", institution: "Harbor Bank" });
    await syncConnection(connId, "connect");
    const [acct] = await T`select id from fin_accounts where connection_id = ${connId}`;
    await W`
      insert into fin_recurring_streams (connection_id, external_id, account_id, direction, description, merchant, category, frequency, average_amount_cents, last_amount_cents, last_date, predicted_next_date, is_active, status)
      values (${connId}, 'manual-blank', ${acct.id}, 'outflow', 'ORBIT BACKUP WEB ID: 88123', '', 'GENERAL_SERVICES', 'MONTHLY', -1900, -1900, ${daysAgo(5)}, ${daysAgo(-20)}, 1, 'MATURE')`;

    const rec = await q.recurring();
    assert.equal(rec.streams.length, 1);
    assert.equal(rec.streams[0].merchant, "ORBIT BACKUP");
  });

  test("regression: unrelated checking bills, online retail refunds, and mortgage/auto autopays stay non-transfer", async () => {
    const chkConn = await createConnection("fakebank", { externalId: "bank-reg", institution: "Harbor Bank" });
    const ccConn = await createConnection("fakecard", { externalId: "card-reg", institution: "Summit Card" });
    const d = daysAgo(5);
    const next = daysAgo(-15);

    fakeBank.onSync = () => ({
      accounts: [{ externalId: "chk", name: "Harbor Checking", type: "depository", currency: "USD", current: 9000 }],
      transactions: {
        upsert: [
          { externalId: "chk-water", accountExternalId: "chk", date: d, amount: -50, currency: "USD", description: "CITY WATER PAYMENT", merchant: null, category: "RENT_AND_UTILITIES", paymentChannel: "other" },
          { externalId: "chk-online-buy", accountExternalId: "chk", date: d, amount: -85, currency: "USD", description: "HARBOR SUPPLY", merchant: "Harbor Supply", category: "GENERAL_MERCHANDISE", paymentChannel: "online" },
          { externalId: "chk-mtg", accountExternalId: "chk", date: d, amount: -1800, currency: "USD", description: "AUTOPAY NORTHWEST MORTGAGE", merchant: "AUTOPAY NORTHWEST MORTGAGE", category: "LOAN_PAYMENTS", categoryDetailed: "LOAN_PAYMENTS_MORTGAGE_PAYMENT", paymentChannel: "other" },
          { externalId: "chk-auto", accountExternalId: "chk", date: d, amount: -420, currency: "USD", description: "AUTOPAY WELLS FARGO AUTO", merchant: "AUTOPAY WELLS FARGO AUTO", category: "LOAN_PAYMENTS", categoryDetailed: "LOAN_PAYMENTS_CAR_PAYMENT", paymentChannel: "other" },
        ],
      },
      recurring: [
        { externalId: "r-water", accountExternalId: "chk", direction: "outflow", description: "CITY WATER PAYMENT", merchant: "", category: "RENT_AND_UTILITIES", frequency: "MONTHLY", averageAmount: -50, lastAmount: -50, lastDate: d, predictedNextDate: next, isActive: true },
        { externalId: "r-mtg", accountExternalId: "chk", direction: "outflow", description: "AUTOPAY NORTHWEST MORTGAGE", merchant: "AUTOPAY NORTHWEST MORTGAGE", category: "LOAN_PAYMENTS", frequency: "MONTHLY", averageAmount: -1800, lastAmount: -1800, lastDate: d, predictedNextDate: next, isActive: true },
        { externalId: "r-auto", accountExternalId: "chk", direction: "outflow", description: "AUTOPAY WELLS FARGO AUTO", merchant: "AUTOPAY WELLS FARGO AUTO", category: "LOAN_PAYMENTS", frequency: "MONTHLY", averageAmount: -420, lastAmount: -420, lastDate: d, predictedNextDate: next, isActive: true },
        { externalId: "r-stale-old", accountExternalId: "chk", direction: "outflow", description: "ANCIENT BOX", merchant: "Ancient Box", category: "GENERAL_SERVICES", frequency: "MONTHLY", averageAmount: -25, lastAmount: -25, lastDate: daysAgo(800), predictedNextDate: daysAgo(770), isActive: true },
      ],
      cursor: { n: 1 },
    });

    fakeCard.onSync = () => ({
      accounts: [{ externalId: "cc", name: "Summit Card", type: "credit", currency: "USD", current: 500 }],
      transactions: {
        upsert: [
          { externalId: "cc-bistro", accountExternalId: "cc", date: d, amount: -50, currency: "USD", description: "CORNER BISTRO", merchant: "Corner Bistro", category: "FOOD_AND_DRINK", paymentChannel: "in store" },
          { externalId: "cc-refund", accountExternalId: "cc", date: d, amount: 85, currency: "USD", description: "NORTHSTAR RETAIL", merchant: "Northstar Retail", category: "GENERAL_MERCHANDISE", paymentChannel: "online" },
        ],
      },
      cursor: { n: 1 },
    });

    await syncConnection(chkConn, "connect");
    await syncConnection(ccConn, "connect");

    const xferRows = await T`select external_id, is_transfer from fin_transactions order by external_id`;
    assert.ok(xferRows.every((r) => r.is_transfer === 0), `expected all non-transfer, got ${JSON.stringify(xferRows)}`);

    const rec = await q.recurring({ direction: "outflow" });
    assert.deepEqual(
      rec.streams.map((s) => s.merchant).sort(),
      ["AUTOPAY NORTHWEST MORTGAGE", "AUTOPAY WELLS FARGO AUTO", "CITY WATER PAYMENT"],
    );
  });

  test("Finding 5: mis-categorised AI vendor fixed + usage avoids double-counting and updates overview/MCP", async () => {
    const connId = await createConnection("fakebank", { externalId: "bank-f5a", institution: "Harbor Bank" });
    fakeBank.onSync = () => ({
      accounts: [{ externalId: "cc", name: "Summit Card", type: "credit", currency: "USD", current: 500 }],
      transactions: {
        upsert: [
          { externalId: "v-fixed", accountExternalId: "cc", date: daysAgo(20), amount: -22, currency: "USD", description: "VECTOR AI", merchant: "Vector AI", category: "FOOD_AND_DRINK", paymentChannel: "online" },
          { externalId: "v-u1", accountExternalId: "cc", date: daysAgo(15), amount: -200, currency: "USD", description: "VECTOR AI", merchant: "Vector AI", category: "FOOD_AND_DRINK", paymentChannel: "online" },
          { externalId: "v-u2", accountExternalId: "cc", date: daysAgo(10), amount: -20, currency: "USD", description: "VECTOR AI", merchant: "Vector AI", category: "FOOD_AND_DRINK", paymentChannel: "online" },
          { externalId: "v-u3", accountExternalId: "cc", date: daysAgo(5), amount: -20, currency: "USD", description: "VECTOR AI", merchant: "Vector AI", category: "FOOD_AND_DRINK", paymentChannel: "online" },
          { externalId: "v-u4", accountExternalId: "cc", date: daysAgo(2), amount: -18, currency: "USD", description: "VECTOR AI", merchant: "Vector AI", category: "FOOD_AND_DRINK", paymentChannel: "online" },
        ],
      },
      recurring: [
        { externalId: "r-vec", accountExternalId: "cc", direction: "outflow", merchant: "Vector AI", description: "VECTOR AI", category: "FOOD_AND_DRINK", frequency: "MONTHLY", averageAmount: -22, lastAmount: -22, lastDate: daysAgo(20), predictedNextDate: daysAgo(-10), isActive: true },
      ],
      cursor: { n: 1 },
    });
    await syncConnection(connId, "connect");

    const rec = await q.recurring({ direction: "outflow" });
    assert.equal(rec.streams.length, 2);
    const fixed = rec.streams.find((s) => s.kind === "fixed")!;
    const usage = rec.streams.find((s) => s.kind === "usage")!;
    assert.equal(fixed.average_amount, -22);
    assert.equal(fixed.charge_count, null);
    assert.equal(usage.average_amount, -258);
    assert.equal(usage.monthly_equivalent, -258);
    assert.equal(usage.charge_count, 4);
    assert.equal(usage.predicted_next_date, null);
    near(rec.monthly_outflow, -280, "fixed + usage = -280 with zero double-counting");

    const ov = await q.overview();
    assert.equal(ov.upcoming_bills_14d.length, 1);
    assert.equal(ov.upcoming_bills_14d[0].merchant, "Vector AI");
    assert.equal(ov.upcoming_bills_14d[0].average_amount, -22);

    const mcpRes = await serveMcp(
      new Request("http://localhost/api/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "find_recurring", arguments: { direction: "outflow" } } }),
      }),
      buildServer,
    );
    const mcpData = JSON.parse((await mcpRes.json() as { result: { content: { text: string }[] } }).result.content[0].text);
    assert.equal(mcpData.streams.length, 2);
    near(mcpData.monthly_outflow, -280);
  });

  test("Finding 5: usage-based vendor without fixed stream surfaces while Corner Espresso retail is filtered out", async () => {
    const connId = await createConnection("fakebank", { externalId: "bank-f5b", institution: "Harbor Bank" });
    fakeBank.onSync = () => ({
      accounts: [{ externalId: "cc", name: "Summit Card", type: "credit", currency: "USD", current: 500 }],
      transactions: {
        upsert: [
          { externalId: "cc-1", accountExternalId: "cc", date: daysAgo(45), amount: -45, currency: "USD", description: "CLOUDCOMPUTE API", merchant: "CloudCompute API", category: "FOOD_AND_DRINK", paymentChannel: "online" },
          { externalId: "cc-2", accountExternalId: "cc", date: daysAgo(38), amount: -120, currency: "USD", description: "CLOUDCOMPUTE API", merchant: "CloudCompute API", category: "FOOD_AND_DRINK", paymentChannel: "online" },
          { externalId: "cc-3", accountExternalId: "cc", date: daysAgo(10), amount: -85, currency: "USD", description: "CLOUDCOMPUTE API", merchant: "CloudCompute API", category: "FOOD_AND_DRINK", paymentChannel: "online" },
          ...Array.from({ length: 8 }, (_, i) => ({
            externalId: `esp-m1-${i}`,
            accountExternalId: "cc",
            date: daysAgo(35 + i * 2),
            amount: -(5 + (i % 7)),
            currency: "USD",
            description: "CORNER ESPRESSO",
            merchant: "Corner Espresso",
            category: "FOOD_AND_DRINK",
            paymentChannel: "online",
          })),
          ...Array.from({ length: 8 }, (_, i) => ({
            externalId: `esp-m0-${i}`,
            accountExternalId: "cc",
            date: daysAgo(2 + i * 2),
            amount: -(5 + (i % 6)),
            currency: "USD",
            description: "CORNER ESPRESSO",
            merchant: "Corner Espresso",
            category: "FOOD_AND_DRINK",
            paymentChannel: "online",
          })),
        ],
      },
      cursor: { n: 1 },
    });
    await syncConnection(connId, "connect");

    const rec = await q.recurring({ direction: "outflow" });
    assert.equal(rec.streams.length, 1);
    assert.equal(rec.streams[0].id, "usage:cloudcompute api");
    assert.equal(rec.streams[0].kind, "usage");
    assert.equal(rec.streams[0].charge_count, 1);
    near(rec.monthly_outflow, -125);

    // Overriding CloudCompute API to TRANSFER_OUT excludes its usage stream
    await setMerchantCategory("CloudCompute API", "TRANSFER_OUT");
    const recAfter = await q.recurring({ direction: "outflow" });
    assert.equal(recAfter.streams.length, 0);
  });

  test("Finding 6b: setMerchantCategory flips transfer & category in agent_transactions and find_recurring, and reverts cleanly", async () => {
    const connId = await createConnection("fakebank", { externalId: "bank-6b", institution: "Harbor Bank" });
    const d = daysAgo(5);
    const next = daysAgo(-15);

    fakeBank.onSync = () => ({
      accounts: [{ externalId: "chk", name: "Harbor Checking", type: "depository", currency: "USD", current: 3000 }],
      transactions: {
        upsert: [
          { externalId: "t-orbit", accountExternalId: "chk", date: d, amount: -15, currency: "USD", description: "ORBIT CLOUD BACKUP", merchant: "Orbit Cloud Backup", category: "TRANSFER_OUT", categoryDetailed: "TRANSFER_OUT_ACCOUNT_TRANSFER", isTransfer: true },
          { externalId: "t-gym", accountExternalId: "chk", date: d, amount: -65, currency: "USD", description: "METRO GYM", merchant: "Metro Gym", category: "FOOD_AND_DRINK" },
        ],
      },
      recurring: [
        { externalId: "r-orbit", accountExternalId: "chk", direction: "outflow", merchant: "Orbit Cloud Backup", description: "ORBIT CLOUD BACKUP", category: "TRANSFER_OUT", frequency: "MONTHLY", averageAmount: -15, lastAmount: -15, lastDate: d, predictedNextDate: next, isActive: true },
        { externalId: "r-gym", accountExternalId: "chk", direction: "outflow", merchant: "Metro Gym", description: "METRO GYM", category: "FOOD_AND_DRINK", frequency: "MONTHLY", averageAmount: -65, lastAmount: -65, lastDate: d, predictedNextDate: next, isActive: true },
      ],
      cursor: { n: 1 },
    });
    await syncConnection(connId, "connect");

    // Initially Orbit Cloud Backup is excluded as transfer; Metro Gym shows FOOD_AND_DRINK.
    let rec = await q.recurring({ direction: "outflow" });
    assert.deepEqual(rec.streams.map((s) => ({ m: s.merchant, c: s.category })), [{ m: "Metro Gym", c: "FOOD_AND_DRINK" }]);

    // Override Orbit Cloud Backup -> ENTERTAINMENT (spend category flips is_transfer = 0)
    const r1 = await setMerchantCategory("Orbit Cloud Backup", "ENTERTAINMENT");
    assert.ok(r1.ruleId);
    assert.equal(r1.transactions, 1);
    const [orbitTx] = await T`select category, is_transfer from agent_transactions where merchant = 'Orbit Cloud Backup'`;
    assert.equal(orbitTx.category, "ENTERTAINMENT");
    assert.equal(orbitTx.is_transfer, 0);

    // Override Metro Gym -> PERSONAL_CARE
    const r2 = await setMerchantCategory("Metro Gym", "PERSONAL_CARE");
    assert.ok(r2.ruleId);
    assert.equal(r2.transactions, 1);
    const [gymTx] = await T`select category from agent_transactions where merchant = 'Metro Gym'`;
    assert.equal(gymTx.category, "PERSONAL_CARE");

    rec = await q.recurring({ direction: "outflow" });
    assert.deepEqual(
      rec.streams.map((s) => ({ m: s.merchant, c: s.category })).sort((a, b) => a.m.localeCompare(b.m)),
      [
        { m: "Metro Gym", c: "PERSONAL_CARE" },
        { m: "Orbit Cloud Backup", c: "ENTERTAINMENT" },
      ],
    );
    near(rec.monthly_outflow, -80);

    // Clear Orbit Cloud Backup override -> reverts cleanly to TRANSFER_OUT / is_transfer = 1 and disappears from recurring
    const cleared = await setMerchantCategory("Orbit Cloud Backup", null);
    assert.equal(cleared.ruleId, null);
    assert.equal(cleared.transactions, 1);
    const [orbitReverted] = await T`select category, is_transfer from agent_transactions where merchant = 'Orbit Cloud Backup'`;
    assert.equal(orbitReverted.category, "TRANSFER_OUT");
    assert.equal(orbitReverted.is_transfer, 1);

    rec = await q.recurring({ direction: "outflow" });
    assert.deepEqual(rec.streams.map((s) => ({ m: s.merchant, c: s.category })), [{ m: "Metro Gym", c: "PERSONAL_CARE" }]);
    near(rec.monthly_outflow, -65);
  });
});
