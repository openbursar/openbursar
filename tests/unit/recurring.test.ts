import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  cleanMerchantName,
  isStreamActive,
  normalizeMerchantKey,
  processRecurringStreams,
  type RawRecurringStream,
} from "../../lib/recurring";
import { detectTransferPairIds, isValidIsoDate, looksLikeTransfer, looksLikeTransferMerchantOrDesc, type PairTx } from "../../lib/transfers";

describe("cleanMerchantName", () => {
  test("returns trimmed merchant when present and non-blank", () => {
    assert.equal(cleanMerchantName("  Orbit Cloud Backup  ", "ORBIT ~ Tran: ACHDW 9912"), "Orbit Cloud Backup");
  });

  test("treats empty or whitespace-only merchant as missing and cleans description", () => {
    assert.equal(cleanMerchantName("", "NORTHSIDE HOUSING ~ Tran: ACHDW 00918234"), "NORTHSIDE HOUSING");
    assert.equal(cleanMerchantName("   ", "ANNUAL MEMBERSHIP FEE #99281"), "ANNUAL MEMBERSHIP FEE");
    assert.equal(cleanMerchantName(null, "METRO GYM WEB ID: 9918273"), "METRO GYM");
    assert.equal(cleanMerchantName(undefined, "CloudStream *4821"), "CloudStream");
    assert.equal(cleanMerchantName("", "ORBIT BACKUP DES:SUBS INDN:OWNER CO ID:123456"), "ORBIT BACKUP");
    assert.equal(cleanMerchantName(null, "NORTHSIDE HOUSING ACHDW 11/18/2026"), "NORTHSIDE HOUSING");
    assert.equal(cleanMerchantName(null, "VALLEY WATER 98765432"), "VALLEY WATER");
  });

  test("preserves DES/TRACE words without colon/hash and non-digit star suffixes", () => {
    assert.equal(cleanMerchantName(null, "DES MOINES WATER WORKS"), "DES MOINES WATER WORKS");
    assert.equal(cleanMerchantName(null, "TRACE MINERAL LABS"), "TRACE MINERAL LABS");
    assert.equal(cleanMerchantName(null, "PAYPAL *CLOUDHOST"), "PAYPAL *CLOUDHOST");
    assert.equal(cleanMerchantName(null, "A*TRADE"), "A*TRADE");
    assert.equal(cleanMerchantName(null, "CloudStream *4821"), "CloudStream");
  });

  test("strips dangling separators and falls back safely when blank", () => {
    assert.equal(cleanMerchantName("", " - ~ * : "), "- ~ * :");
    assert.equal(cleanMerchantName("   ", "   "), "Unknown");
    assert.equal(cleanMerchantName(null, null), "Unknown");
  });
});

describe("normalizeMerchantKey", () => {
  test("normalizes suffixes, punctuation, and store codes to a stable key", () => {
    assert.equal(normalizeMerchantKey("CloudStream *4821"), "cloudstream");
    assert.equal(normalizeMerchantKey("CloudStream Inc"), "cloudstream");
    assert.equal(normalizeMerchantKey("CloudStream, LLC."), "cloudstream");
    assert.equal(normalizeMerchantKey("CloudStream.com"), "cloudstream");
    assert.equal(normalizeMerchantKey("Orbit Cloud Backup Corp."), "orbit cloud backup");
    assert.equal(normalizeMerchantKey("   "), "");
  });
});

describe("looksLikeTransfer", () => {
  test("recognizes credit card autopay and brokerage transfers without false positives on utilities", () => {
    assert.equal(looksLikeTransfer({ merchant: "Summit Card Autopay", description: "SUMMIT CARD AUTOPAY" }), true);
    assert.equal(looksLikeTransfer({ merchant: "Apex Brokerage Auto Invest", description: "APEX BROKERAGE AUTO INVEST", accountType: "depository" }), true);
    assert.equal(looksLikeTransfer({ merchant: "Apex Wealth", description: "APEX WEALTH ACH", accountType: "depository", investmentInstitutions: ["Apex Wealth"] }), true);
    assert.equal(looksLikeTransfer({ merchant: "Apex Wealth", description: "APEX WEALTH", accountType: "credit", investmentInstitutions: ["Apex Wealth"] }), false);
    assert.equal(looksLikeTransfer({ merchant: "City Electric Autopay", description: "CITY ELECTRIC AUTOPAY", accountType: "depository" }), false);
    assert.equal(looksLikeTransfer({ merchant: "Northside Housing Payment", description: "NORTHSIDE HOUSING PAYMENT", accountType: "credit" }), false);
  });

  test("Finding 6a: TRANSFER_OUT_OTHER_TRANSFER_OUT on a real merchant is not a transfer", () => {
    assert.equal(looksLikeTransfer({
      category: "TRANSFER_OUT",
      categoryDetailed: "TRANSFER_OUT_OTHER_TRANSFER_OUT",
      merchant: "Orbit Cloud Backup",
      description: "ORBIT CLOUD BACKUP",
    }), false);
    assert.equal(looksLikeTransfer({
      category: "TRANSFER_OUT",
      categoryDetailed: "TRANSFER_OUT_OTHER_TRANSFER_OUT",
      merchant: "DomainForge Registrar",
      description: "DOMAINFORGE REGISTRAR",
    }), false);
    assert.equal(looksLikeTransfer({
      category: "TRANSFER_OUT",
      categoryDetailed: "TRANSFER_OUT_INVESTMENT_AND_RETIREMENT_FUNDS",
      merchant: "Apex Brokerage",
      description: "APEX BROKERAGE",
    }), true);
    assert.equal(looksLikeTransferMerchantOrDesc("PeerPay Venmo", "VENMO"), true);
    assert.equal(looksLikeTransferMerchantOrDesc("Daily Dispatch News", "DAILY DISPATCH NEWS"), false);
  });

  test("does not classify mortgage or auto-loan autopays as credit card payment transfers", () => {
    assert.equal(looksLikeTransfer({ merchant: "AUTOPAY NORTHWEST MORTGAGE", description: "AUTOPAY NORTHWEST MORTGAGE" }), false);
    assert.equal(looksLikeTransfer({ merchant: "AUTOPAY CHASE MORTGAGE", description: "AUTOPAY CHASE MORTGAGE" }), false);
    assert.equal(looksLikeTransfer({ merchant: "AUTOPAY WELLS FARGO AUTO", description: "AUTOPAY WELLS FARGO AUTO" }), false);
    assert.equal(looksLikeTransfer({
      category: "LOAN_PAYMENTS",
      categoryDetailed: "LOAN_PAYMENTS_MORTGAGE_PAYMENT",
      merchant: "NORTHWEST MORTGAGE",
      description: "PAYMENT THANK YOU",
    }), false);
    assert.equal(looksLikeTransfer({ merchant: "AUTOPAY CHASE CARD", description: "AUTOPAY CHASE CARD" }), true);
    assert.equal(looksLikeTransfer({ merchant: "AUTOPAY WELLS FARGO CARD", description: "AUTOPAY WELLS FARGO CARD" }), true);
  });
});

describe("detectTransferPairIds", () => {
  const tx = (over: Partial<PairTx>): PairTx => ({
    id: "t",
    account_id: "a",
    account_type: "depository",
    currency: "USD",
    date: "2026-11-15",
    amount_cents: -10000,
    merchant: null,
    description: null,
    category_provider: null,
    category_detailed: null,
    payment_channel: "other",
    is_transfer: 0,
    is_transfer_rule: null,
    ...over,
  });

  test("Shape 1: opposite-sign card payment pair marks both legs", () => {
    const ids = detectTransferPairIds([
      tx({ id: "dep1", account_id: "chk", account_type: "depository", date: "2026-11-15", amount_cents: -50000, description: "CARD PAYMENT" }),
      tx({ id: "crd1", account_id: "cc", account_type: "credit", date: "2026-11-17", amount_cents: 50000, description: "PAYMENT RECEIVED" }),
    ]);
    assert.deepEqual([...ids].sort(), ["crd1", "dep1"]);
  });

  test("Shape 2: card-funded ACH pass-through marks only the depository leg", () => {
    const ids = detectTransferPairIds([
      tx({ id: "crd1", account_id: "cc", account_type: "credit", date: "2026-11-01", amount_cents: -250000, merchant: "Northside Housing Payment", description: "NORTHSIDE HOUSING PAYMENT", payment_channel: "online" }),
      tx({ id: "dep1", account_id: "chk", account_type: "depository", date: "2026-11-01", amount_cents: -250000, merchant: null, description: "NORTHSIDE HOUSING ~ Tran: ACHDW 88412", payment_channel: "other" }),
    ]);
    assert.deepEqual([...ids], ["dep1"]);
  });

  test("does not match different currencies or unrelated in-store purchases", () => {
    const ids = detectTransferPairIds([
      tx({ id: "crd1", account_id: "cc", account_type: "credit", date: "2026-11-01", amount_cents: -5000, merchant: "Corner Market", description: "CORNER MARKET", payment_channel: "in store", currency: "USD" }),
      tx({ id: "dep1", account_id: "chk", account_type: "depository", date: "2026-11-01", amount_cents: -5000, merchant: "Harbor Cafe", description: "HARBOR CAFE", payment_channel: "in store", currency: "USD" }),
      tx({ id: "dep2", account_id: "eur_chk", account_type: "depository", date: "2026-11-01", amount_cents: -5000, merchant: "Corner Market", description: "CORNER MARKET ACH", payment_channel: "other", currency: "EUR" }),
    ]);
    assert.equal(ids.size, 0);
  });

  test("respects explicit is_transfer_rule = 0", () => {
    const ids = detectTransferPairIds([
      tx({ id: "crd1", account_id: "cc", account_type: "credit", date: "2026-11-01", amount_cents: -250000, merchant: "Northside Housing Payment" }),
      tx({ id: "dep1", account_id: "chk", account_type: "depository", date: "2026-11-01", amount_cents: -250000, description: "NORTHSIDE HOUSING ~ Tran: ACHDW 88412", is_transfer_rule: 0 }),
    ]);
    assert.equal(ids.size, 0);
  });

  test("Shape 2 does not flag unrelated checking bills on same date/amount", () => {
    const ids = detectTransferPairIds([
      tx({ id: "crd1", account_id: "cc", account_type: "credit", date: "2026-11-10", amount_cents: -5000, merchant: "Corner Bistro", description: "CORNER BISTRO", payment_channel: "in store" }),
      tx({ id: "dep1", account_id: "chk", account_type: "depository", date: "2026-11-10", amount_cents: -5000, merchant: null, description: "CITY WATER PAYMENT", payment_channel: "other" }),
      tx({ id: "dep2", account_id: "chk", account_type: "depository", date: "2026-11-10", amount_cents: -5000, merchant: null, description: "MOBILE CARRIER AUTOPAY", payment_channel: "other" }),
    ]);
    assert.equal(ids.size, 0);
  });

  test("Shape 2 skips depository rows already marked as transfers so they cannot consume the credit leg", () => {
    const ids = detectTransferPairIds([
      tx({ id: "crd1", account_id: "cc", account_type: "credit", date: "2026-11-01", amount_cents: -250000, merchant: "Northside Housing Payment", description: "NORTHSIDE HOUSING PAYMENT", payment_channel: "online" }),
      tx({ id: "dep_sav", account_id: "chk", account_type: "depository", date: "2026-11-01", amount_cents: -250000, description: "NORTHSIDE HOUSING SAVINGS TRANSFER", category_detailed: "TRANSFER_OUT_SAVINGS", is_transfer: 1, payment_channel: "other" }),
      tx({ id: "dep_ach", account_id: "chk", account_type: "depository", date: "2026-11-02", amount_cents: -250000, description: "NORTHSIDE HOUSING ~ Tran: ACHDW 88412", is_transfer: 0, payment_channel: "other" }),
    ]);
    assert.deepEqual([...ids], ["dep_ach"]);
  });

  test("Shape 1 treats online retail refund as refund even when depository leg is online", () => {
    const ids = detectTransferPairIds([
      tx({ id: "crd_ref", account_id: "cc", account_type: "credit", date: "2026-11-12", amount_cents: 8500, merchant: "Northstar Retail", description: "NORTHSTAR RETAIL", category_provider: "GENERAL_MERCHANDISE", payment_channel: "online" }),
      tx({ id: "dep_buy", account_id: "chk", account_type: "depository", date: "2026-11-13", amount_cents: -8500, merchant: "Harbor Supply", description: "HARBOR SUPPLY", category_provider: "GENERAL_MERCHANDISE", payment_channel: "online" }),
    ]);
    assert.equal(ids.size, 0);
  });

  test("malformed dates never match pairs via NaN bypass and isValidIsoDate rejects non-calendar dates", () => {
    assert.equal(isValidIsoDate("2026-11-15"), true);
    assert.equal(isValidIsoDate("2024-02-29"), true);
    assert.equal(isValidIsoDate("2025-02-29"), false);
    assert.equal(isValidIsoDate("2026-13-01"), false);
    assert.equal(isValidIsoDate("2026-02-30"), false);
    assert.equal(isValidIsoDate("unknown"), false);
    assert.equal(isValidIsoDate(""), false);
    assert.equal(isValidIsoDate(null), false);

    const ids = detectTransferPairIds([
      tx({ id: "dep_bad", account_id: "chk", account_type: "depository", date: "2026-13-01", amount_cents: -50000, description: "CARD PAYMENT" }),
      tx({ id: "crd_ok", account_id: "cc", account_type: "credit", date: "2026-11-17", amount_cents: 50000, description: "PAYMENT RECEIVED" }),
      tx({ id: "crd_bad", account_id: "cc", account_type: "credit", date: "unknown", amount_cents: -250000, merchant: "Northside Housing Payment", payment_channel: "online" }),
      tx({ id: "dep_ok", account_id: "chk", account_type: "depository", date: "2026-11-01", amount_cents: -250000, description: "NORTHSIDE HOUSING ~ Tran: ACHDW 88412", payment_channel: "other" }),
    ]);
    assert.equal(ids.size, 0);
  });
});

describe("isStreamActive & processRecurringStreams", () => {
  const today = "2026-12-01";
  const baseStream = (over: Partial<RawRecurringStream>): RawRecurringStream => ({
    id: "s1",
    direction: "outflow",
    merchant: "CloudStream",
    description: "CLOUDSTREAM",
    category: "ENTERTAINMENT",
    frequency: "MONTHLY",
    average_amount: -19.99,
    last_amount: -19.99,
    first_date: "2026-01-01",
    last_date: "2026-11-01",
    predicted_next_date: "2026-12-05",
    is_active: 1,
    status: "MATURE",
    account_id: "cc1",
    account: "New Card",
    account_type: "credit",
    ...over,
  });

  test("Finding 3: staleness rules by frequency grace period", () => {
    // Monthly missed by 35d -> inactive (grace 31d)
    assert.equal(isStreamActive(baseStream({ frequency: "MONTHLY", predicted_next_date: "2026-10-27", last_date: "2026-09-27" }), today), false);
    // Annual missed by 40d -> still active (grace 366d)
    assert.equal(isStreamActive(baseStream({ frequency: "ANNUALLY", predicted_next_date: "2026-10-22", last_date: "2025-10-22" }), today), true);
    // Annual missed by 400d -> inactive
    assert.equal(isStreamActive(baseStream({ frequency: "ANNUALLY", predicted_next_date: "2025-10-27", last_date: "2024-10-27" }), today), false);
    // Weekly missed by 20d -> still active (grace max(7, 30) = 30d)
    assert.equal(isStreamActive(baseStream({ frequency: "WEEKLY", predicted_next_date: "2026-11-11", last_date: "2026-11-04" }), today), true);
    // Weekly missed by 35d -> inactive
    assert.equal(isStreamActive(baseStream({ frequency: "WEEKLY", predicted_next_date: "2026-10-27", last_date: "2026-10-20" }), today), false);
  });

  test("active_only=false returns inactive streams without inflating monthly_outflow", () => {
    const streams = [
      baseStream({ id: "active", merchant: "Orbit Cloud Backup", average_amount: -10, last_date: "2026-11-15", predicted_next_date: "2026-12-15" }),
      baseStream({ id: "stale", merchant: "Metro Gym", average_amount: -50, last_date: "2026-09-15", predicted_next_date: "2026-10-15" }),
    ];
    const def = processRecurringStreams(streams, { today });
    assert.equal(def.streams.length, 1);
    assert.equal(def.monthly_outflow, -10);

    const all = processRecurringStreams(streams, { today, activeOnly: false });
    assert.equal(all.streams.length, 2);
    assert.equal(all.streams.find((s) => s.id === "stale")!.is_active, false);
    assert.equal(all.monthly_outflow, -10);
  });

  test("Finding 4: merges same subscription split across accounts, preserves earliest first_date, and prefers active winner", () => {
    const streams = [
      baseStream({ id: "old", account_id: "cc_old", account: "Old Card", merchant: "CloudStream *4821", first_date: "2024-03-01", last_date: "2026-10-01", predicted_next_date: "2026-11-01", average_amount: -19.99 }),
      baseStream({ id: "new", account_id: "cc_new", account: "New Card", merchant: "CloudStream Inc", first_date: "2026-09-01", last_date: "2026-11-26", predicted_next_date: "2026-12-26", average_amount: -19.99 }),
      baseStream({ id: "gym", account_id: "cc_other", account: "Other Card", merchant: "Metro Gym", first_date: "2025-05-01", last_date: "2026-11-20", predicted_next_date: "2026-12-20", average_amount: -19.99 }),
    ];
    const res = processRecurringStreams(streams, { today });
    assert.equal(res.streams.length, 2);
    const cs = res.streams.find((s) => s.account === "New Card")!;
    assert.equal(cs.id, "new");
    assert.equal(cs.merchant, "CloudStream Inc");
    assert.equal(cs.first_date, "2024-03-01");
    assert.equal(res.monthly_outflow, -39.98);

    // An inactive newer stream must not hide an active older stream.
    const activeOlder = processRecurringStreams([
      baseStream({ id: "act_old", account_id: "cc1", account: "Card A", merchant: "Orbit Cloud Backup", first_date: "2025-01-01", last_date: "2026-11-20", predicted_next_date: "2026-12-20", is_active: 1 }),
      baseStream({ id: "inact_new", account_id: "cc2", account: "Card B", merchant: "Orbit Cloud Backup", first_date: "2026-06-01", last_date: "2026-11-28", predicted_next_date: "2026-12-28", is_active: 0 }),
    ], { today });
    assert.equal(activeOlder.streams.length, 1);
    assert.equal(activeOlder.streams[0].id, "act_old");
    assert.equal(activeOlder.streams[0].first_date, "2025-01-01");
    assert.equal(activeOlder.streams[0].is_active, true);
  });

  test("Nits: ignores date-only unrelated transfers, keeps ACH utility bills, and honors is_transfer_rule=0", () => {
    const streams = [
      baseStream({ id: "cloud", account_id: "cc1", account: "Rewards Card", account_type: "credit", merchant: "CloudStream", average_amount: -50, last_amount: -50, last_date: "2026-11-15", predicted_next_date: "2026-12-15" }),
      baseStream({ id: "water", account_id: "chk1", account: "Main Checking", account_type: "depository", merchant: "", description: "CITY WATER ~ Tran: ACHDW 99120", average_amount: -50, last_amount: -50, last_date: "2026-11-15", predicted_next_date: "2026-12-15" }),
      baseStream({ id: "sub_rule", account_id: "chk1", account: "Main Checking", account_type: "depository", merchant: "Apex Wealth", description: "APEX WEALTH RECURRING", average_amount: -30, last_amount: -30, last_date: "2026-11-18", predicted_next_date: "2026-12-18" }),
    ];
    const res = processRecurringStreams(streams, {
      today,
      investmentInstitutions: ["Apex Wealth"],
      recentTransactions: [
        // Unrelated same-amount transfer within ±3 days on chk1 must not drop CITY WATER.
        { account_id: "chk1", date: "2026-11-16", amount: -50, merchant: "Vault Savings", description: "VAULT SAVINGS XFER", is_transfer: 1 },
        // Explicit owner rule is_transfer_rule = 0 restores Apex Wealth.
        { account_id: "chk1", date: "2026-11-18", amount: -30, merchant: "Apex Wealth", description: "APEX WEALTH RECURRING", is_transfer: 0, is_transfer_rule: 0 },
      ],
    });
    assert.deepEqual(res.streams.map((s) => s.merchant).sort(), ["Apex Wealth", "CITY WATER", "CloudStream"]);

    // Inactive credit stream must not drop active depository stream even with matching tokens.
    const inactiveCrd = processRecurringStreams([
      baseStream({ id: "crd_old", account_id: "cc1", account: "Card", account_type: "credit", merchant: "Northside Housing Payment", average_amount: -2000, last_date: "2026-09-01", predicted_next_date: "2026-10-01", is_active: 0 }),
      baseStream({ id: "dep_act", account_id: "chk1", account: "Checking", account_type: "depository", merchant: "Northside Housing Pass-Through", description: "NORTHSIDE HOUSING PASS-THROUGH", average_amount: -2000, last_date: "2026-11-01", predicted_next_date: "2026-12-01", is_active: 1 }),
    ], { today });
    assert.deepEqual(inactiveCrd.streams.map((s) => s.id), ["dep_act"]);
  });

  test("Finding 1 & 2 & 6a & 7: dedupes rent-by-card, excludes transfers, keeps real TRANSFER_OUT, cleans ACH", () => {
    const streams = [
      baseStream({ id: "rent_cc", account_id: "cc1", account: "Rewards Card", account_type: "credit", merchant: "Northside Housing Payment", average_amount: -2500, last_date: "2026-11-01", predicted_next_date: "2026-12-01", category: "RENT_AND_UTILITIES" }),
      baseStream({ id: "rent_chk", account_id: "chk1", account: "Main Checking", account_type: "depository", merchant: "", description: "NORTHSIDE HOUSING ~ Tran: ACHDW 88412", average_amount: -2500, last_date: "2026-11-01", predicted_next_date: "2026-12-01", category: "RENT_AND_UTILITIES" }),
      baseStream({ id: "brk", account_id: "chk1", account: "Main Checking", account_type: "depository", merchant: "Apex Brokerage Auto Invest", frequency: "BIWEEKLY", average_amount: -500, category: "GENERAL_SERVICES" }),
      baseStream({ id: "card_pay", account_id: "chk1", account: "Main Checking", account_type: "depository", merchant: "Summit Card Autopay", average_amount: -1200, category: "LOAN_PAYMENTS" }),
      baseStream({ id: "backup", account_id: "cc1", account: "Rewards Card", account_type: "credit", merchant: "Orbit Cloud Backup", average_amount: -12, category: "TRANSFER_OUT" }),
      baseStream({ id: "fee", account_id: "chk1", account: "Main Checking", account_type: "depository", merchant: "  ", description: "ANNUAL MEMBERSHIP FEE #99281", average_amount: -95, category: "GENERAL_SERVICES" }),
    ];
    const res = processRecurringStreams(streams, { today });
    assert.deepEqual(
      res.streams.map((s) => s.merchant).sort(),
      ["ANNUAL MEMBERSHIP FEE", "Northside Housing Payment", "Orbit Cloud Backup"],
    );
    assert.equal(res.monthly_outflow, -2607);
    assert.ok(res.streams.every((s) => s.kind === "fixed" && s.charge_count === null));
  });

  test("Finding 5: mis-categorised AI vendor with fixed + usage avoids double-counting and emits both streams", () => {
    const streams = [
      baseStream({
        id: "vec-fixed",
        merchant: "Vector AI",
        description: "VECTOR AI",
        category: "FOOD_AND_DRINK",
        frequency: "MONTHLY",
        average_amount: -22,
        last_amount: -22,
        last_date: "2026-11-05",
        predicted_next_date: "2026-12-05",
      }),
    ];
    const res = processRecurringStreams(streams, {
      today,
      recentTransactions: [
        { account_id: "cc1", account: "New Card", date: "2026-11-05", amount: -22, merchant: "Vector AI", description: "VECTOR AI", category_provider: "FOOD_AND_DRINK", payment_channel: "online", is_transfer: 0 },
        { account_id: "cc1", account: "New Card", date: "2026-11-08", amount: -200, merchant: "Vector AI", description: "VECTOR AI", category_provider: "FOOD_AND_DRINK", payment_channel: "online", is_transfer: 0 },
        { account_id: "cc1", account: "New Card", date: "2026-11-12", amount: -20, merchant: "Vector AI", description: "VECTOR AI", category_provider: "FOOD_AND_DRINK", payment_channel: "online", is_transfer: 0 },
        { account_id: "cc1", account: "New Card", date: "2026-11-18", amount: -20, merchant: "Vector AI", description: "VECTOR AI", category_provider: "FOOD_AND_DRINK", payment_channel: "online", is_transfer: 0 },
        { account_id: "cc1", account: "New Card", date: "2026-11-25", amount: -18, merchant: "Vector AI", description: "VECTOR AI", category_provider: "FOOD_AND_DRINK", payment_channel: "online", is_transfer: 0 },
      ],
    });
    assert.equal(res.streams.length, 2);
    const fixed = res.streams.find((s) => s.kind === "fixed")!;
    const usage = res.streams.find((s) => s.kind === "usage")!;
    assert.equal(fixed.merchant, "Vector AI");
    assert.equal(fixed.average_amount, -22);
    assert.equal(fixed.charge_count, null);
    assert.equal(usage.id, "usage:vector ai");
    assert.equal(usage.merchant, "Vector AI");
    assert.equal(usage.category, "FOOD_AND_DRINK");
    assert.equal(usage.frequency, "USAGE_BASED");
    assert.equal(usage.average_amount, -258);
    assert.equal(usage.monthly_equivalent, -258);
    assert.equal(usage.last_amount, -18);
    assert.equal(usage.charge_count, 4);
    assert.equal(usage.predicted_next_date, null);
    assert.equal(usage.status, "USAGE");
    assert.equal(res.monthly_outflow, -280);

    // direction="inflow" never emits outflow usage streams.
    const inflowOnly = processRecurringStreams(streams, {
      today,
      direction: "inflow",
      recentTransactions: [
        { account_id: "cc1", date: "2026-11-05", amount: -22, merchant: "Vector AI", description: "VECTOR AI", is_transfer: 0 },
        { account_id: "cc1", date: "2026-11-08", amount: -200, merchant: "Vector AI", description: "VECTOR AI", is_transfer: 0 },
        { account_id: "cc1", date: "2026-11-12", amount: -20, merchant: "Vector AI", description: "VECTOR AI", is_transfer: 0 },
      ],
    });
    assert.equal(inflowOnly.streams.length, 0);
  });

  test("Finding 5: usage-based vendor without fixed stream surfaces while frequent retail does not", () => {
    const res = processRecurringStreams([], {
      today,
      recentTransactions: [
        // CloudCompute API: 2 charges in month 1, 1 in month 2, variable amounts, even if tagged FOOD_AND_DRINK
        { account_id: "cc1", account: "New Card", date: "2026-10-15", amount: -45, merchant: "CloudCompute API", description: "CLOUDCOMPUTE API", category_provider: "FOOD_AND_DRINK", payment_channel: "online", is_transfer: 0 },
        { account_id: "cc1", account: "New Card", date: "2026-10-25", amount: -120, merchant: "CloudCompute API", description: "CLOUDCOMPUTE API", category_provider: "FOOD_AND_DRINK", payment_channel: "online", is_transfer: 0 },
        { account_id: "cc1", account: "New Card", date: "2026-11-15", amount: -85, merchant: "CloudCompute API", description: "CLOUDCOMPUTE API", category_provider: "FOOD_AND_DRINK", payment_channel: "online", is_transfer: 0 },
        // Corner Espresso: 8 charges in a month -> daily/weekly retail, excluded
        ...Array.from({ length: 8 }, (_, i) => ({
          account_id: "cc1",
          account: "New Card",
          date: `2026-11-${String(2 + i * 3).padStart(2, "0")}`,
          amount: -(5 + (i % 7)),
          merchant: "Corner Espresso",
          description: "CORNER ESPRESSO",
          category_provider: "FOOD_AND_DRINK",
          is_transfer: 0,
        })),
        ...Array.from({ length: 8 }, (_, i) => ({
          account_id: "cc1",
          account: "New Card",
          date: `2026-10-${String(2 + i * 3).padStart(2, "0")}`,
          amount: -(5 + (i % 6)),
          merchant: "Corner Espresso",
          description: "CORNER ESPRESSO",
          category_provider: "FOOD_AND_DRINK",
          is_transfer: 0,
        })),
      ],
    });
    assert.equal(res.streams.length, 1);
    const api = res.streams[0];
    assert.equal(api.id, "usage:cloudcompute api");
    assert.equal(api.kind, "usage");
    assert.equal(api.merchant, "CloudCompute API");
    assert.equal(api.category, "FOOD_AND_DRINK");
    assert.equal(api.monthly_equivalent, -125);
    assert.equal(api.charge_count, 1);
    assert.equal(api.last_amount, -85);
    assert.equal(res.monthly_outflow, -125);
  });

  test("Finding 6b: processRecurringStreams reflects exact-merchant rule and category_user overrides", () => {
    const streams = [
      baseStream({
        id: "orbit",
        merchant: "Orbit Cloud Backup",
        description: "ORBIT CLOUD BACKUP",
        category: "TRANSFER_OUT",
        average_amount: -15,
        last_amount: -15,
      }),
    ];
    const res = processRecurringStreams(streams, {
      today,
      rules: [
        { match: { merchant_exact: "Orbit Cloud Backup" }, action: { category: "GENERAL_SERVICES", is_transfer: false } },
      ],
    });
    assert.equal(res.streams.length, 1);
    assert.equal(res.streams[0].category, "GENERAL_SERVICES");
  });

  test("Finding 5 / review: usage stream excludes vendors overridden to TRANSFER_OUT via rule or category_user", () => {
    const res = processRecurringStreams([], {
      today,
      rules: [
        { match: { merchant_exact: "CloudCompute API" }, action: { category: "TRANSFER_OUT" } },
      ],
      recentTransactions: [
        // Overridden via rule to TRANSFER_OUT
        { account_id: "cc1", date: "2026-10-15", amount: -45, merchant: "CloudCompute API", description: "CLOUDCOMPUTE API", category_provider: "FOOD_AND_DRINK", is_transfer: 0 },
        { account_id: "cc1", date: "2026-10-25", amount: -120, merchant: "CloudCompute API", description: "CLOUDCOMPUTE API", category_provider: "FOOD_AND_DRINK", is_transfer: 0 },
        { account_id: "cc1", date: "2026-11-15", amount: -85, merchant: "CloudCompute API", description: "CLOUDCOMPUTE API", category_provider: "FOOD_AND_DRINK", is_transfer: 0 },
        // Overridden via category_user to TRANSFER_OUT
        { account_id: "cc1", date: "2026-10-12", amount: -30, merchant: "DataPipe Studio", description: "DATAPIPE STUDIO", category_user: "TRANSFER_OUT", category_provider: "GENERAL_SERVICES", is_transfer: 0 },
        { account_id: "cc1", date: "2026-10-22", amount: -95, merchant: "DataPipe Studio", description: "DATAPIPE STUDIO", category_user: "TRANSFER_OUT", category_provider: "GENERAL_SERVICES", is_transfer: 0 },
        { account_id: "cc1", date: "2026-11-12", amount: -60, merchant: "DataPipe Studio", description: "DATAPIPE STUDIO", category_user: "TRANSFER_OUT", category_provider: "GENERAL_SERVICES", is_transfer: 0 },
      ],
    });
    assert.equal(res.streams.length, 0);
  });

  test("Finding 5 / review: 4 seasonal monthly utility bills in 90-day window emit only the fixed stream", () => {
    const streams = [
      baseStream({
        id: "util-monthly",
        merchant: "Valley Electric",
        description: "VALLEY ELECTRIC",
        category: "RENT_AND_UTILITIES",
        frequency: "MONTHLY",
        average_amount: -110,
        last_amount: -180,
        last_date: "2026-12-01",
        predicted_next_date: "2027-01-01",
      }),
    ];
    // 4 distinct calendar months (Sep, Oct, Nov, Dec) within 0..89 days of today="2026-12-01", varying > 15%
    const res = processRecurringStreams(streams, {
      today: "2026-12-01",
      recentTransactions: [
        { account_id: "chk1", date: "2026-09-03", amount: -80, merchant: "Valley Electric", description: "VALLEY ELECTRIC", category_provider: "RENT_AND_UTILITIES", is_transfer: 0 },
        { account_id: "chk1", date: "2026-10-03", amount: -145, merchant: "Valley Electric", description: "VALLEY ELECTRIC", category_provider: "RENT_AND_UTILITIES", is_transfer: 0 },
        { account_id: "chk1", date: "2026-11-03", amount: -95, merchant: "Valley Electric", description: "VALLEY ELECTRIC", category_provider: "RENT_AND_UTILITIES", is_transfer: 0 },
        { account_id: "chk1", date: "2026-12-01", amount: -180, merchant: "Valley Electric", description: "VALLEY ELECTRIC", category_provider: "RENT_AND_UTILITIES", is_transfer: 0 },
      ],
    });
    assert.equal(res.streams.length, 1);
    assert.equal(res.streams[0].kind, "fixed");
    assert.equal(res.streams[0].merchant, "Valley Electric");

    // Day 90 (2026-09-02 vs 2026-12-01) is outside rollingBucket30 (< 90)
    const day90 = processRecurringStreams([], {
      today: "2026-12-01",
      recentTransactions: [
        { account_id: "cc1", date: "2026-09-02", amount: -50, merchant: "CloudCompute API", description: "CLOUDCOMPUTE API", is_transfer: 0 },
        { account_id: "cc1", date: "2026-11-15", amount: -120, merchant: "CloudCompute API", description: "CLOUDCOMPUTE API", is_transfer: 0 },
      ],
    });
    assert.equal(day90.streams.length, 0);
  });
});
