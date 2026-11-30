// Shared read layer over the agent.* views. Used by both the dashboard and the MCP tools,
// so humans and agents always see the same numbers.
import { db } from "./db";
import { localDate, prefs } from "./settings";

const r2 = (n: unknown) => (n == null ? null : Math.round(Number(n) * 100) / 100);
/** Household-local dates (timezone from settings). */
async function dates() {
  const { timezone } = await prefs();
  return { today: localDate(timezone), daysAgo: (n: number) => localDate(timezone, -n) };
}

/** Transfers between your own accounts and credit-card payments are not spending (providers/rules set is_transfer). */
const NOT_TRANSFER = (sql: ReturnType<typeof db>) => sql`not is_transfer`;

export type Interval = "day" | "week" | "month";

// ---------- accounts ----------

export async function listAccounts(opts: { includeHidden?: boolean } = {}) {
  const sql = db();
  const accounts = await sql`
    select account_id, institution, name, mask, type, subtype, current_balance, available_balance,
           credit_limit, currency, net_worth_contribution, hidden, in_base_currency, connection_id, provider,
           connection_status, last_synced_at
    from agent.accounts
    where ${opts.includeHidden ? sql`true` : sql`not hidden`}
    order by institution, type, name`;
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
  return db()`
    select c.id, c.provider, c.institution_name, c.status, c.error, c.last_synced_at, c.created_at,
           count(a.id)::int as accounts
    from fin.connections c left join fin.accounts a on a.connection_id = c.id
    group by c.id order by c.created_at`;
}

// ---------- transactions ----------

export type TxFilters = {
  start_date?: string; end_date?: string; account_id?: string; category?: string;
  merchant?: string; text?: string; min_amount?: number; max_amount?: number;
  direction?: "in" | "out"; include_pending?: boolean; exclude_transfers?: boolean;
  sort?: "date_desc" | "date_asc" | "amount_asc" | "amount_desc"; limit?: number; offset?: number;
};

function txWhere(sql: ReturnType<typeof db>, f: TxFilters) {
  const like = (s: string) => `%${s.replace(/[%_\\]/g, (c) => "\\" + c)}%`;
  return sql`
    true
    ${f.start_date ? sql`and date >= ${f.start_date}` : sql``}
    ${f.end_date ? sql`and date <= ${f.end_date}` : sql``}
    ${f.account_id ? sql`and account_id = ${f.account_id}` : sql``}
    ${f.category ? sql`and (category ilike ${f.category} or category_detailed ilike ${f.category})` : sql``}
    ${f.merchant ? sql`and merchant ilike ${like(f.merchant)}` : sql``}
    ${f.text ? sql`and (merchant ilike ${like(f.text)} or description ilike ${like(f.text)} or category_detailed ilike ${like(f.text)})` : sql``}
    ${f.min_amount != null ? sql`and amount >= ${f.min_amount}` : sql``}
    ${f.max_amount != null ? sql`and amount <= ${f.max_amount}` : sql``}
    ${f.direction === "out" ? sql`and amount < 0` : f.direction === "in" ? sql`and amount > 0` : sql``}
    ${f.include_pending === false ? sql`and not pending` : sql``}
    ${f.exclude_transfers ? sql`and not is_transfer` : sql``}`;
}

export async function searchTransactions(f: TxFilters) {
  const sql = db();
  const limit = Math.min(Math.max(f.limit ?? 50, 1), 500);
  const offset = Math.max(f.offset ?? 0, 0);
  const order = {
    date_desc: sql`date desc, id`, date_asc: sql`date asc, id`,
    amount_asc: sql`amount asc, date desc`, amount_desc: sql`amount desc, date desc`,
  }[f.sort ?? "date_desc"];
  const rows = await sql`
    select id, date, amount, currency, merchant, description, logo_url, category, category_detailed, is_transfer, pending,
           payment_channel, note, account_id, account, account_mask, institution
    from agent.transactions
    where ${txWhere(sql, f)}
    order by ${order}
    limit ${limit + 1} offset ${offset}`;
  return { transactions: rows.slice(0, limit), truncated: rows.length > limit, next_offset: rows.length > limit ? offset + limit : null };
}

/** Count and net total of the filtered set (Transactions page header). */
export async function transactionTotals(f: TxFilters) {
  const sql = db();
  const [r] = await sql`select count(*)::int as n, round(coalesce(sum(amount), 0), 2) as net from agent.transactions where ${txWhere(sql, f)}`;
  return { count: Number(r.n), net: Number(r.net) };
}

export const GROUP_BY = ["category", "category_detailed", "merchant", "month", "week", "account"] as const;
export type GroupBy = (typeof GROUP_BY)[number];

/** Totals per group. `spent` and `received` are positive magnitudes; `net` is signed (negative = net outflow). */
export async function spendingSummary(o: {
  start_date: string; end_date: string; group_by: GroupBy; exclude_transfers?: boolean;
  include_pending?: boolean; account_id?: string; limit?: number;
}) {
  const sql = db();
  const key = {
    category: sql`category`,
    category_detailed: sql`coalesce(category_detailed, 'UNCATEGORIZED')`,
    merchant: sql`coalesce(merchant, 'Unknown')`,
    month: sql`to_char(date_trunc('month', date), 'YYYY-MM')`,
    week: sql`to_char(date_trunc('week', date), 'YYYY-MM-DD')`,
    account: sql`account`,
  }[o.group_by];
  const timeGroup = o.group_by === "month" || o.group_by === "week";
  const where = (start: string, end: string) => sql`
    date between ${start} and ${end}
    ${o.exclude_transfers !== false ? sql`and ${NOT_TRANSFER(sql)}` : sql``}
    ${o.include_pending === false ? sql`and not pending` : sql``}
    ${o.account_id ? sql`and account_id = ${o.account_id}` : sql``}`;
  const limit = Math.min(o.limit ?? 50, 500);
  const groups = await sql`
    select ${key} as key,
           round(sum(case when amount < 0 then -amount else 0 end), 2) as spent,
           round(sum(case when amount > 0 then amount else 0 end), 2) as received,
           round(sum(amount), 2) as net,
           count(*)::int as transactions
    from agent.transactions where ${where(o.start_date, o.end_date)}
    group by 1
    order by ${timeGroup ? sql`1 asc` : sql`2 desc`}
    limit ${limit}`;
  const [tot] = await sql`
    select round(sum(case when amount < 0 then -amount else 0 end), 2) as spent,
           round(sum(case when amount > 0 then amount else 0 end), 2) as received,
           round(sum(amount), 2) as net, count(*)::int as transactions
    from agent.transactions where ${where(o.start_date, o.end_date)}`;
  return { start_date: o.start_date, end_date: o.end_date, group_by: o.group_by, totals: tot, groups };
}

/** Same summary for the immediately preceding period of equal length, keyed for comparison. */
export async function previousPeriod(o: Parameters<typeof spendingSummary>[0]) {
  const s = new Date(o.start_date), e = new Date(o.end_date);
  const days = Math.round((e.getTime() - s.getTime()) / 86400_000) + 1;
  const pe = new Date(s.getTime() - 86400_000), ps = new Date(pe.getTime() - (days - 1) * 86400_000);
  return spendingSummary({ ...o, start_date: ps.toISOString().slice(0, 10), end_date: pe.toISOString().slice(0, 10) });
}

// ---------- net worth & history ----------

export async function netWorthSeries(o: { start_date?: string; end_date?: string; interval?: Interval } = {}) {
  const sql = db();
  const interval = o.interval ?? "month";
  // Last observation in each period.
  const series = await sql`
    select distinct on (bucket) date, round(assets, 2) as assets,
           round(liabilities, 2) as liabilities, round(net_worth, 2) as net_worth
    from (select *, date_trunc(${interval}, date) as bucket from agent.net_worth_daily
          where true
            ${o.start_date ? sql`and date >= ${o.start_date}` : sql``}
            ${o.end_date ? sql`and date <= ${o.end_date}` : sql``}) t
    order by bucket, date desc`;
  return { interval, series };
}

/**
 * Net-worth change since `date`, counting only accounts that already had a snapshot then,
 * so linking a new account doesn't look like a gain. Newly added accounts are listed separately.
 */
async function netWorthChangeSince(date: string): Promise<{ change: number | null; accounts_added: string[] }> {
  const [row] = await db()`
    with base as (
      select a.name, a.net_worth_contribution as cur,
             (select fin.signed_balance(a.type, s.current) from fin.balance_snapshots s
              where s.account_id = a.account_id and s.date <= ${date} order by s.date desc limit 1) as past
      from agent.accounts a where not a.hidden and a.in_base_currency
    )
    select round(sum(cur - past) filter (where past is not null), 2) as change,
           coalesce(array_agg(name) filter (where past is null), '{}') as added,
           count(*) filter (where past is not null)::int as known
    from base`;
  return { change: row && row.known > 0 ? r2(row.change) : null, accounts_added: (row?.added as string[]) ?? [] };
}

// ---------- investments ----------

export async function holdings(o: { group_by?: "position" | "security" | "account" | "security_type"; account_id?: string } = {}) {
  const sql = db();
  const filter = o.account_id ? sql`where account_id = ${o.account_id}` : sql``;
  const g = o.group_by ?? "position";
  const rows =
    g === "position"
      ? await sql`
          select as_of, account_id, account, institution, ticker, security, security_type, quantity,
                 round(price, 4) as price, round(value, 2) as value, round(cost_basis, 2) as cost_basis,
                 round(unrealized_gain, 2) as unrealized_gain
          from agent.holdings ${filter} order by value desc nulls last`
      : await sql`
          select ${{ security: sql`coalesce(ticker, security)`, account: sql`account`, security_type: sql`coalesce(security_type, 'other')` }[g]} as key,
                 round(sum(value), 2) as value, round(sum(cost_basis), 2) as cost_basis,
                 round(sum(unrealized_gain), 2) as unrealized_gain, count(*)::int as positions
          from agent.holdings ${filter} group by 1 order by 2 desc nulls last`;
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
  const sql = db();
  const interval = o.interval ?? "week";
  const series = await sql`
    with daily as (
      select date, sum(value) as value, sum(cost_basis) as cost_basis
      from agent.portfolio_value_daily
      where true
        ${o.account_id ? sql`and account_id = ${o.account_id}` : sql``}
        ${o.start_date ? sql`and date >= ${o.start_date}` : sql``}
        ${o.end_date ? sql`and date <= ${o.end_date}` : sql``}
      group by date
    )
    select distinct on (bucket) date, round(value, 2) as value, round(cost_basis, 2) as cost_basis
    from (select *, date_trunc(${interval}, date) as bucket from daily) t
    order by bucket, date desc`;
  return { interval, series };
}

export async function investmentActivity(o: { start_date?: string; end_date?: string; type?: string; ticker?: string; account_id?: string; limit?: number } = {}) {
  const sql = db();
  const limit = Math.min(o.limit ?? 100, 500);
  const rows = await sql`
    select id, date, type, subtype, description, ticker, security, quantity, price, amount, fees, currency, account_id, account
    from agent.investment_transactions
    where true
      ${o.start_date ? sql`and date >= ${o.start_date}` : sql``}
      ${o.end_date ? sql`and date <= ${o.end_date}` : sql``}
      ${o.type ? sql`and (type ilike ${o.type} or subtype ilike ${o.type})` : sql``}
      ${o.ticker ? sql`and ticker ilike ${o.ticker}` : sql``}
      ${o.account_id ? sql`and account_id = ${o.account_id}` : sql``}
    order by date desc limit ${limit + 1}`;
  return { activity: rows.slice(0, limit), truncated: rows.length > limit };
}

// ---------- recurring ----------

const PER_MONTH: Record<string, number> = { WEEKLY: 52 / 12, BIWEEKLY: 26 / 12, SEMI_MONTHLY: 2, MONTHLY: 1, ANNUALLY: 1 / 12 };

export async function recurring(o: { direction?: "outflow" | "inflow"; active_only?: boolean } = {}) {
  const sql = db();
  const rows = await sql`
    select id, direction, merchant, description, category, frequency, average_amount, last_amount,
           last_date, predicted_next_date, is_active, status, account
    from agent.recurring
    where true
      ${o.direction ? sql`and direction = ${o.direction}` : sql``}
      ${o.active_only !== false ? sql`and is_active` : sql``}
    order by abs(average_amount) desc nulls last`;
  const withMonthly: Record<string, unknown>[] = rows.map((r) => ({ ...r, monthly_equivalent: r2(Number(r.average_amount ?? 0) * (PER_MONTH[String(r.frequency)] ?? 0)) }));
  const sum = (d: string) => r2(withMonthly.filter((r) => r.direction === d).reduce((t, r) => t + Number(r.monthly_equivalent), 0));
  return { streams: withMonthly, monthly_outflow: sum("outflow"), monthly_inflow: sum("inflow") };
}

// ---------- overview ----------

export async function overview() {
  const sql = db();
  const { today, daysAgo: isoDaysAgo } = await dates();
  const monthStart = today.slice(0, 8) + "01";
  const lm = new Date(monthStart); lm.setUTCMonth(lm.getUTCMonth() - 1);
  const lastMonthStart = lm.toISOString().slice(0, 10);
  const sameDayLastMonth = new Date(lm.getTime() + (new Date(today).getTime() - new Date(monthStart).getTime())).toISOString().slice(0, 10);
  const threeMonthsAgo = new Date(monthStart); threeMonthsAgo.setUTCMonth(threeMonthsAgo.getUTCMonth() - 3);

  const [{ accounts, totals }, conns, nw30, nw365, mtd, lmtd, avg3, topCats, upcoming, large, bounds] = await Promise.all([
    listAccounts(),
    connections(),
    netWorthChangeSince(isoDaysAgo(30)),
    netWorthChangeSince(isoDaysAgo(365)),
    spendingSummary({ start_date: monthStart, end_date: today, group_by: "month" }),
    spendingSummary({ start_date: lastMonthStart, end_date: sameDayLastMonth, group_by: "month" }),
    sql`select round(avg(spent), 2) as avg_spent from (
          select date_trunc('month', date) m, sum(case when amount < 0 then -amount else 0 end) spent
          from agent.transactions
          where date >= ${threeMonthsAgo.toISOString().slice(0, 10)} and date < ${monthStart} and ${NOT_TRANSFER(sql)}
          group by 1) t`,
    spendingSummary({ start_date: monthStart, end_date: today, group_by: "category", limit: 5 }),
    sql`select merchant, average_amount, predicted_next_date, frequency from agent.recurring
        where is_active and direction = 'outflow' and predicted_next_date between ${today} and ${isoDaysAgo(-14)}
        order by predicted_next_date`,
    sql`select date, merchant, amount, category, account from agent.transactions
        where date >= ${isoDaysAgo(7)} and amount < 0 and ${NOT_TRANSFER(sql)} order by amount asc limit 5`,
    sql`select (select min(date) from fin.balance_snapshots) as history_since,
               (select min(date) from fin.transactions) as transactions_since,
               (select max(date) from fin.transactions) as latest_transaction`,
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
      avg_monthly_last_3: avg3[0]?.avg_spent ?? null,
      top_categories_this_month: topCats.groups.map((g) => ({ category: g.key, spent: g.spent })),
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

/**
 * Cumulative spending by day of month: this month vs "typical" = mean cumulative spend by day-of-month
 * over the last three full months. At month end, typical equals overview.spending.avg_monthly_last_3.
 */
export async function spendingPace() {
  const sql = db();
  const { today } = await dates();
  const monthStart = today.slice(0, 8) + "01";
  const rows = await sql`
    with months as (
      select generate_series(date_trunc('month', ${monthStart}::date) - interval '3 months',
                             date_trunc('month', ${monthStart}::date), interval '1 month')::date as m
    ),
    daily as (
      select date_trunc('month', date)::date as m, extract(day from date)::int as d,
             sum(case when amount < 0 then -amount else 0 end) as spent
      from agent.transactions
      where date >= (select min(m) from months) and date <= ${today} and not is_transfer
      group by 1, 2
    ),
    grid as (select m, d from months cross join generate_series(1, 31) d),
    cum as (
      select g.m, g.d, sum(coalesce(dl.spent, 0)) over (partition by g.m order by g.d) as total
      from grid g left join daily dl on dl.m = g.m and dl.d = g.d
    )
    select d,
           round(avg(total) filter (where m < ${monthStart}::date), 2) as typical,
           round(max(total) filter (where m = ${monthStart}::date), 2) as current,
           count(distinct m) filter (where m < ${monthStart}::date and exists (select 1 from daily x where x.m = cum.m)) as months
    from cum group by d order by d`;
  const day = Number(today.slice(8, 10));
  const fullMonths = Number(rows[0]?.months ?? 0);
  return {
    today, day,
    hasTypical: fullMonths >= 1,
    current: rows.filter((r) => Number(r.d) <= day).map((r) => ({ d: Number(r.d), value: Number(r.current) })),
    typical: rows.map((r) => ({ d: Number(r.d), value: Number(r.typical) })),
  };
}

/** Daily balance per account type for sparklines/deltas over the last `days`. */
export async function typeSeries(days = 30) {
  const sql = db();
  const { daysAgo } = await dates();
  const rows = await sql`
    select b.date, b.type, sum(b.current) as total from agent.balance_history b
    join agent.accounts a using (account_id)
    where b.date >= ${daysAgo(days)} and not a.hidden and a.in_base_currency
    group by 1, 2 order by 1`;
  const out: Record<string, { date: string; value: number }[]> = {};
  for (const r of rows) (out[String(r.type)] ??= []).push({ date: String(r.date), value: Number(r.total) });
  return out;
}

export async function incomeThisMonth() {
  const { today } = await dates();
  const [r] = await db()`
    select round(coalesce(sum(amount), 0), 2) as income from agent.transactions
    where date >= ${today.slice(0, 8) + "01"} and amount > 0 and not is_transfer`;
  return Number(r.income);
}

export async function localToday() {
  return (await dates()).today;
}
