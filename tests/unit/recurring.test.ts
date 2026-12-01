import { test, describe } from "node:test";
import assert from "node:assert/strict";
import {
  cleanMerchantName,
  isStreamActive,
  normalizeMerchantKey,
  processRecurringStreams,
  type RawRecurringStream,
} from "../../lib/recurring";
import { detectTransferPairIds, looksLikeTransfer, looksLikeTransferMerchantOrDesc, type PairTx } from "../../lib/transfers";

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

  test("Finding 4: merges same subscription split across accounts and keeps distinct merchants separate", () => {
    const streams = [
      baseStream({ id: "old", account_id: "cc_old", account: "Old Card", merchant: "CloudStream *4821", last_date: "2026-10-01", predicted_next_date: "2026-11-01", average_amount: -19.99 }),
      baseStream({ id: "new", account_id: "cc_new", account: "New Card", merchant: "CloudStream Inc", last_date: "2026-11-26", predicted_next_date: "2026-12-26", average_amount: -19.99 }),
      baseStream({ id: "gym", account_id: "cc_other", account: "Other Card", merchant: "Metro Gym", last_date: "2026-11-20", predicted_next_date: "2026-12-20", average_amount: -19.99 }),
    ];
    const res = processRecurringStreams(streams, { today });
    assert.equal(res.streams.length, 2);
    const cs = res.streams.find((s) => s.account === "New Card")!;
    assert.equal(cs.id, "new");
    assert.equal(cs.merchant, "CloudStream Inc");
    assert.equal(res.monthly_outflow, -39.98);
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
  });
});
