// Pure recurring-stream cleaning, staleness, transfer exclusion, pair dedupe, cross-account merging, and usage detection (runtime-neutral).
import type { RuleAction, RuleMatch } from "./rules";
import { daysBetweenIso, EXPLICIT_PASSTHROUGH_RE, hasOverlappingToken, looksLikeTransfer } from "./transfers";

export const PER_MONTH: Record<string, number> = {
  WEEKLY: 52 / 12,
  BIWEEKLY: 26 / 12,
  SEMI_MONTHLY: 2,
  MONTHLY: 1,
  ANNUALLY: 1 / 12,
};

export const PERIOD_DAYS: Record<string, number> = {
  WEEKLY: 7,
  BIWEEKLY: 14,
  SEMI_MONTHLY: 16,
  MONTHLY: 31,
  ANNUALLY: 366,
};

const DEFAULT_PERIOD_DAYS = 31;

const r2 = (n: number) => Math.round(n * 100) / 100;
const bool = (v: unknown) => v === 1 || v === true || v === "1";

const ACH_TRAN_RE = /~\s*Tran:.*$|\bTran:\s*[A-Z0-9]+.*$/i;
const ACH_FIELD_ID_RE = /\b(?:WEB|PPD|CCD|TEL|CTX|ACH)\s+ID:\s*\S+/gi;
const ACH_META_TOKEN_RE = /\b(?:(?:DES|INDN|TRACE|CONF|REF)\s*[:#]|CO\s+ID\s*[:#]?)\s*\S+/gi;
const ACH_CODE_RE = /\bACH(?:DW|CR|DR|DEBIT|CREDIT)?\b/gi;
const STAR_SUFFIX_RE = /\*(?=[A-Za-z0-9]{3,})[A-Za-z0-9]*\d[A-Za-z0-9]*/g;
const TRAILING_HASH_ID_RE = /#\d{3,}\s*$/;
const TRAILING_NUM_ID_RE = /\b\d{5,}\s*$/;
const TRAILING_DATE_RE = /\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\s*$/;
const DANGLING_SEP_RE = /^[\s\-~*/:]+|[\s\-~*/:]+$/g;

/**
 * Clean a stream or transaction merchant name.
 * Non-blank `merchant` wins (trimmed). Blank/missing `merchant` falls back to `description`
 * with ACH/bank noise tokens, trailing IDs, and trailing dates stripped.
 */
export function cleanMerchantName(merchant: string | null | undefined, description: string | null | undefined): string {
  const m = (merchant ?? "").trim();
  if (m) return m;

  const rawDesc = (description ?? "").trim();
  if (!rawDesc) return "Unknown";

  let s = rawDesc
    .replace(ACH_TRAN_RE, "")
    .replace(ACH_FIELD_ID_RE, "")
    .replace(ACH_META_TOKEN_RE, "")
    .replace(ACH_CODE_RE, "")
    .replace(STAR_SUFFIX_RE, "");

  for (let i = 0; i < 5; i++) {
    const prev = s;
    s = s
      .replace(DANGLING_SEP_RE, "")
      .replace(TRAILING_DATE_RE, "")
      .replace(TRAILING_HASH_ID_RE, "")
      .replace(TRAILING_NUM_ID_RE, "")
      .replace(DANGLING_SEP_RE, "");
    if (s === prev) break;
  }

  s = s.replace(/\s+/g, " ").trim();
  return s || rawDesc;
}

/**
 * Stable lowercase merchant key for cross-account stream merging:
 * cleans bank/ACH noise, strips corporate suffixes and punctuation, collapses whitespace.
 */
export function normalizeMerchantKey(name: string): string {
  if (!name || !name.trim()) return "";
  const cleaned = cleanMerchantName(null, name).toLowerCase();
  if (!cleaned || cleaned === "unknown") return "";

  const base = cleaned
    .replace(/\.com\b/g, "")
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9\s]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!base) return "";

  const withoutSuffix = base
    .replace(/\b(?:inc|llc|ltd|corp|co|com)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return withoutSuffix || base;
}

export type RawRecurringStream = {
  id: string;
  direction: string | null;
  merchant: string | null;
  description: string | null;
  category: string | null;
  frequency: string | null;
  average_amount: number | null;
  last_amount: number | null;
  first_date?: string | null;
  last_date: string | null;
  predicted_next_date: string | null;
  is_active: number | boolean | null;
  status: string | null;
  account_id: string | null;
  account: string | null;
  account_type?: string | null;
  institution?: string | null;
  connection_id?: string | null;
};

export type StreamTx = {
  account_id: string;
  account?: string | null;
  date: string;
  amount: number;
  merchant: string | null;
  description: string | null;
  category?: string | null;
  category_user?: string | null;
  category_rule?: string | null;
  category_provider?: string | null;
  category_detailed?: string | null;
  payment_channel?: string | null;
  pending?: number | boolean | null;
  is_transfer: number | boolean;
  is_transfer_rule?: number | boolean | null;
  in_totals?: number | boolean | null;
};

export type StreamRule = {
  match: RuleMatch;
  action: RuleAction;
};

export type ProcessedRecurringStream = {
  id: string;
  direction: string | null;
  merchant: string;
  description: string | null;
  category: string | null;
  frequency: string | null;
  average_amount: number | null;
  last_amount: number | null;
  first_date: string | null;
  last_date: string | null;
  predicted_next_date: string | null;
  is_active: boolean;
  status: string | null;
  account: string | null;
  monthly_equivalent: number;
  kind: "fixed" | "usage";
  charge_count: number | null;
};

/**
 * Compute whether a stream is effectively active as of `today` (YYYY-MM-DD):
 * must have provider `is_active` truthy AND not be past its period + grace window.
 */
export function isStreamActive(
  stream: Pick<RawRecurringStream, "is_active" | "frequency" | "predicted_next_date" | "last_date">,
  today: string,
): boolean {
  if (!bool(stream.is_active)) return false;
  const freq = String(stream.frequency ?? "");
  const periodDays = PERIOD_DAYS[freq] ?? DEFAULT_PERIOD_DAYS;
  const graceDays = Math.max(periodDays, 30);

  if (stream.predicted_next_date && daysBetweenIso(stream.predicted_next_date, today) > graceDays) {
    return false;
  }
  if (stream.last_date && daysBetweenIso(stream.last_date, today) > periodDays + graceDays) {
    return false;
  }
  return true;
}

function txMatchesStreamAmount(txAmt: number, streamAmt: number | null): boolean {
  if (streamAmt == null) return true;
  const a = Math.abs(txAmt);
  const b = Math.abs(streamAmt);
  return Math.abs(a - b) <= Math.max(b * 0.1, 2);
}

function txEffectiveTransfer(t: StreamTx): boolean {
  return t.is_transfer_rule != null ? bool(t.is_transfer_rule) : bool(t.is_transfer);
}

function txExplicitNotTransfer(t: StreamTx): boolean {
  return t.is_transfer_rule === 0 || t.is_transfer_rule === false;
}

function ruleHasCondition(m: RuleMatch): boolean {
  return !!(
    m.merchant_exact?.trim() ||
    m.merchant_contains != null ||
    m.description_contains != null ||
    m.amount_min != null ||
    m.amount_max != null ||
    m.account_id != null ||
    m.provider_category != null
  );
}

function ruleMatchesTarget(
  m: RuleMatch,
  target: {
    merchant: string | null;
    description: string | null;
    cleanedMerchant: string;
    amount: number | null;
    account_id: string | null;
    provider_category: string | null;
  },
): boolean {
  if (!ruleHasCondition(m)) return false;
  const rawMerchant = (target.merchant?.trim() ? target.merchant : target.description ?? "").trim().toLowerCase();
  const cleanM = target.cleanedMerchant.trim().toLowerCase();
  if (m.merchant_exact !== undefined) {
    const exact = m.merchant_exact.trim().toLowerCase();
    if (!exact) return false;
    if (rawMerchant !== exact && cleanM !== exact) return false;
  }
  if (m.merchant_contains != null) {
    const sub = m.merchant_contains.toLowerCase();
    if (!rawMerchant.includes(sub) && !cleanM.includes(sub)) return false;
  }
  if (m.description_contains != null) {
    if (!(target.description ?? "").toLowerCase().includes(m.description_contains.toLowerCase())) return false;
  }
  if (m.amount_min != null) {
    if (target.amount == null || Math.round(target.amount * 100) < Math.round(m.amount_min * 100)) return false;
  }
  if (m.amount_max != null) {
    if (target.amount == null || Math.round(target.amount * 100) > Math.round(m.amount_max * 100)) return false;
  }
  if (m.account_id != null) {
    if (!target.account_id || target.account_id.toLowerCase() !== m.account_id.toLowerCase()) return false;
  }
  if (m.provider_category != null) {
    if ((target.provider_category ?? "").toUpperCase() !== m.provider_category.toUpperCase()) return false;
  }
  return true;
}

function resolveRuleOverrides(
  rules: readonly StreamRule[] | undefined,
  target: Parameters<typeof ruleMatchesTarget>[1],
): { category: string | null; isTransfer: boolean | null } {
  if (!rules?.length) return { category: null, isTransfer: null };
  let category: string | null = null;
  let isTransfer: boolean | null = null;
  for (const rule of rules) {
    if (!ruleMatchesTarget(rule.match, target)) continue;
    if (category === null && typeof rule.action.category === "string" && rule.action.category !== "") {
      category = rule.action.category;
    }
    if (isTransfer === null && typeof rule.action.is_transfer === "boolean") {
      isTransfer = rule.action.is_transfer;
    }
    if (category !== null && isTransfer !== null) break;
  }
  return { category, isTransfer };
}

function classifyStreamByTxs(
  stream: RawRecurringStream,
  cleanedMerchant: string,
  txsByAccount: Map<string, StreamTx[]>,
): { transfer: "transfer" | "not_transfer" | "unknown"; userCategory: string | null; ruleCategory: string | null } {
  const empty = { transfer: "unknown" as const, userCategory: null, ruleCategory: null };
  if (!stream.account_id) return empty;
  const acctTxs = txsByAccount.get(stream.account_id);
  if (!acctTxs?.length) return empty;

  const streamAmt = stream.last_amount ?? stream.average_amount;
  const dirOk = (t: StreamTx) =>
    stream.direction === "outflow" ? t.amount < 0 : stream.direction === "inflow" ? t.amount > 0 : true;

  const candidates = acctTxs.filter((t) => dirOk(t) && txMatchesStreamAmount(t.amount, streamAmt));
  if (!candidates.length) return empty;

  const streamKey = normalizeMerchantKey(cleanedMerchant);
  const streamText = `${cleanedMerchant} ${stream.description ?? ""}`;

  const merchantMatched = candidates.filter((t) => {
    const txClean = cleanMerchantName(t.merchant, t.description);
    const txKey = normalizeMerchantKey(txClean);
    if (streamKey && txKey && (txKey === streamKey || txKey.includes(streamKey) || streamKey.includes(txKey))) {
      return true;
    }
    return hasOverlappingToken(streamText, `${txClean} ${t.description ?? ""}`);
  });

  if (!merchantMatched.length) return empty;

  merchantMatched.sort((a, b) => b.date.localeCompare(a.date));
  const latestDate = merchantMatched[0].date;
  const latestTxs = merchantMatched.filter((t) => t.date === latestDate);
  const userCategory =
    latestTxs.find((t) => t.category_user)?.category_user ??
    merchantMatched.find((t) => t.category_user)?.category_user ??
    null;
  const ruleCategory =
    latestTxs.find((t) => t.category_rule)?.category_rule ??
    merchantMatched.find((t) => t.category_rule)?.category_rule ??
    null;

  if (latestTxs.some(txEffectiveTransfer)) return { transfer: "transfer", userCategory, ruleCategory };
  if (latestTxs.some(txExplicitNotTransfer)) return { transfer: "not_transfer", userCategory, ruleCategory };

  const xferCount = merchantMatched.filter(txEffectiveTransfer).length;
  if (xferCount * 2 >= merchantMatched.length) return { transfer: "transfer", userCategory, ruleCategory };

  const ruleNotXferCount = merchantMatched.filter(txExplicitNotTransfer).length;
  if (ruleNotXferCount * 2 >= merchantMatched.length) return { transfer: "not_transfer", userCategory, ruleCategory };

  return { transfer: "unknown", userCategory, ruleCategory };
}

type EnrichedStream = RawRecurringStream & {
  cleanedMerchant: string;
  computedActive: boolean;
};

function compatibleFrequency(a: string | null, b: string | null): boolean {
  return !a || !b || a === b;
}

function amountsClose(a: number | null, b: number | null, pct: number, minDollars: number): boolean {
  if (a == null || b == null) return false;
  const aa = Math.abs(a);
  const bb = Math.abs(b);
  return Math.abs(aa - bb) <= Math.max(Math.max(aa, bb) * pct, minDollars);
}

function datesWithin(a: string | null, b: string | null, maxDays: number): boolean {
  return !!a && !!b && Math.abs(daysBetweenIso(a, b)) <= maxDays;
}

function dedupeCreditDepositoryPairs(streams: EnrichedStream[]): EnrichedStream[] {
  const droppedIds = new Set<string>();
  const credits = streams.filter((s) => s.direction === "outflow" && s.account_type === "credit");
  const depositories = streams.filter((s) => s.direction === "outflow" && s.account_type === "depository");

  for (const crd of credits) {
    const crdAmt = crd.average_amount ?? crd.last_amount;
    const crdText = `${crd.cleanedMerchant} ${crd.description ?? ""}`;
    for (const dep of depositories) {
      if (droppedIds.has(dep.id)) continue;
      if (!crd.computedActive && dep.computedActive) continue;
      if (crd.account_id && dep.account_id && crd.account_id === dep.account_id) continue;
      if (!compatibleFrequency(crd.frequency, dep.frequency)) continue;
      const depAmt = dep.average_amount ?? dep.last_amount;
      if (!amountsClose(crdAmt, depAmt, 0.01, 1)) continue;
      const sameCycle =
        datesWithin(crd.last_date, dep.last_date, 3) ||
        datesWithin(crd.predicted_next_date, dep.predicted_next_date, 3);
      if (!sameCycle) continue;

      const depText = `${dep.cleanedMerchant} ${dep.description ?? ""}`;
      if (hasOverlappingToken(crdText, depText) || EXPLICIT_PASSTHROUGH_RE.test(depText)) {
        droppedIds.add(dep.id);
      }
    }
  }

  return streams.filter((s) => !droppedIds.has(s.id));
}

function compareStreamWinner(a: EnrichedStream, b: EnrichedStream): number {
  if (a.computedActive !== b.computedActive) return a.computedActive ? -1 : 1;
  const ldA = a.last_date ?? "";
  const ldB = b.last_date ?? "";
  if (ldA !== ldB) return ldB.localeCompare(ldA);
  const ndA = a.predicted_next_date ?? "";
  const ndB = b.predicted_next_date ?? "";
  if (ndA !== ndB) return ndB.localeCompare(ndA);
  return 0;
}

function distinctAccounts(a: EnrichedStream, b: EnrichedStream): boolean {
  if (a.account_id && b.account_id) return a.account_id !== b.account_id;
  if (a.account && b.account) return a.account !== b.account;
  return false;
}

function mergeSplitAccountStreams(streams: EnrichedStream[]): EnrichedStream[] {
  const keys = streams.map((s) => normalizeMerchantKey(s.cleanedMerchant));
  const used = new Array<boolean>(streams.length).fill(false);
  const out: EnrichedStream[] = [];

  for (let i = 0; i < streams.length; i++) {
    if (used[i]) continue;
    used[i] = true;
    const cluster: EnrichedStream[] = [streams[i]];
    const key = keys[i];

    if (key) {
      for (let j = i + 1; j < streams.length; j++) {
        if (used[j]) continue;
        if (keys[j] !== key) continue;
        const base = cluster[0];
        const cand = streams[j];
        if (base.direction !== cand.direction) continue;
        if (base.frequency !== cand.frequency) continue;
        if (!cluster.every((m) => distinctAccounts(m, cand))) continue;
        const amtBase = base.average_amount ?? base.last_amount;
        const amtCand = cand.average_amount ?? cand.last_amount;
        if (!amountsClose(amtBase, amtCand, 0.15, 2)) continue;
        used[j] = true;
        cluster.push(cand);
      }
    }

    if (cluster.length === 1) {
      out.push(cluster[0]);
      continue;
    }

    cluster.sort(compareStreamWinner);
    const winner = { ...cluster[0] };
    const firstDates = cluster.map((s) => s.first_date).filter((d): d is string => !!d).sort();
    if (firstDates.length) winner.first_date = firstDates[0];
    out.push(winner);
  }

  return out;
}

function rollingBucket30(txDate: string, today: string): 0 | 1 | 2 | null {
  const diff = daysBetweenIso(txDate, today);
  if (diff < 0 || diff >= 90) return null;
  return diff < 30 ? 0 : diff < 60 ? 1 : 2;
}

function resolveTxRules(t: StreamTx, cleanedMerchant: string, rules?: readonly StreamRule[]) {
  return resolveRuleOverrides(rules, {
    merchant: t.merchant,
    description: t.description,
    cleanedMerchant,
    amount: t.amount,
    account_id: t.account_id,
    provider_category: t.category_provider ?? t.category ?? null,
  });
}

function effectiveTxCategory(t: StreamTx, cleanedMerchant: string, rules?: readonly StreamRule[], ruleCategory?: string | null): string {
  if (t.category_user) return t.category_user;
  if (t.category_rule) return t.category_rule;
  const ruleCat = ruleCategory !== undefined ? ruleCategory : resolveTxRules(t, cleanedMerchant, rules).category;
  return ruleCat ?? t.category ?? t.category_provider ?? "UNCATEGORIZED";
}

function buildUsageStream(
  key: string,
  usageTxs: readonly StreamTx[],
  today: string,
  rules?: readonly StreamRule[],
): ProcessedRecurringStream {
  const sorted = [...usageTxs].sort((a, b) => a.date.localeCompare(b.date));
  const earliest = sorted[0];
  const latest = sorted[sorted.length - 1];
  const activeBuckets = new Set(sorted.map((t) => rollingBucket30(t.date, today)!));
  const latestBucket = Math.min(...activeBuckets);
  const chargeCount = sorted.filter((t) => rollingBucket30(t.date, today) === latestBucket).length;
  const totalAbs = sorted.reduce((sum, t) => sum + Math.abs(t.amount), 0);
  const monthlyEq = -r2(totalAbs / Math.max(1, activeBuckets.size));
  const merchant = cleanMerchantName(latest.merchant, latest.description);

  return {
    id: `usage:${key}`,
    direction: "outflow",
    merchant,
    description: latest.description ?? null,
    category: effectiveTxCategory(latest, merchant, rules),
    frequency: "USAGE_BASED",
    average_amount: monthlyEq,
    last_amount: r2(latest.amount),
    first_date: earliest.date,
    last_date: latest.date,
    predicted_next_date: null,
    is_active: true,
    status: "USAGE",
    account: latest.account ?? null,
    monthly_equivalent: monthlyEq,
    kind: "usage",
    charge_count: chargeCount,
  };
}

function maxCountBy<T>(items: readonly T[], keyFn: (item: T) => string | number): number {
  const counts = new Map<string | number, number>();
  let max = 0;
  for (const item of items) {
    const k = keyFn(item);
    const n = (counts.get(k) ?? 0) + 1;
    counts.set(k, n);
    if (n > max) max = n;
  }
  return max;
}

function detectUsageStreams(
  mergedFixed: readonly EnrichedStream[],
  recentTransactions: readonly StreamTx[],
  opts: {
    today: string;
    investmentInstitutions?: readonly string[];
    rules?: readonly StreamRule[];
  },
): ProcessedRecurringStream[] {
  if (!recentTransactions.length) return [];

  const byKey = new Map<string, StreamTx[]>();
  for (const t of recentTransactions) {
    if (rollingBucket30(t.date, opts.today) === null) continue;
    if (!(t.amount < 0)) continue;
    if (t.in_totals === false || t.in_totals === 0) continue;
    if (bool(t.pending)) continue;
    if (txEffectiveTransfer(t)) continue;

    const cleaned = cleanMerchantName(t.merchant, t.description);
    if (!txExplicitNotTransfer(t)) {
      const ruleOv = resolveTxRules(t, cleaned, opts.rules);
      if (ruleOv.isTransfer === true) continue;
      const effectiveCategory = effectiveTxCategory(t, cleaned, opts.rules, ruleOv.category);
      const explicitTransferCategory =
        (t.category_user === "TRANSFER_OUT" || t.category_user === "TRANSFER_IN" ||
         t.category_rule === "TRANSFER_OUT" || t.category_rule === "TRANSFER_IN" ||
         ruleOv.category === "TRANSFER_OUT" || ruleOv.category === "TRANSFER_IN");
      if (
        ruleOv.isTransfer !== false &&
        (explicitTransferCategory ||
          looksLikeTransfer({
            category: effectiveCategory,
            categoryDetailed: t.category_detailed ?? null,
            merchant: t.merchant,
            description: t.description,
            investmentInstitutions: opts.investmentInstitutions,
          }))
      ) {
        continue;
      }
    }

    const key = normalizeMerchantKey(cleaned);
    if (!key) continue;
    let list = byKey.get(key);
    if (!list) {
      list = [];
      byKey.set(key, list);
    }
    list.push(t);
  }

  const activeFixedByKey = new Map<string, EnrichedStream[]>();
  for (const s of mergedFixed) {
    if (s.direction !== "outflow" || !s.computedActive) continue;
    const key = normalizeMerchantKey(s.cleanedMerchant);
    if (!key) continue;
    let list = activeFixedByKey.get(key);
    if (!list) {
      list = [];
      activeFixedByKey.set(key, list);
    }
    list.push(s);
  }

  const out: ProcessedRecurringStream[] = [];
  for (const [key, rawTxs] of byKey) {
    const txs = [...rawTxs].sort((a, b) => a.date.localeCompare(b.date));
    const fixedList = activeFixedByKey.get(key);

    if (fixedList?.length) {
      // Single monthly bill with modest amount variance (e.g. utility bills) is already represented by the fixed stream.
      const allMonthly = fixedList.every((fs) => fs.frequency === "MONTHLY");
      const maxCal = maxCountBy(txs, (t) => t.date.slice(0, 7));
      if (allMonthly && maxCal <= 1) continue;

      const excludedIdx = new Set<number>();
      for (const fs of fixedList) {
        const targetAmt = Math.abs(fs.average_amount ?? fs.last_amount ?? 0);
        if (targetAmt <= 0) continue;
        const tol = Math.max(targetAmt * 0.15, 2);
        const freq = String(fs.frequency ?? "MONTHLY");
        const periodDays = PERIOD_DAYS[freq] ?? DEFAULT_PERIOD_DAYS;
        const minCycleGap = Math.max(5, Math.round(periodDays * 0.7));
        const singlePerCycle = freq === "MONTHLY" || freq === "ANNUALLY";

        const candidates = txs
          .map((t, i) => ({ i, err: Math.abs(Math.abs(t.amount) - targetAmt), date: t.date }))
          .filter((c) => !excludedIdx.has(c.i) && c.err <= tol)
          .sort((a, b) => (a.err !== b.err ? a.err - b.err : a.date.localeCompare(b.date)));

        const pickedDates: string[] = [];
        const pickedMonths = new Set<string>();
        const pickedBuckets = new Set<number>();
        for (const c of candidates) {
          const bucket = rollingBucket30(c.date, opts.today)!;
          const calMonth = c.date.slice(0, 7);
          if (singlePerCycle && (pickedBuckets.has(bucket) || pickedMonths.has(calMonth))) continue;
          if (pickedDates.some((pd) => Math.abs(daysBetweenIso(pd, c.date)) < minCycleGap)) continue;
          excludedIdx.add(c.i);
          pickedDates.push(c.date);
          pickedMonths.add(calMonth);
          pickedBuckets.add(bucket);
        }
      }

      const extraTxs = txs.filter((_, i) => !excludedIdx.has(i));
      if (extraTxs.length < 2) continue;
      const activeBuckets = new Set(extraTxs.map((t) => rollingBucket30(t.date, opts.today)!));
      const totalAbs = extraTxs.reduce((sum, t) => sum + Math.abs(t.amount), 0);
      const monthlyAbs = totalAbs / Math.max(1, activeBuckets.size);
      const fixedMonthlyAbs = fixedList.reduce(
        (sum, fs) => sum + Math.abs(Number(fs.average_amount ?? 0) * (PER_MONTH[String(fs.frequency)] ?? 0)),
        0,
      );
      if (!(monthlyAbs >= 15 || (fixedMonthlyAbs > 0 && monthlyAbs >= 0.5 * fixedMonthlyAbs))) continue;

      out.push(buildUsageStream(key, extraTxs, opts.today, opts.rules));
      continue;
    }

    // (b) Vendor without an active fixed stream: variable-amount usage across >= 2 distinct 30d periods.
    if (txs.length < 2) continue;
    const inStoreCount = txs.filter((t) => (t.payment_channel ?? "").toLowerCase() === "in store").length;
    if (inStoreCount * 2 > txs.length) continue;

    const activeBuckets = new Set(txs.map((t) => rollingBucket30(t.date, opts.today)!));
    if (activeBuckets.size < 2) continue;

    const amts = txs.map((t) => Math.abs(t.amount)).filter((a) => a > 0);
    if (amts.length < 2) continue;
    const minAmt = Math.min(...amts);
    const maxAmt = Math.max(...amts);
    if (minAmt <= 0 || !(maxAmt / minAmt >= 1.5 || (maxAmt - minAmt) / maxAmt >= 0.25)) continue;

    const totalAbs = amts.reduce((s, a) => s + a, 0);
    const monthlyAbs = totalAbs / activeBuckets.size;
    if (monthlyAbs < 15) continue;

    const maxPerBucket = maxCountBy(txs, (t) => rollingBucket30(t.date, opts.today)!);
    const maxPerCalMonth = maxCountBy(txs, (t) => t.date.slice(0, 7));
    const avgPerActiveBucket = txs.length / activeBuckets.size;
    const avgGapDays = daysBetweenIso(txs[0].date, txs[txs.length - 1].date) / (txs.length - 1);
    if (maxPerBucket >= 4 || maxPerCalMonth >= 4) continue;
    if (!(avgPerActiveBucket <= 2 || avgGapDays >= 10)) continue;

    out.push(buildUsageStream(key, txs, opts.today, opts.rules));
  }

  return out;
}

/**
 * Full accuracy pipeline for recurring streams:
 * 1. Clean blank/ACH merchant names and apply owner category/transfer overrides
 * 2. Exclude transfer streams (Finding 2, Finding 6a, and transaction-level is_transfer / user rules)
 * 3. Dedupe card-payment / rent-by-card depository duplicate legs (Finding 1)
 * 4. Compute staleness-aware is_active (Finding 3)
 * 5. Merge same subscription split across different accounts (Finding 4)
 * 6. Detect usage-based recurring vendors with and without active fixed streams (Finding 5)
 * 7. Apply direction / active_only filters and compute active-only monthly totals
 */
export function processRecurringStreams(
  rawStreams: readonly RawRecurringStream[],
  opts: {
    today: string;
    direction?: "outflow" | "inflow";
    activeOnly?: boolean;
    investmentInstitutions?: readonly string[];
    recentTransactions?: readonly StreamTx[];
    rules?: readonly StreamRule[];
  },
): {
  streams: ProcessedRecurringStream[];
  monthly_outflow: number;
  monthly_inflow: number;
} {
  const txsByAccount = new Map<string, StreamTx[]>();
  for (const t of opts.recentTransactions ?? []) {
    let list = txsByAccount.get(t.account_id);
    if (!list) {
      list = [];
      txsByAccount.set(t.account_id, list);
    }
    list.push(t);
  }

  const nonTransfer: EnrichedStream[] = [];
  for (const r of rawStreams) {
    const cleanedMerchant = cleanMerchantName(r.merchant, r.description);
    const txInfo = classifyStreamByTxs(r, cleanedMerchant, txsByAccount);
    const ruleOv = resolveRuleOverrides(opts.rules, {
      merchant: r.merchant,
      description: r.description,
      cleanedMerchant,
      amount: r.last_amount ?? r.average_amount,
      account_id: r.account_id,
      provider_category: r.category,
    });
    const effectiveCategory = txInfo.userCategory ?? txInfo.ruleCategory ?? ruleOv.category ?? r.category;

    const isXfer =
      txInfo.transfer === "transfer" ||
      (txInfo.transfer !== "not_transfer" &&
        (ruleOv.isTransfer === true ||
          (ruleOv.isTransfer !== false &&
            looksLikeTransfer({
              category: effectiveCategory,
              merchant: effectiveCategory === "TRANSFER_OUT" || effectiveCategory === "TRANSFER_IN" ? r.merchant : cleanedMerchant,
              description: r.description,
              accountType: r.account_type,
              investmentInstitutions: opts.investmentInstitutions,
            }))));

    if (isXfer) continue;

    nonTransfer.push({
      ...r,
      category: effectiveCategory,
      cleanedMerchant,
      computedActive: isStreamActive(r, opts.today),
    });
  }

  const deduped = dedupeCreditDepositoryPairs(nonTransfer);
  const merged = mergeSplitAccountStreams(deduped);
  const usageStreams =
    opts.direction === "inflow"
      ? []
      : detectUsageStreams(merged, opts.recentTransactions ?? [], {
          today: opts.today,
          investmentInstitutions: opts.investmentInstitutions,
          rules: opts.rules,
        });

  const byDirection = opts.direction ? merged.filter((s) => s.direction === opts.direction) : merged;

  const toPublic = (s: EnrichedStream): ProcessedRecurringStream => ({
    id: s.id,
    direction: s.direction,
    merchant: s.cleanedMerchant,
    description: s.description,
    category: s.category,
    frequency: s.frequency,
    average_amount: s.average_amount,
    last_amount: s.last_amount,
    first_date: s.first_date ?? null,
    last_date: s.last_date,
    predicted_next_date: s.predicted_next_date,
    is_active: s.computedActive,
    status: s.status,
    account: s.account,
    monthly_equivalent: r2(Number(s.average_amount ?? 0) * (PER_MONTH[String(s.frequency)] ?? 0)),
    kind: "fixed",
    charge_count: null,
  });

  const allPublic = [...byDirection.map(toPublic), ...usageStreams].sort(
    (a, b) => Math.abs(Number(b.average_amount ?? 0)) - Math.abs(Number(a.average_amount ?? 0)),
  );

  const activeOnly = opts.activeOnly !== false;
  const streams = activeOnly ? allPublic.filter((s) => s.is_active) : allPublic;

  const sumActive = (dir: string) =>
    r2(allPublic.filter((s) => s.is_active && s.direction === dir).reduce((t, s) => t + Number(s.monthly_equivalent), 0));

  return {
    streams,
    monthly_outflow: sumActive("outflow"),
    monthly_inflow: sumActive("inflow"),
  };
}
