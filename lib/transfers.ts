// Pure transfer classification and cross-account pair detection (runtime-neutral).

export type TransferCheckInput = {
  category?: string | null;
  categoryDetailed?: string | null;
  merchant?: string | null;
  description?: string | null;
  accountType?: string | null;
  investmentInstitutions?: readonly string[];
};

export type PairTx = {
  id: string;
  account_id: string;
  account_type: string | null;
  currency: string | null;
  date: string;
  amount_cents: number;
  merchant: string | null;
  description: string | null;
  category_provider: string | null;
  category_detailed: string | null;
  payment_channel: string | null;
  is_transfer: number | boolean;
  is_transfer_rule: number | boolean | null;
};

const KNOWN_TRANSFER_DETAILED = new Set([
  "TRANSFER_OUT_ACCOUNT_TRANSFER",
  "TRANSFER_OUT_INVESTMENT_AND_RETIREMENT_FUNDS",
  "TRANSFER_OUT_SAVINGS",
  "TRANSFER_OUT_INTERNAL_ACCOUNT_TRANSFER",
  "TRANSFER_OUT_WITHDRAWAL",
  "LOAN_PAYMENTS_CREDIT_CARD_PAYMENT",
]);

const NON_CARD_LOAN_DETAILED = new Set([
  "LOAN_PAYMENTS_MORTGAGE_PAYMENT",
  "LOAN_PAYMENTS_CAR_PAYMENT",
  "LOAN_PAYMENTS_STUDENT_LOAN_PAYMENT",
]);

const NON_CARD_LOAN_RE = /\b(mortgage|auto\s*loan|student\s*loan|home\s*equity|personal\s*loan)\b/i;

const P2P_MERCHANT_RE = /\b(venmo|zelle|cash\s*app|square\s*cash|paypal|apple\s*cash|google\s*pay|wise|remitly|western\s*union|moneygram)\b/i;
const P2P_DESC_RE = /\b(venmo|zelle|cash\s*app|square\s*cash|apple\s*cash)\b|\bpaypal\s*(transfer|inst\s*xfer|withdrawal|deposit|p2p)\b/i;

const GENERIC_TRANSFER_RE = new RegExp(
  [
    /\b(transfer|xfer|wire\s*transfer|bank\s*transfer|internal\s*transfer|account\s*transfer|online\s*transfer|ach\s*transfer|funds\s*transfer|balance\s*transfer|p2p|sweep)\b/.source,
    /\btransfer\s+(to|from)\b/.source,
    /\b(savings|checking|money\s*market)\b.*\b(transfer|xfer|deposit|withdrawal|contrib)\b/.source,
    /\b(atm|cash)\s*withdrawal\b/.source,
  ].join("|"),
  "i",
);

const CARD_PAYMENT_RE = new RegExp(
  [
    /\bcredit\s*card\b.*\b(pay|pmt|autopay|payment)\b/.source,
    /\bcard\s*(auto\s*)?pay(ment)?\b/.source,
    /\bautopay\b.*\b(card|visa|mastercard|amex|american\s*express|chase\s*card|citi\s*card|capital\s*one|discover|bilt|barclays|wells\s*fargo\s*card|bank\s*of\s*america\s*card|us\s*bank\s*card)\b/.source,
    /\b(visa|mastercard|amex|american\s*express|discover|chase\s*card|citi\s*card|capital\s*one|bilt)\b.*\b(pay|pmt|payment|autopay|e-?pay)\b/.source,
    /\bcrcardpmt\b/.source,
    /\bpayment\s+thank\s+you\b/.source,
    /\be-?payment\b.*\bcard\b/.source,
    /\bcard\s+services\b.*\b(pay|pmt|autopay)\b/.source,
  ].join("|"),
  "i",
);

const BROKERAGE_WORDS = String.raw`(?:brokerage|investment|invest|ira|roth|401\(?k\)?|529|hsa|vanguard|fidelity|schwab|charles\s*schwab|etrade|e\*trade|td\s*ameritrade|robinhood|wealthfront|betterment|merrill|morgan\s*stanley|ibkr|interactive\s+brokers|sofi\s+invest|acorns|stash|m1\s+finance)`;
const BROKERAGE_ACTION_WORDS = String.raw`(?:transfer|xfer|ach|contrib|contribution|deposit|sweep|auto\s*-?\s*invest|autoinvest|recurring|funding|buy)`;

const BROKERAGE_TRANSFER_RE = new RegExp(
  [
    String.raw`\b${BROKERAGE_WORDS}\b.*\b${BROKERAGE_ACTION_WORDS}\b`,
    String.raw`\b${BROKERAGE_ACTION_WORDS}\b.*\b${BROKERAGE_WORDS}\b`,
    String.raw`\b(?:brokerage|ira|roth|401\(?k\)?)\s+(?:autopay|auto\s*-?\s*invest|autoinvest)\b`,
  ].join("|"),
  "i",
);

const ACH_FUNDING_RE = /\b(ach|achdw|tran:|des:|indn:|web\s*id|ppd|ccd|autopay|payment|pmt|funding|pass-?through|bilt|housing|rent|mortgage)\b/i;
export const EXPLICIT_PASSTHROUGH_RE = /\b(pass-?through|card\s*fund(ing|ed)?)\b/i;

const TOKEN_STOPWORDS = new Set([
  "payment", "payments", "autopay", "debit", "credit", "online", "bank", "card", "tran", "achdw",
  "achcr", "achdr", "transfer", "purchase", "checking", "savings", "account", "funds", "corp", "inc", "llc",
]);

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function matchesInvestmentInstitution(text: string, investmentInstitutions?: readonly string[]): boolean {
  if (!investmentInstitutions?.length || !text.trim()) return false;
  for (const inst of investmentInstitutions) {
    const trimmed = inst.trim();
    if (trimmed.length < 4) continue;
    if (/^(bank|checking|savings|investment|brokerage|cash|other)$/i.test(trimmed)) continue;
    const re = new RegExp(`\\b${escapeRegex(trimmed)}\\b`, "i");
    if (re.test(text)) return true;
  }
  return false;
}

/** True if the merchant or description looks like a credit card payment or autopay. */
export function isCreditCardPaymentText(merchant?: string | null, description?: string | null): boolean {
  const m = (merchant ?? "").trim();
  const d = (description ?? "").trim();
  const combined = `${m} ${d}`.trim();
  if (!combined || NON_CARD_LOAN_RE.test(combined)) return false;
  return (m !== "" && CARD_PAYMENT_RE.test(m)) || (d !== "" && CARD_PAYMENT_RE.test(d));
}

/** True if the merchant or description looks like an investment/brokerage transfer or matches a connected investment institution. */
export function isBrokerageTransferText(
  merchant?: string | null,
  description?: string | null,
  investmentInstitutions?: readonly string[],
): boolean {
  const m = (merchant ?? "").trim();
  const d = (description ?? "").trim();
  if ((m !== "" && BROKERAGE_TRANSFER_RE.test(m)) || (d !== "" && BROKERAGE_TRANSFER_RE.test(d))) return true;
  const combined = `${m} ${d}`.trim();
  return matchesInvestmentInstitution(combined, investmentInstitutions);
}

/**
 * True when merchant/description looks like a bank, brokerage, card-payment, P2P, or internal transfer
 * rather than a regular merchant (used for Plaid TRANSFER_OUT_OTHER_TRANSFER_OUT disambiguation).
 */
export function looksLikeTransferMerchantOrDesc(
  merchant?: string | null,
  description?: string | null,
  investmentInstitutions?: readonly string[],
): boolean {
  const m = (merchant ?? "").trim();
  const d = (description ?? "").trim();
  if (m && P2P_MERCHANT_RE.test(m)) return true;
  if (d && P2P_DESC_RE.test(d)) return true;
  if ((m && GENERIC_TRANSFER_RE.test(m)) || (d && GENERIC_TRANSFER_RE.test(d))) return true;
  if (isCreditCardPaymentText(m, d)) return true;
  if (isBrokerageTransferText(m, d, investmentInstitutions)) return true;
  return false;
}

/**
 * Classify whether a transaction or recurring stream is a transfer (internal move, card autopay, or brokerage funding).
 * Respects Finding 6a: TRANSFER_OUT with TRANSFER_OUT_OTHER_TRANSFER_OUT (or no detailed category) on a real
 * non-financial merchant is NOT treated as a transfer.
 */
export function looksLikeTransfer(input: TransferCheckInput): boolean {
  const cat = input.category ?? null;
  const det = input.categoryDetailed ?? null;
  const merchant = (input.merchant ?? "").trim();
  const description = (input.description ?? "").trim();

  if (det && KNOWN_TRANSFER_DETAILED.has(det)) return true;
  if (det && NON_CARD_LOAN_DETAILED.has(det)) return false;
  if (cat === "TRANSFER_IN" || det?.startsWith("TRANSFER_IN_")) return true;

  if (cat === "TRANSFER_OUT") {
    if (det && det !== "TRANSFER_OUT_OTHER_TRANSFER_OUT") return true;
    // TRANSFER_OUT_OTHER_TRANSFER_OUT or absent detailed category: real non-transfer merchants stay spending.
    if (merchant !== "" && merchant.toLowerCase() !== "unknown" && !looksLikeTransferMerchantOrDesc(merchant, description, input.investmentInstitutions)) {
      return false;
    }
    return true;
  }

  if (isCreditCardPaymentText(merchant, description)) return true;

  // Brokerage transfers come from depository (or unspecified) accounts, never credit cards.
  if (input.accountType !== "credit" && isBrokerageTransferText(merchant, description, input.investmentInstitutions)) {
    return true;
  }

  return false;
}

/** True if `d` is a valid calendar YYYY-MM-DD date string. */
export function isValidIsoDate(d: unknown): d is string {
  if (typeof d !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
  const ms = Date.parse(d + "T00:00:00Z");
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === d;
}

/** Calendar day difference (b - a) in days for YYYY-MM-DD strings. */
export function daysBetweenIso(a: string, b: string): number {
  const ta = Date.parse(a + "T00:00:00Z");
  const tb = Date.parse(b + "T00:00:00Z");
  return Math.round((tb - ta) / 86400_000);
}

/** Shift a YYYY-MM-DD date string by `days` calendar days in UTC. */
export function shiftIsoDate(d: string, days: number): string {
  return new Date(Date.parse(d + "T00:00:00Z") + days * 86400_000).toISOString().slice(0, 10);
}

export type AccountInstitutionInput = {
  connection_id: string;
  name: string | null;
  type: string | null;
  institution_name: string | null;
  status: string;
};

/** Collect active investment account names and investment-only institution names for brokerage transfer matching. */
export function collectInvestmentInstitutions(accounts: readonly AccountInstitutionInput[]): string[] {
  const connHasNonInv = new Set<string>();
  for (const a of accounts) {
    if (a.type !== "investment") connHasNonInv.add(a.connection_id);
  }
  return [
    ...new Set(
      accounts
        .filter((a) => a.type === "investment" && a.status !== "disconnected")
        .flatMap((a) => [a.name, connHasNonInv.has(a.connection_id) ? null : a.institution_name])
        .filter((s): s is string => !!s?.trim()),
    ),
  ];
}

/** Extract meaningful lowercase alphanumeric tokens (length >= 4, excluding generic financial stopwords). */
export function meaningfulTokens(text: string): Set<string> {
  const out = new Set<string>();
  for (const tok of text.toLowerCase().split(/[^a-z0-9]+/)) {
    if (tok.length >= 4 && !TOKEN_STOPWORDS.has(tok) && !/^\d+$/.test(tok)) out.add(tok);
  }
  return out;
}

export function hasOverlappingToken(a: string, b: string): boolean {
  const ta = meaningfulTokens(a);
  if (!ta.size) return false;
  for (const tok of meaningfulTokens(b)) {
    if (ta.has(tok)) return true;
  }
  return false;
}

const bool = (v: unknown) => v === 1 || v === true || v === "1";

function effectiveTransfer(t: PairTx): boolean {
  return t.is_transfer_rule != null ? bool(t.is_transfer_rule) : bool(t.is_transfer);
}

function currencyOf(t: PairTx): string {
  return (t.currency ?? "USD").toUpperCase();
}

function isRetailRefund(crd: PairTx, dep: PairTx): boolean {
  const crdCat = crd.category_provider ?? "";
  const isTransferCat = !crdCat || crdCat === "LOAN_PAYMENTS" || crdCat === "TRANSFER_IN" || crdCat === "TRANSFER_OUT";
  if (isTransferCat) return false;
  if (looksLikeTransferMerchantOrDesc(crd.merchant, crd.description) || looksLikeTransferMerchantOrDesc(dep.merchant, dep.description)) {
    return false;
  }
  return true;
}

function looksLikeAchFundingLeg(dep: PairTx, crd: PairTx): boolean {
  const ch = (dep.payment_channel ?? "").toLowerCase();
  const depText = `${dep.merchant ?? ""} ${dep.description ?? ""}`;
  const crdText = `${crd.merchant ?? ""} ${crd.description ?? ""}`;
  const channelOrAch = ch === "" || ch === "other" || ACH_FUNDING_RE.test(depText);
  if (!channelOrAch) return false;
  return EXPLICIT_PASSTHROUGH_RE.test(depText) || hasOverlappingToken(depText, crdText);
}

/**
 * Detect cross-account transfer pairs and card-funded ACH pass-through legs across accounts of the same currency.
 * Returns transaction IDs that should be marked is_transfer = 1 (callers must only update rows where is_transfer_rule is null).
 *
 * Shape 1 (card payment pair, opposite signs): depository outflow + credit inflow, exact cents, |date_diff| <= 3d -> mark both.
 * Shape 2 (card-funded ACH pass-through, same sign): credit outflow + depository outflow, exact cents, |date_diff| <= 2d -> mark depository leg only.
 */
export function detectTransferPairIds(txs: readonly PairTx[]): Set<string> {
  const mark = new Set<string>();
  const usedShape1 = new Set<string>();
  const usedShape2 = new Set<string>();

  const depositoriesOut = txs.filter((t) => t.account_type === "depository" && t.amount_cents < 0);
  const creditsIn = txs.filter((t) => t.account_type === "credit" && t.amount_cents > 0);
  const creditsOut = txs.filter((t) => t.account_type === "credit" && t.amount_cents < 0);

  // Shape 1: card payment pair (opposite signs, exact magnitude, <= 3 days).
  const shape1Candidates: { dep: PairTx; crd: PairTx; diff: number }[] = [];
  for (const dep of depositoriesOut) {
    if (dep.is_transfer_rule === 0 || dep.is_transfer_rule === false) continue;
    for (const crd of creditsIn) {
      if (crd.is_transfer_rule === 0 || crd.is_transfer_rule === false) continue;
      if (dep.account_id === crd.account_id) continue;
      if (currencyOf(dep) !== currencyOf(crd)) continue;
      if (Math.abs(dep.amount_cents) !== Math.abs(crd.amount_cents)) continue;
      const diff = Math.abs(daysBetweenIso(dep.date, crd.date));
      if (!Number.isFinite(diff) || diff > 3) continue;
      if (isRetailRefund(crd, dep)) continue;
      shape1Candidates.push({ dep, crd, diff });
    }
  }
  shape1Candidates.sort((a, b) => a.diff - b.diff);
  for (const { dep, crd } of shape1Candidates) {
    if (usedShape1.has(dep.id) || usedShape1.has(crd.id)) continue;
    usedShape1.add(dep.id);
    usedShape1.add(crd.id);
    if (dep.is_transfer_rule == null && !bool(dep.is_transfer)) mark.add(dep.id);
    if (crd.is_transfer_rule == null && !bool(crd.is_transfer)) mark.add(crd.id);
  }

  // Shape 2: card-funded ACH pass-through (both outflows, exact amount, <= 2 days -> mark depository leg only).
  const shape2Candidates: { dep: PairTx; crd: PairTx; diff: number }[] = [];
  for (const crd of creditsOut) {
    if (effectiveTransfer(crd)) continue;
    for (const dep of depositoriesOut) {
      if (effectiveTransfer(dep) || dep.is_transfer_rule === 0 || dep.is_transfer_rule === false || mark.has(dep.id)) continue;
      if (dep.account_id === crd.account_id) continue;
      if (currencyOf(dep) !== currencyOf(crd)) continue;
      if (dep.amount_cents !== crd.amount_cents) continue;
      const diff = Math.abs(daysBetweenIso(dep.date, crd.date));
      if (!Number.isFinite(diff) || diff > 2) continue;
      if (!looksLikeAchFundingLeg(dep, crd)) continue;
      shape2Candidates.push({ dep, crd, diff });
    }
  }
  shape2Candidates.sort((a, b) => a.diff - b.diff);
  for (const { dep, crd } of shape2Candidates) {
    if (usedShape2.has(dep.id) || usedShape2.has(crd.id)) continue;
    usedShape2.add(dep.id);
    usedShape2.add(crd.id);
    if (dep.is_transfer_rule == null && !bool(dep.is_transfer)) mark.add(dep.id);
  }

  return mark;
}
