// Portfolio time-weighted return (TWR) series for the Investments index comparison.
//
// Computes daily Modified Dietz returns chained to a base of 100 across base-currency investment accounts
// using snapshots from `agent_portfolio_value_daily` and external flows from `fin_investment_transactions`.
// Falls back to `value_change` (rebased summed value) when coverage is incomplete, an in-kind transfer
// cannot be valued, or an unexplained large move occurs with zero recorded flow.
import { all, sql } from "./db";
import type { Interval } from "./queries";
import { prefs } from "./settings";

export const TWR_LABEL = "Time-weighted return";
export const VALUE_CHANGE_LABEL = "Value change (includes deposits)";

const ACTIVITY_PROVIDERS = new Set(["plaid", "snaptrade", "demo"]);
const MIN_DENOM_DOLLARS = 1.0;
const GUARD_MIN_PREV_DOLLARS = 100;
const GUARD_MAX_ABS_RETURN = 0.5;
const ZERO_FLOW_EPS = 1e-9;

export type ActivityFlowKind = "flow" | "cash_transfer" | "non_flow" | "ambiguous";

/**
 * Explicit allowlist classifying provider-normalised investment activity subtypes.
 * Any subtype not listed here (or with an unexpected type for flows/transfers) is treated as ambiguous
 * (non-flow + warning when non-zero in range).
 *
 * Sources:
 * - Plaid SDK enums: `node_modules/plaid/dist/cjs/api/types/InvestmentTransactionSubtype.d.ts`
 *   and `node_modules/plaid/dist/cjs/api/types/InvestmentTransactionType.d.ts`
 * - SnapTrade mapping: `lib/providers/snaptrade.ts` (`activityType`)
 */
export const ACTIVITY_CLASSIFICATION: Record<string, ActivityFlowKind> = {
  // External cash flows (require type === "cash")
  "deposit": "flow",
  "contribution": "flow",
  "withdrawal": "flow",

  // Transfers (require type === "transfer"; external flow only if security_id is null or security type is "cash",
  // otherwise an in-kind transfer that downgrades the series to value_change)
  "transfer": "cash_transfer",

  // Explicitly NOT flows (return, fees/taxes, or internal corporate/account events)
  "buy": "non_flow",
  "buy to cover": "non_flow",
  "buy to open": "non_flow",
  "buy to close": "non_flow",
  "sell": "non_flow",
  "sell short": "non_flow",
  "sell to open": "non_flow",
  "sell to close": "non_flow",
  "trade": "non_flow",
  "dividend": "non_flow",
  "qualified dividend": "non_flow",
  "non-qualified dividend": "non_flow",
  "dividend reinvestment": "non_flow",
  "interest": "non_flow",
  "interest receivable": "non_flow",
  "interest reinvestment": "non_flow",
  "short-term capital gain": "non_flow",
  "short-term capital gain reinvestment": "non_flow",
  "long-term capital gain": "non_flow",
  "long-term capital gain reinvestment": "non_flow",
  "unqualified gain": "non_flow",
  "return of principal": "non_flow",
  "fee": "non_flow",
  "account fee": "non_flow",
  "management fee": "non_flow",
  "legal fee": "non_flow",
  "trust fee": "non_flow",
  "transfer fee": "non_flow",
  "miscellaneous fee": "non_flow",
  "margin expense": "non_flow",
  "tax": "non_flow",
  "tax withheld": "non_flow",
  "non-resident tax": "non_flow",
  "split": "non_flow",
  "merger": "non_flow",
  "spin off": "non_flow",
  "stock distribution": "non_flow",
  "adjustment": "non_flow",
  "assignment": "non_flow",
  "option assignment": "non_flow",
  "exercise": "non_flow",
  "option exercise": "non_flow",
  "expire": "non_flow",
  "option expiration": "non_flow",
  "cancel": "non_flow",
  "rebalance": "non_flow",
  "sweeps": "non_flow",
  "pending credit": "non_flow",
  "pending debit": "non_flow",

  // Ambiguous (treated as non-flow + warning when non-zero in range)
  "distribution": "ambiguous",
  "send": "ambiguous",
  "request": "ambiguous",
};

export type ClassifiedActivity = "flow" | "in_kind_transfer" | "non_flow" | "ambiguous";

export function classifyActivity(tx: {
  type?: string | null;
  subtype?: string | null;
  security_id?: string | null;
  security_type?: string | null;
}): ClassifiedActivity {
  const type = (tx.type ?? "").trim().toLowerCase();
  const subtype = (tx.subtype ?? "").trim().toLowerCase();
  if (!subtype) {
    if (type === "buy" || type === "sell" || type === "fee" || type === "cancel") return "non_flow";
    return "ambiguous";
  }
  const kind = Object.hasOwn(ACTIVITY_CLASSIFICATION, subtype) ? ACTIVITY_CLASSIFICATION[subtype] : undefined;
  if (!kind || kind === "ambiguous") return "ambiguous";
  if (kind === "flow") return type === "cash" ? "flow" : "ambiguous";
  if (kind === "cash_transfer") {
    if (type !== "transfer") return "ambiguous";
    const secType = (tx.security_type ?? "").trim().toLowerCase();
    return !tx.security_id || secType === "cash" ? "flow" : "in_kind_transfer";
  }
  return "non_flow";
}

export type PortfolioSnapshotRow = {
  date: string;
  account_id: string;
  account: string;
  value: number | null;
};

export type PortfolioActivityRow = {
  account_id: string;
  date: string;
  type: string | null;
  subtype: string | null;
  security_id?: string | null;
  security_type?: string | null;
  amount: number | null;
};

export type PortfolioAccountMeta = {
  account_id: string;
  account: string;
  currency: string | null;
  provider: string;
  first_snapshot_date?: string | null;
  earliest_tx_date?: string | null;
};

export type ExcludedAccount = {
  account_id: string;
  account: string;
  reason: string;
};

export type PortfolioReturnResult = {
  mode: "twr" | "value_change";
  label: string;
  points: { date: string; value: number }[];
  excluded: ExcludedAccount[];
  warnings: string[];
};

const r2 = (n: number) => Math.round(n * 100) / 100;

function addDays(date: string, n: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
}

/** Start of the bucket containing `date`: day = itself, week = Monday, month = YYYY-MM (matches lib/queries.ts and lib/benchmark.ts). */
function bucketKey(date: string, interval: Interval): string {
  if (interval === "day") return date;
  if (interval === "month") return date.slice(0, 7);
  const d = new Date(`${date}T00:00:00Z`);
  return addDays(date, -((d.getUTCDay() + 6) % 7));
}

function lastPerBucket(points: { date: string; value: number }[], interval: Interval): { date: string; value: number }[] {
  const last = new Map<string, { date: string; value: number }>();
  for (const p of points) last.set(bucketKey(p.date, interval), { date: p.date, value: r2(p.value) });
  return [...last.values()];
}

function buildValueChangePoints(snapshotDays: string[], byDay: Map<string, Map<string, number>>): { date: string; value: number }[] {
  const sums = snapshotDays.map((date) => {
    let total = 0;
    for (const v of byDay.get(date)!.values()) total += v;
    return { date, total };
  });
  const firstVal = sums[0]?.total ?? 0;
  if (Math.abs(firstVal) < ZERO_FLOW_EPS) {
    return sums.map(({ date }) => ({ date, value: 100 }));
  }
  return sums.map(({ date, total }) => ({ date, value: (total / firstVal) * 100 }));
}

function kindLabel(tx: PortfolioActivityRow): string {
  const st = tx.subtype?.trim().toLowerCase();
  const ty = tx.type?.trim().toLowerCase();
  if (st && ty && Object.hasOwn(ACTIVITY_CLASSIFICATION, st)) {
    const k = ACTIVITY_CLASSIFICATION[st];
    if (k === "flow" || k === "cash_transfer") return `${ty}/${st}`;
  }
  return st || ty || "unknown";
}

/**
 * Pure portfolio return computation over snapshots, investment activity, and account metadata.
 * Exported separately from `portfolioReturnSeries` so unit tests run without a database.
 * Expects `snapshots` to be carried forward per snapshot day (as returned by `agent_portfolio_value_daily`).
 */
export function computePortfolioReturnSeries(input: {
  start_date: string;
  end_date?: string;
  interval?: Interval;
  account_id?: string;
  base_currency?: string;
  snapshots: PortfolioSnapshotRow[];
  activity: PortfolioActivityRow[];
  accounts: PortfolioAccountMeta[];
}): PortfolioReturnResult {
  const interval = input.interval ?? "week";
  const baseCurrency = input.base_currency ?? "USD";
  const metaById = new Map(input.accounts.map((a) => [a.account_id, a]));

  const filteredSnaps = input.snapshots.filter(
    (s) =>
      s.date >= input.start_date &&
      (!input.end_date || s.date <= input.end_date) &&
      (!input.account_id || s.account_id === input.account_id) &&
      s.value != null,
  );

  // Preserve deterministic account ordering from snapshot presence.
  const snapNames = new Map<string, string>();
  for (const s of filteredSnaps) {
    if (!snapNames.has(s.account_id)) snapNames.set(s.account_id, s.account);
  }
  const presentIds = [...snapNames.keys()].sort();

  const excluded: ExcludedAccount[] = [];
  const excludedIds = new Set<string>();
  const addExcluded = (account_id: string, account: string, reason: string) => {
    if (excludedIds.has(account_id)) return;
    excludedIds.add(account_id);
    excluded.push({ account_id, account, reason });
  };

  const baseAccountIds = new Set<string>();
  for (const id of presentIds) {
    const meta = metaById.get(id);
    const name = meta?.account ?? snapNames.get(id)!;
    const currency = meta?.currency ?? baseCurrency;
    if (currency !== baseCurrency) {
      addExcluded(id, name, "currency");
    } else {
      baseAccountIds.add(id);
    }
  }

  const byDay = new Map<string, Map<string, number>>();
  const firstInRangeByAcct = new Map<string, string>();
  for (const s of filteredSnaps) {
    if (!baseAccountIds.has(s.account_id)) continue;
    let m = byDay.get(s.date);
    if (!m) { m = new Map(); byDay.set(s.date, m); }
    m.set(s.account_id, Number(s.value));
    const prevFirst = firstInRangeByAcct.get(s.account_id);
    if (!prevFirst || s.date < prevFirst) firstInRangeByAcct.set(s.account_id, s.date);
  }

  const snapshotDays = [...byDay.keys()].sort();
  if (snapshotDays.length === 0) {
    return { mode: "twr", label: TWR_LABEL, points: [], excluded, warnings: [] };
  }

  // Earliest activity date per account (used when AccountMeta.earliest_tx_date is omitted in unit tests).
  const earliestFromActivity = new Map<string, string>();
  for (const tx of input.activity) {
    const prev = earliestFromActivity.get(tx.account_id);
    if (!prev || tx.date < prev) earliestFromActivity.set(tx.account_id, tx.date);
  }

  let downgrade = false;
  for (const id of [...baseAccountIds].sort()) {
    const meta = metaById.get(id);
    const name = meta?.account ?? snapNames.get(id)!;
    const provider = meta?.provider ?? "";
    if (!ACTIVITY_PROVIDERS.has(provider)) {
      downgrade = true;
      addExcluded(id, name, "no activity feed");
      continue;
    }
    const firstSnap = meta?.first_snapshot_date ?? firstInRangeByAcct.get(id)!;
    const threshold = firstSnap > input.start_date ? firstSnap : input.start_date;
    const earliestTx = meta && meta.earliest_tx_date !== undefined ? meta.earliest_tx_date : (earliestFromActivity.get(id) ?? null);
    if (!earliestTx) {
      downgrade = true;
      addExcluded(id, name, "no activity feed");
    } else if (earliestTx > threshold) {
      downgrade = true;
      addExcluded(id, name, `activity history starts ${earliestTx}`);
    }
  }

  if (downgrade) {
    return {
      mode: "value_change",
      label: VALUE_CHANGE_LABEL,
      points: lastPerBucket(buildValueChangePoints(snapshotDays, byDay), interval),
      excluded,
      warnings: [],
    };
  }

  // Group activity by account for quick scanning over (prev, d].
  const activityByAcct = new Map<string, PortfolioActivityRow[]>();
  for (const tx of input.activity) {
    if (!baseAccountIds.has(tx.account_id)) continue;
    let list = activityByAcct.get(tx.account_id);
    if (!list) { list = []; activityByAcct.set(tx.account_id, list); }
    list.push(tx);
  }

  const warnings: string[] = [];
  const ambiguousCounts = new Map<string, number>();
  const inKindByAcct = new Map<string, { account: string; date: string }>();

  const dailyPoints: { date: string; value: number }[] = [{ date: snapshotDays[0], value: 100 }];
  let index = 100;

  // Step 1: inspect intervals, accumulate flows, detect in-kind transfers and ambiguous items.
  const stepData: { prev: string; d: string; vPrev: number; vD: number; flow: number; hasInKind: boolean }[] = [];
  for (let i = 1; i < snapshotDays.length; i++) {
    const prev = snapshotDays[i - 1];
    const d = snapshotDays[i];
    const prevMap = byDay.get(prev)!;
    const dMap = byDay.get(d)!;

    let vPrev = 0;
    let vD = 0;
    let flow = 0;
    let hasInKind = false;

    for (const [acctId, prevVal] of prevMap) {
      const dVal = dMap.get(acctId);
      if (dVal === undefined) continue;
      vPrev += prevVal;
      vD += dVal;
      for (const tx of activityByAcct.get(acctId) ?? []) {
        if (tx.date <= prev || tx.date > d) continue;
        const cls = classifyActivity(tx);
        const amt = tx.amount ?? 0;
        if (cls === "flow") {
          flow += amt;
        } else if (cls === "in_kind_transfer") {
          hasInKind = true;
          downgrade = true;
          const acctName = metaById.get(acctId)?.account ?? snapNames.get(acctId)!;
          const existing = inKindByAcct.get(acctId);
          if (!existing || tx.date < existing.date) {
            inKindByAcct.set(acctId, { account: acctName, date: tx.date });
          }
        } else if (cls === "ambiguous" && Math.abs(amt) > ZERO_FLOW_EPS) {
          const label = kindLabel(tx);
          ambiguousCounts.set(label, (ambiguousCounts.get(label) ?? 0) + 1);
        }
      }
    }
    stepData.push({ prev, d, vPrev, vD, flow, hasInKind });
  }

  for (const [acctId, info] of [...inKindByAcct.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    addExcluded(acctId, info.account, `in-kind transfer on ${info.date}`);
    warnings.push(`In-kind transfer in ${info.account} on ${info.date} cannot be valued reliably; showing value change instead.`);
  }

  for (const [kind, count] of ambiguousCounts) {
    const noun = count === 1 ? "1 activity item" : `${count} activity items`;
    const counted = count === 1 ? "was not counted as a deposit or withdrawal" : "were not counted as deposits or withdrawals";
    warnings.push(`${noun} of an unrecognised kind ("${kind}") ${counted}; the return may be off.`);
  }

  const twrWarnings: string[] = [];
  if (!downgrade) {
    for (const step of stepData) {
      const { d, vPrev, vD, flow } = step;
      const denom = vPrev + 0.5 * flow;
      let r: number;
      if (denom < MIN_DENOM_DOLLARS) {
        r = 0;
        twrWarnings.push(`Portfolio value on ${d} is below $1.00 after cash flows; daily return set to 0%.`);
      } else {
        r = (vD - vPrev - flow) / denom;
        if (vPrev >= GUARD_MIN_PREV_DOLLARS && Math.abs(r) > GUARD_MAX_ABS_RETURN && Math.abs(flow) < ZERO_FLOW_EPS) {
          downgrade = true;
          warnings.push(`Unexplained ${Math.round(Math.abs(r) * 100)}% value change on ${d} with no recorded deposits or withdrawals; showing value change instead.`);
        }
      }
      index *= 1 + r;
      dailyPoints.push({ date: d, value: index });
    }
  }

  if (downgrade) {
    return {
      mode: "value_change",
      label: VALUE_CHANGE_LABEL,
      points: lastPerBucket(buildValueChangePoints(snapshotDays, byDay), interval),
      excluded,
      warnings,
    };
  }

  warnings.push(...twrWarnings);

  return {
    mode: "twr",
    label: TWR_LABEL,
    points: lastPerBucket(dailyPoints, interval),
    excluded,
    warnings,
  };
}

export async function portfolioReturnSeries(o: {
  start_date: string;
  end_date?: string;
  interval?: Interval;
  account_id?: string;
}): Promise<PortfolioReturnResult> {
  const [{ baseCurrency }, snapshots, accounts, activity] = await Promise.all([
    prefs(),
    all<PortfolioSnapshotRow>(sql`
      select date, account_id, account, value
      from agent_portfolio_value_daily
      where date >= ${o.start_date}
        ${o.end_date ? sql`and date <= ${o.end_date}` : sql``}
        ${o.account_id ? sql`and account_id = ${o.account_id}` : sql``}
      order by date, account_id`),
    all<PortfolioAccountMeta>(sql`
      select a.id as account_id, a.name as account, a.currency, c.provider,
             (select min(h.date) from fin_holding_snapshots h where h.account_id = a.id) as first_snapshot_date,
             e.earliest_tx_date
      from fin_accounts a
      join fin_connections c on c.id = a.connection_id
      left join (
        select account_id, min(date) as earliest_tx_date
        from fin_investment_transactions
        ${o.account_id ? sql`where account_id = ${o.account_id}` : sql``}
        group by account_id
      ) e on e.account_id = a.id
      where not a.hidden
        and ${o.account_id ? sql`a.id = ${o.account_id}` : sql`exists (select 1 from fin_holding_snapshots h where h.account_id = a.id)`}`),
    all<PortfolioActivityRow>(sql`
      select t.account_id, t.date, t.type, t.subtype, t.security_id,
             s.type as security_type, t.amount_cents / 100.0 as amount
      from fin_investment_transactions t
      left join fin_securities s on s.id = t.security_id
      where t.date > ${o.start_date}
        ${o.end_date ? sql`and t.date <= ${o.end_date}` : sql``}
        ${o.account_id ? sql`and t.account_id = ${o.account_id}` : sql``}
      order by t.date, t.id`),
  ]);

  return computePortfolioReturnSeries({
    start_date: o.start_date,
    end_date: o.end_date,
    interval: o.interval,
    account_id: o.account_id,
    base_currency: baseCurrency,
    snapshots,
    activity,
    accounts,
  });
}
