// Shared read layer over the agent_* views. Used by both the dashboard and the MCP tools,
// so humans and agents always see the same numbers. SQLite dialect (D1); amounts come out of the views as dollars.
import { all, first, inList, raw, sql, type Row, type Sql } from "./db";
import { isStreamActive, processRecurringStreams, type RawRecurringStream, type StreamRule, type StreamTx } from "./recurring";
import type { RuleAction, RuleMatch } from "./rules";
import { localYearStart } from "./format";
import { localDate, prefs } from "./settings";
import { daysInMonth, pickTypical } from "./spending-period";

const r2 = (n: unknown) => (n == null ? null : Math.round(Number(n) * 100) / 100);
const bool = (v: unknown) => v === 1 || v === true || v === "1";
/** Household-local dates (timezone from settings). */
async function dates() {
  const { timezone } = await prefs();
  return { today: localDate(timezone), daysAgo: (n: number) => localDate(timezone, -n) };
}

/** Transfers between your own accounts and credit-card payments are not spending (providers/rules set is_transfer). */
const NOT_TRANSFER = sql`not is_transfer`;

/** Household base currency from fin_settings (default USD), matching migrations/0002_views.sql. */
const BASE_CURRENCY = sql`(select coalesce((select json_extract(value,'$') from fin_settings where key='base_currency'),'USD'))`;

/** Accounts that count toward totals: not hidden and in the household's base currency. */
const accountInTotals = (col = "account_id") =>
  sql`${raw(col)} in (select id from fin_accounts where not hidden and coalesce(currency, ${BASE_CURRENCY}) = ${BASE_CURRENCY})`;
const ACCOUNT_IN_TOTALS = accountInTotals();

/**
 * Scope for spending/income totals and rankings: non-hidden, base-currency accounts and non-foreign transactions.
 * Listings (searchTransactions, transactionTotals) intentionally omit this so hidden and other-currency rows stay visible.
 */
const IN_TOTALS = sql`(${ACCOUNT_IN_TOTALS} and (currency is null or currency = ${BASE_CURRENCY}))`;

/**
 * agent_transactions without its two joins. D1 bills rows READ and the view reads a transaction + its account + its
 * connection per row, so every aggregate over it costs 3x. Use this for anything that only needs transaction columns
 * (totals, summaries, filters); join accounts/connections afterwards for just the rows you return.
 * MUST stay column-for-column identical to agent_transactions in migrations/0002_views.sql (minus the account and institution
 * columns), plus connection_id and the owner-only reviewed_at (never exposed through an agent view).
 */
export const TX_FLAT = raw(`(select t.id, t.date, t.authorized_date, t.amount_cents / 100.0 as amount, t.currency,
       coalesce(t.merchant, t.description) as merchant, t.description, t.logo_url,
       coalesce(t.category_user, t.category_rule, t.category_provider, 'UNCATEGORIZED') as category,
       t.category_detailed, coalesce(t.is_transfer_rule, t.is_transfer) as is_transfer, t.pending, t.payment_channel, t.note,
       t.account_id, t.connection_id, t.reviewed_at from fin_transactions t)`);

/**
 * The ONE definition of "to review" (K1), as a predicate over TX_FLAT columns: not reviewed yet, not pending, and not a
 * transfer (rule decision first, then the provider flag). countUnreviewed and the `reviewed: false` filter both use it.
 */
export const TO_REVIEW = raw("(reviewed_at is null and pending = 0 and is_transfer = 0)");

export type Interval = "day" | "week" | "month";

/** Start of the period containing `col` as text: day = the date, week = Monday (like Postgres date_trunc), month = YYYY-MM. */
function bucketExpr(interval: Interval, col = "date"): Sql {
  if (interval === "day") return raw(col);
  if (interval === "week") return raw(`date(${col}, '-6 days', 'weekday 1')`);
  return raw(`strftime('%Y-%m', ${col})`);
}

// ---------- accounts ----------

export async function listAccounts(opts: { includeHidden?: boolean } = {}) {
  const rows = await all(sql`
    select account_id, institution, name, mask, type, subtype, current_balance, available_balance,
           credit_limit, currency, net_worth_contribution, hidden, in_base_currency, connection_id, provider,
           connection_status, last_synced_at
    from agent_accounts
    where ${opts.includeHidden ? sql`true` : sql`not hidden`}
    order by institution, type, name`);
  const accounts = rows.map((a): Row => ({ ...a, hidden: bool(a.hidden), in_base_currency: bool(a.in_base_currency) }));
  const { baseCurrency } = await prefs();
  const otherCurrency = accounts.filter((a) => !a.hidden && !a.in_base_currency).map((a) => `${a.name} (${a.currency})`);
  const totals = accounts.reduce(
    (t, a) => {
      if (a.hidden || !a.in_base_currency) return t;
      const v = Number(a.net_worth_contribution);
      if (v >= 0) t.assets += v; else t.liabilities += -v;
      return t;
    },
    { assets: 0, liabilities: 0 },
  );
  return {
    accounts,
    totals: {
      currency: baseCurrency, assets: r2(totals.assets), liabilities: r2(totals.liabilities), net_worth: r2(totals.assets - totals.liabilities),
      ...(otherCurrency.length ? { excluded_other_currency: otherCurrency } : {}),
    },
  };
}

export async function connections() {
  return all(sql`
    select c.id, c.provider, c.institution_name, c.status, c.error, c.last_synced_at, c.created_at,
           count(a.id) as accounts
    from fin_connections c left join fin_accounts a on a.connection_id = c.id
    group by c.id order by c.created_at`);
}

// ---------- transactions ----------

export type TxFilters = {
  start_date?: string; end_date?: string; account_id?: string; category?: string;
  merchant?: string; text?: string; min_amount?: number; max_amount?: number;
  direction?: "in" | "out"; include_pending?: boolean; exclude_transfers?: boolean;
  /** Owner UI only (MCP's input schema strips it): false = only "to review" rows (TO_REVIEW), true = only rows with reviewed_at set. */
  reviewed?: boolean;
  sort?: "date_desc" | "date_asc" | "amount_asc" | "amount_desc"; limit?: number; offset?: number;
};

function txWhere(f: TxFilters) {
  const like = (s: string) => `%${s.replace(/[%_\\]/g, (c) => "\\" + c)}%`;
  return sql`
    true
    ${f.start_date ? sql`and date >= ${f.start_date}` : sql``}
    ${f.end_date ? sql`and date <= ${f.end_date}` : sql``}
    ${f.account_id ? sql`and account_id = ${f.account_id}` : sql``}
    ${f.category ? sql`and (category like ${f.category} or category_detailed like ${f.category})` : sql``}
    ${f.merchant ? sql`and merchant like ${like(f.merchant)} escape '\\'` : sql``}
    ${f.text ? sql`and (merchant like ${like(f.text)} escape '\\' or description like ${like(f.text)} escape '\\' or category_detailed like ${like(f.text)} escape '\\')` : sql``}
    ${f.min_amount != null ? sql`and amount >= ${f.min_amount}` : sql``}
    ${f.max_amount != null ? sql`and amount <= ${f.max_amount}` : sql``}
    ${f.direction === "out" ? sql`and amount < 0` : f.direction === "in" ? sql`and amount > 0` : sql``}
    ${f.include_pending === false ? sql`and not pending` : sql``}
    ${f.exclude_transfers ? sql`and not is_transfer` : sql``}
    ${f.reviewed === false ? sql`and ${TO_REVIEW}` : f.reviewed === true ? sql`and reviewed_at is not null` : sql``}`;
}

/** `opts.reviewState` adds `reviewed_at` to each row (owner pages only; MCP search_transactions leaves it out so its output keeps its shape). */
export async function searchTransactions(f: TxFilters, opts: { reviewState?: boolean } = {}) {
  const limit = Math.min(Math.max(f.limit ?? 50, 1), 500);
  const offset = Math.max(f.offset ?? 0, 0);
  const sort = f.sort ?? "date_desc";
  const order = (p: string) => raw({
    date_desc: `${p}date desc, ${p}id`, date_asc: `${p}date asc, ${p}id`,
    amount_asc: `${p}amount asc, ${p}date desc`, amount_desc: `${p}amount desc, ${p}date desc`,
  }[sort]);
  // Filter, sort and page on the flat table, then join account/connection for the page only (see TX_FLAT).
  const rows = await all(sql`
    select f.id, f.date, f.amount, f.currency, f.merchant, f.description, f.logo_url, f.category, f.category_detailed, f.is_transfer, f.pending,
           f.payment_channel, f.note, ${opts.reviewState ? raw("f.reviewed_at, ") : raw("")}f.account_id, a.name as account, a.mask as account_mask, c.institution_name as institution
    from (select * from ${TX_FLAT} where ${txWhere(f)} order by ${order("")} limit ${limit + 1} offset ${offset}) f
    join fin_accounts a on a.id = f.account_id join fin_connections c on c.id = f.connection_id
    order by ${order("f.")}`);
  const transactions = rows.slice(0, limit).map((t): Row => ({ ...t, is_transfer: bool(t.is_transfer), pending: bool(t.pending) }));
  return { transactions, truncated: rows.length > limit, next_offset: rows.length > limit ? offset + limit : null };
}

/**
 * Count, net, money out (`spent`, a positive magnitude) and money in (`income`) of the filtered listing, in ONE aggregate
 * over the same rows the list shows (Transactions page head/pager). Unfiltered by hidden/currency like searchTransactions,
 * and transfers are included exactly as the list shows them, so spent and income always add up to net.
 */
export async function transactionTotals(f: TxFilters) {
  const r = await first(sql`
    select count(*) as n, round(coalesce(sum(amount), 0), 2) as net,
           round(coalesce(sum(case when amount < 0 then -amount else 0 end), 0), 2) as spent,
           round(coalesce(sum(case when amount > 0 then amount else 0 end), 0), 2) as income
    from ${TX_FLAT} where ${txWhere(f)}`);
  return { count: Number(r?.n ?? 0), net: Number(r?.net ?? 0), spent: Number(r?.spent ?? 0), income: Number(r?.income ?? 0) };
}

export const GROUP_BY = ["category", "category_detailed", "merchant", "month", "week", "account"] as const;
export type GroupBy = (typeof GROUP_BY)[number];

/** Totals per group. `spent` and `received` are positive magnitudes; `net` is signed (negative = net outflow). */
export async function spendingSummary(o: {
  start_date: string; end_date: string; group_by: GroupBy; exclude_transfers?: boolean;
  include_pending?: boolean; account_id?: string; limit?: number;
}) {
  const key = {
    category: sql`category`,
    category_detailed: sql`coalesce(category_detailed, 'UNCATEGORIZED')`,
    merchant: sql`coalesce(merchant, 'Unknown')`,
    month: bucketExpr("month"),
    week: bucketExpr("week"),
    account: sql`account`,
  }[o.group_by];
  const src = o.group_by === "account" ? raw("agent_transactions") : TX_FLAT; // only the account name needs the join
  const timeGroup = o.group_by === "month" || o.group_by === "week";
  const where = (start: string, end: string) => sql`
    date between ${start} and ${end}
    and ${IN_TOTALS}
    ${o.exclude_transfers !== false ? sql`and ${NOT_TRANSFER}` : sql``}
    ${o.include_pending === false ? sql`and not pending` : sql``}
    ${o.account_id ? sql`and account_id = ${o.account_id}` : sql``}`;
  const limit = Math.min(o.limit ?? 50, 500);
  const groups = await all(sql`
    select ${key} as key,
           round(sum(case when amount < 0 then -amount else 0 end), 2) as spent,
           round(sum(case when amount > 0 then amount else 0 end), 2) as received,
           round(sum(amount), 2) as net,
           count(*) as transactions
    from ${src} where ${where(o.start_date, o.end_date)}
    group by 1
    order by ${timeGroup ? sql`1 asc` : sql`2 desc`}
    limit ${limit}`);
  const tot = await first(sql`
    select round(sum(case when amount < 0 then -amount else 0 end), 2) as spent,
           round(sum(case when amount > 0 then amount else 0 end), 2) as received,
           round(sum(amount), 2) as net, count(*) as transactions
    from ${src} where ${where(o.start_date, o.end_date)}`);
  return { start_date: o.start_date, end_date: o.end_date, group_by: o.group_by, totals: tot as Row, groups };
}

/** Same summary for the immediately preceding period of equal length, keyed for comparison. */
export async function previousPeriod(o: Parameters<typeof spendingSummary>[0]) {
  const s = new Date(o.start_date), e = new Date(o.end_date);
  const days = Math.round((e.getTime() - s.getTime()) / 86400_000) + 1;
  const pe = new Date(s.getTime() - 86400_000), ps = new Date(pe.getTime() - (days - 1) * 86400_000);
  return spendingSummary({ ...o, start_date: ps.toISOString().slice(0, 10), end_date: pe.toISOString().slice(0, 10) });
}

// ---------- net worth & history ----------

/** Last row of each period, ordered by period. `src` must expose a `date` column. */
function lastPerBucket(src: Sql, interval: Interval, cols: string) {
  return sql`
    select date, ${raw(cols)} from (
      select *, row_number() over (partition by bucket order by date desc) as rn
      from (select *, ${bucketExpr(interval)} as bucket from (${src})) )
    where rn = 1 order by bucket`;
}

export async function netWorthSeries(o: { start_date?: string; end_date?: string; interval?: Interval } = {}) {
  const interval = o.interval ?? "month";
  const src = sql`select * from agent_net_worth_daily where true
    ${o.start_date ? sql`and date >= ${o.start_date}` : sql``}
    ${o.end_date ? sql`and date <= ${o.end_date}` : sql``}`;
  const series = await all(lastPerBucket(src, interval, "round(assets, 2) as assets, round(liabilities, 2) as liabilities, round(net_worth, 2) as net_worth"));
  return { interval, series };
}

/**
 * Net-worth change since `date`, counting only accounts that already had a snapshot then,
 * so linking a new account doesn't look like a gain. Newly added accounts are listed separately.
 */
async function netWorthChangeSince(date: string): Promise<{ change: number | null; accounts_added: string[] }> {
  const row = await first<{ change: number | null; added: string; known: number }>(sql`
    with base as (
      select a.name, a.net_worth_contribution as cur,
             (select h.net_worth_contribution from agent_balance_history h
              where h.account_id = a.account_id and h.date <= ${date} order by h.date desc limit 1) as past
      from agent_accounts a where not a.hidden and a.in_base_currency
    )
    select round(sum(cur - past) filter (where past is not null), 2) as change,
           json_group_array(name) filter (where past is null) as added,
           count(*) filter (where past is not null) as known
    from base`);
  const added = row?.added ? (JSON.parse(row.added) as string[]) : [];
  return { change: row && Number(row.known) > 0 ? r2(row.change) : null, accounts_added: added };
}

// ---------- investments ----------

export async function holdings(o: { group_by?: "position" | "security" | "account" | "security_type"; account_id?: string } = {}) {
  const filter = o.account_id ? sql`where account_id = ${o.account_id}` : sql``;
  const g = o.group_by ?? "position";
  const rows =
    g === "position"
      ? await all(sql`
          select as_of, account_id, account, institution, ticker, security, security_type, quantity,
                 round(price, 4) as price, round(value, 2) as value, round(cost_basis, 2) as cost_basis,
                 round(unrealized_gain, 2) as unrealized_gain
          from agent_holdings ${filter} order by value desc nulls last`)
      : await all(sql`
          select ${{ security: sql`coalesce(ticker, security)`, account: sql`account`, security_type: sql`coalesce(security_type, 'other')` }[g]} as key,
                 round(sum(value), 2) as value, round(sum(cost_basis), 2) as cost_basis,
                 round(sum(unrealized_gain), 2) as unrealized_gain, count(*) as positions
          from agent_holdings ${filter} group by 1 order by 2 desc nulls last`);
  const total = rows.reduce((t, r) => t + Number(r.value ?? 0), 0);
  const cost = rows.reduce((t, r) => t + Number(r.cost_basis ?? 0), 0);
  return {
    group_by: g,
    total_value: r2(total),
    total_cost_basis: r2(cost),
    unrealized_gain: r2(total - cost),
    rows: rows.map((r) => ({ ...(r as Record<string, unknown>), allocation_pct: total ? r2((Number(r.value ?? 0) / total) * 100) : null })) as (Record<string, unknown> & { allocation_pct: number | null })[],
  };
}

export async function portfolioHistory(o: { start_date?: string; end_date?: string; interval?: Interval; account_id?: string } = {}) {
  const interval = o.interval ?? "week";
  const src = sql`
    select date, sum(value) as value, sum(cost_basis) as cost_basis
    from agent_portfolio_value_daily
    where true
      ${o.account_id ? sql`and account_id = ${o.account_id}` : sql``}
      ${o.start_date ? sql`and date >= ${o.start_date}` : sql``}
      ${o.end_date ? sql`and date <= ${o.end_date}` : sql``}
    group by date`;
  const series = await all(lastPerBucket(src, interval, "round(value, 2) as value, round(cost_basis, 2) as cost_basis"));
  return { interval, series };
}

export async function investmentActivity(o: { start_date?: string; end_date?: string; type?: string; ticker?: string; account_id?: string; limit?: number } = {}) {
  const limit = Math.min(o.limit ?? 100, 500);
  const rows = await all(sql`
    select id, date, type, subtype, description, ticker, security, quantity, price, amount, fees, currency, account_id, account
    from agent_investment_transactions
    where true
      ${o.start_date ? sql`and date >= ${o.start_date}` : sql``}
      ${o.end_date ? sql`and date <= ${o.end_date}` : sql``}
      ${o.type ? sql`and (type like ${o.type} or subtype like ${o.type})` : sql``}
      ${o.ticker ? sql`and ticker like ${o.ticker}` : sql``}
      ${o.account_id ? sql`and account_id = ${o.account_id}` : sql``}
    order by date desc limit ${limit + 1}`);
  return { activity: rows.slice(0, limit), truncated: rows.length > limit };
}

/**
 * Dividends paid this household-local calendar year (base currency, visible accounts). Reinvestment legs are not counted
 * again. `total` is 0 when there is investment activity but no dividend this year, and null only when no visible account
 * has any investment transaction (unknown). `now` is for tests.
 */
export async function dividendIncome(o: { now?: Date } = {}) {
  const { timezone } = await prefs();
  const start = localYearStart(timezone, o.now);
  const isDiv = sql`lower(coalesce(subtype, '')) like '%dividend%' and lower(coalesce(subtype, '')) not like '%reinvest%'`;
  const row = await first<{ total: number | null; n: number }>(sql`
    select round(sum(case when date >= ${start} and ${isDiv} and (currency is null or currency = ${BASE_CURRENCY}) then amount_cents end) / 100.0, 2) as total,
           count(*) as n
    from fin_investment_transactions
    where ${accountInTotals("account_id")}`);
  return { start_date: start, total: row?.n ? Number(row.total ?? 0) : null };
}

// ---------- recurring ----------

const daysBeforeIso = (d: string, days: number) =>
  new Date(Date.parse(d + "T00:00:00Z") - days * 86400_000).toISOString().slice(0, 10);

export async function recurring(o: { direction?: "outflow" | "inflow"; active_only?: boolean } = {}) {
  const [{ today, daysAgo: isoDaysAgo }, rawStreams, invRows, inTotalsAccounts, ruleRows] = await Promise.all([
    dates(),
    all<RawRecurringStream>(sql`
      select r.id, r.direction, r.merchant, r.description, r.category, r.frequency,
             r.average_amount_cents / 100.0 as average_amount,
             r.last_amount_cents / 100.0 as last_amount,
             r.first_date, r.last_date, r.predicted_next_date, r.is_active, r.status,
             r.account_id, a.name as account, a.type as account_type,
             c.institution_name as institution, r.connection_id
      from fin_recurring_streams r
      left join fin_accounts a on a.id = r.account_id
      left join fin_connections c on c.id = r.connection_id
      where (r.account_id is null or ${accountInTotals("r.account_id")})`),
    all<{ account_name: string | null; institution_name: string | null }>(sql`
      select a.name as account_name,
             case when exists (
               select 1 from fin_accounts other where other.connection_id = c.id and other.type <> 'investment'
             ) then null else c.institution_name end as institution_name
      from fin_accounts a
      join fin_connections c on c.id = a.connection_id
      where a.type = 'investment' and c.status <> 'disconnected'`),
    all<{ id: string; name: string | null }>(sql`
      select id, name from fin_accounts
      where not hidden and coalesce(currency, ${BASE_CURRENCY}) = ${BASE_CURRENCY}`),
    all<{ match: string; action: string }>(sql`
      select match, action from fin_rules where enabled = 1 order by priority, created_at, id`),
  ]);

  if (o.direction === "inflow" && !rawStreams.length) return { streams: [], monthly_outflow: 0, monthly_inflow: 0 };

  const relevantStreams = o.active_only !== false ? rawStreams.filter((r) => isStreamActive(r, today)) : rawStreams;
  const lastDates = relevantStreams.map((r) => r.last_date).filter((d): d is string => !!d).sort();
  const minCutoff = isoDaysAgo(120);
  const maxCutoff = isoDaysAgo(400);
  const earliestNeeded = lastDates.length ? daysBeforeIso(lastDates[0], 7) : minCutoff;
  const cutoff = earliestNeeded < maxCutoff ? maxCutoff : earliestNeeded < minCutoff ? earliestNeeded : minCutoff;

  const accountNames = new Map(inTotalsAccounts.map((a) => [a.id, a.name]));
  const inTotalsIds = inTotalsAccounts.map((a) => a.id);
  const txRows = inTotalsIds.length
    ? await all<Omit<StreamTx, "account" | "in_totals">>(sql`
        select account_id, date, amount_cents / 100.0 as amount, merchant, description,
               coalesce(category_user, category_rule, category_provider, 'UNCATEGORIZED') as category,
               category_user, category_rule, category_provider, category_detailed, payment_channel, pending,
               coalesce(is_transfer_rule, is_transfer) as is_transfer, is_transfer_rule
        from fin_transactions
        where account_id in ${inList(inTotalsIds)}
          and date >= ${cutoff}
          and (currency is null or currency = ${BASE_CURRENCY})
        order by date desc`)
    : [];
  const recentTransactions: StreamTx[] = txRows.map((t) => ({
    ...t,
    account: accountNames.get(t.account_id) ?? null,
    in_totals: true,
  }));

  const rules: StreamRule[] = ruleRows.map((r) => ({
    match: JSON.parse(r.match) as RuleMatch,
    action: JSON.parse(r.action) as RuleAction,
  }));

  const investmentInstitutions = [
    ...new Set(invRows.flatMap((r) => [r.account_name, r.institution_name].filter((s): s is string => !!s?.trim()))),
  ];

  return processRecurringStreams(rawStreams, {
    today,
    direction: o.direction,
    activeOnly: o.active_only,
    investmentInstitutions,
    recentTransactions,
    rules,
  });
}

// ---------- overview ----------

export async function overview() {
  const { today, daysAgo: isoDaysAgo } = await dates();
  const monthStart = today.slice(0, 8) + "01";
  const lm = new Date(monthStart); lm.setUTCMonth(lm.getUTCMonth() - 1);
  const lastMonthStart = lm.toISOString().slice(0, 10);
  const sameDayLastMonth = new Date(lm.getTime() + (new Date(today).getTime() - new Date(monthStart).getTime())).toISOString().slice(0, 10);

  const [{ accounts, totals }, conns, nw30, nw365, mtd, lmtd, typical, topCats, upcoming, large, bounds] = await Promise.all([
    listAccounts(),
    connections(),
    netWorthChangeSince(isoDaysAgo(30)),
    netWorthChangeSince(isoDaysAgo(365)),
    spendingSummary({ start_date: monthStart, end_date: today, group_by: "month" }),
    spendingSummary({ start_date: lastMonthStart, end_date: sameDayLastMonth, group_by: "month" }),
    typicalMonth(today.slice(0, 7)),
    spendingSummary({ start_date: monthStart, end_date: today, group_by: "category", limit: 5 }),
    recurring({ direction: "outflow", active_only: true }).then((r) => {
      const end = isoDaysAgo(-14);
      return r.streams
        .filter((s) => s.predicted_next_date != null && s.predicted_next_date >= today && s.predicted_next_date <= end)
        .sort((a, b) => String(a.predicted_next_date).localeCompare(String(b.predicted_next_date)))
        .map((s) => ({
          merchant: s.merchant,
          average_amount: s.average_amount,
          predicted_next_date: s.predicted_next_date,
          frequency: s.frequency,
        }));
    }),
    all(sql`select date, merchant, amount, category, account from agent_transactions
        where date >= ${isoDaysAgo(7)} and amount < 0 and ${NOT_TRANSFER} and ${IN_TOTALS} order by amount asc limit 5`),
    all(sql`select (select min(date) from fin_balance_snapshots) as history_since,
               (select min(date) from fin_transactions) as transactions_since,
               (select max(date) from fin_transactions) as latest_transaction`),
  ]);

  const byType: Record<string, { count: number; balance: number }> = {};
  for (const a of accounts) {
    if (!a.in_base_currency) continue; // never sum across currencies (listed in net_worth.excluded_other_currency)
    const t = String(a.type);
    byType[t] ??= { count: 0, balance: 0 };
    byType[t].count++;
    byType[t].balance = r2(byType[t].balance + Number(a.current_balance ?? 0))!;
  }
  return {
    as_of: today,
    net_worth: {
      ...totals,
      change_30d: nw30.change,
      change_365d: nw365.change,
      // Accounts without history at the comparison date are excluded from the change figures.
      accounts_added_last_30d: nw30.accounts_added,
      accounts_added_last_365d: nw365.accounts_added,
    },
    accounts_by_type: byType,
    spending: {
      month_to_date: mtd.totals.spent ?? 0,
      last_month_same_period: lmtd.totals.spent ?? 0,
      avg_monthly_last_3: typical.average == null ? null : r2(typical.average),
      top_categories_this_month: topCats.groups
        .filter((g) => Number(g.spent) > 0)
        .map((g) => ({ category: g.key, spent: g.spent })),
    },
    upcoming_bills_14d: upcoming,
    largest_purchases_7d: large,
    data: {
      ...bounds[0],
      connections: conns.map((c) => ({ id: c.id, provider: c.provider, institution: c.institution_name, status: c.status, last_synced_at: c.last_synced_at, error: c.error })),
    },
  };
}

// ---------- dashboard helpers ----------

/** Spending per calendar month (`ym` -> positive total) over [start, end], transfers and out-of-scope accounts excluded. */
async function monthlySpent(start: string, end: string) {
  const rows = await all<{ m: string; spent: number }>(sql`
    select substr(date, 1, 7) as m, sum(case when amount < 0 then -amount else 0 end) as spent
    from ${TX_FLAT}
    where date between ${start} and ${end} and ${NOT_TRANSFER} and ${IN_TOTALS}
    group by 1`);
  return new Map(rows.map((r) => [String(r.m), Number(r.spent ?? 0)]));
}

/** The first calendar month (YYYY-MM) with any spending, or null: the stepper on Spending stops here. */
export async function earliestSpendingMonth(): Promise<string | null> {
  const rows = await all<{ m: string | null }>(sql`
    select min(substr(date, 1, 7)) as m from ${TX_FLAT}
    where amount < 0 and ${NOT_TRANSFER} and ${IN_TOTALS}`);
  return rows[0]?.m ? String(rows[0].m) : null;
}

/**
 * The typical month before `anchorYm` (default: the household's current month): the mean of the previous three
 * calendar months that have any spending (at least one), via pickTypical, the one definition shared with spendingPace.
 */
export async function typicalMonth(anchorYm?: string) {
  const ym = anchorYm ?? (await dates()).today.slice(0, 7);
  const w = pickTypical(new Map(), ym);
  return pickTypical(await monthlySpent(w.windowStart, w.windowEnd), ym);
}

/**
 * Spending per category over the typical window before `anchorYm`, summed across the window (divide by the typical
 * month count for a per-month figure). `upto` keeps only days 1..`uptoDay` of each month, so a month in progress is
 * held to the same days as its typical curve; `window` is the uncapped sum, so a category that has spending
 * somewhere in the window (but none yet by day N) is not "New". One query.
 */
export async function typicalByCategory(anchorYm: string, uptoDay?: number | null) {
  const w = pickTypical(new Map(), anchorYm);
  const cap = uptoDay ? sql`cast(substr(date, 9, 2) as integer) <= ${uptoDay}` : sql`1`;
  const rows = await all<{ k: string; spent: number; upto: number }>(sql`
    select category as k, sum(case when amount < 0 then -amount else 0 end) as spent,
           sum(case when amount < 0 and ${cap} then -amount else 0 end) as upto
    from ${TX_FLAT}
    where date between ${w.windowStart} and ${w.windowEnd} and ${NOT_TRANSFER} and ${IN_TOTALS}
    group by 1`);
  return {
    upto: new Map(rows.map((r) => [String(r.k), Number(r.upto ?? 0)])),
    window: new Map(rows.map((r) => [String(r.k), Number(r.spent ?? 0)])),
  };
}

/**
 * Cumulative spending by day of month: the month so far (or the whole of a finished month, with `anchorYm`) against
 * the typical month (see typicalMonth): the mean cumulative spend by day over the previous three calendar months
 * that have spending. At month end, typical equals overview.spending.avg_monthly_last_3.
 */
export async function spendingPace(anchorYm?: string) {
  const { today } = await dates();
  const curYm = today.slice(0, 7);
  const cur = anchorYm ?? curYm;
  const isCurrent = cur === curYm;
  const day = isCurrent ? Number(today.slice(8, 10)) : daysInMonth(cur);
  const w = pickTypical(new Map(), cur);
  const rows = await all<{ m: string; d: number; spent: number }>(sql`
    select substr(date, 1, 7) as m, cast(substr(date, 9, 2) as integer) as d,
           sum(case when amount < 0 then -amount else 0 end) as spent
    from ${TX_FLAT}
    where date >= ${w.windowStart} and date <= ${isCurrent ? today : `${cur}-${String(daysInMonth(cur)).padStart(2, "0")}`} and ${NOT_TRANSFER} and ${IN_TOTALS}
    group by 1, 2`);
  const daily = new Map<string, Map<number, number>>();
  const totals = new Map<string, number>();
  for (const r of rows) {
    if (!daily.has(r.m)) daily.set(r.m, new Map());
    daily.get(r.m)!.set(Number(r.d), Number(r.spent));
    totals.set(r.m, (totals.get(r.m) ?? 0) + Number(r.spent));
  }
  const typical = pickTypical(totals, cur);
  const cumulative = (m: string) => {
    let t = 0;
    return Array.from({ length: 31 }, (_, i) => (t += daily.get(m)?.get(i + 1) ?? 0));
  };
  const typCum = typical.months.map(cumulative);
  const curCum = cumulative(cur);
  return {
    today, day, ym: cur, isCurrent,
    hasTypical: typical.count >= 1,
    typicalCount: typical.count,
    typicalMonths: typical.months,
    typicalAverage: typical.average == null ? null : r2(typical.average),
    current: curCum.map((v, i) => ({ d: i + 1, value: r2(v)! })).filter((r) => r.d <= day),
    typical: Array.from({ length: 31 }, (_, i) => ({ d: i + 1, value: typCum.length ? r2(typCum.reduce((t, c) => t + c[i], 0) / typCum.length)! : 0 })),
  };
}

/** Daily balance per account type for sparklines/deltas over the last `days`. */
export async function typeSeries(days = 30) {
  const { daysAgo } = await dates();
  const rows = await all(sql`
    select b.date, b.type, sum(b.current) as total from agent_balance_history b
    join agent_accounts a on a.account_id = b.account_id
    where b.date >= ${daysAgo(days)} and not a.hidden and a.in_base_currency
    group by 1, 2 order by 1`);
  const out: Record<string, { date: string; value: number }[]> = {};
  for (const r of rows) (out[String(r.type)] ??= []).push({ date: String(r.date), value: Number(r.total) });
  return out;
}

export async function incomeThisMonth() {
  const { today } = await dates();
  const r = await first(sql`
    select round(coalesce(sum(amount), 0), 2) as income from ${TX_FLAT}
    where date >= ${today.slice(0, 8) + "01"} and amount > 0 and ${NOT_TRANSFER} and ${IN_TOTALS}`);
  return Number(r?.income ?? 0);
}

export async function localToday() {
  return (await dates()).today;
}
