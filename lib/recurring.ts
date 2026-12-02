// Pure recurring-stream cleaning, staleness, transfer exclusion, pair dedupe, and cross-account merging (runtime-neutral).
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
  date: string;
  amount: number;
  merchant: string | null;
  description: string | null;
  is_transfer: number | boolean;
  is_transfer_rule?: number | boolean | null;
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

function classifyStreamTransferByTxs(
  stream: RawRecurringStream,
  cleanedMerchant: string,
  txsByAccount: Map<string, StreamTx[]>,
): "transfer" | "not_transfer" | "unknown" {
  if (!stream.account_id) return "unknown";
  const acctTxs = txsByAccount.get(stream.account_id);
  if (!acctTxs?.length) return "unknown";

  const streamAmt = stream.last_amount ?? stream.average_amount;
  const dirOk = (t: StreamTx) =>
    stream.direction === "outflow" ? t.amount < 0 : stream.direction === "inflow" ? t.amount > 0 : true;

  const candidates = acctTxs.filter((t) => dirOk(t) && txMatchesStreamAmount(t.amount, streamAmt));
  if (!candidates.length) return "unknown";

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

  if (!merchantMatched.length) return "unknown";

  merchantMatched.sort((a, b) => b.date.localeCompare(a.date));
  const latestDate = merchantMatched[0].date;
  const latestTxs = merchantMatched.filter((t) => t.date === latestDate);
  if (latestTxs.some(txEffectiveTransfer)) return "transfer";
  if (latestTxs.some(txExplicitNotTransfer)) return "not_transfer";

  const xferCount = merchantMatched.filter(txEffectiveTransfer).length;
  if (xferCount * 2 >= merchantMatched.length) return "transfer";

  const ruleNotXferCount = merchantMatched.filter(txExplicitNotTransfer).length;
  if (ruleNotXferCount * 2 >= merchantMatched.length) return "not_transfer";

  return "unknown";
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

/**
 * Full accuracy pipeline for recurring streams:
 * 1. Clean blank/ACH merchant names
 * 2. Exclude transfer streams (Finding 2, Finding 6a, and transaction-level is_transfer / user rules)
 * 3. Dedupe card-payment / rent-by-card depository duplicate legs (Finding 1)
 * 4. Compute staleness-aware is_active (Finding 3)
 * 5. Merge same subscription split across different accounts (Finding 4)
 * 6. Apply direction / active_only filters and compute active-only monthly totals
 */
export function processRecurringStreams(
  rawStreams: readonly RawRecurringStream[],
  opts: {
    today: string;
    direction?: "outflow" | "inflow";
    activeOnly?: boolean;
    investmentInstitutions?: readonly string[];
    recentTransactions?: readonly StreamTx[];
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
    const txDecision = classifyStreamTransferByTxs(r, cleanedMerchant, txsByAccount);
    const isXfer =
      txDecision === "transfer" ||
      (txDecision !== "not_transfer" &&
        looksLikeTransfer({
          category: r.category,
          merchant: r.category === "TRANSFER_OUT" || r.category === "TRANSFER_IN" ? r.merchant : cleanedMerchant,
          description: r.description,
          accountType: r.account_type,
          investmentInstitutions: opts.investmentInstitutions,
        }));

    if (isXfer) continue;

    nonTransfer.push({
      ...r,
      cleanedMerchant,
      computedActive: isStreamActive(r, opts.today),
    });
  }

  const deduped = dedupeCreditDepositoryPairs(nonTransfer);
  const merged = mergeSplitAccountStreams(deduped);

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
  });

  const allPublic = byDirection
    .map(toPublic)
    .sort((a, b) => Math.abs(Number(b.average_amount ?? 0)) - Math.abs(Number(a.average_amount ?? 0)));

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
