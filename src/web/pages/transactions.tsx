import type { C } from "../ctx";
import * as q from "@/lib/queries";
import { prefs } from "@/lib/settings";
import { categoryLookup, listCategories } from "@/lib/categories";
import { dayHeader, mask, plainDate } from "@/lib/format";
import { Amount, CategoryChip, EmptyState, Money, PageHead } from "../../ui/ui";
import { IconDown, IconUp, IconX } from "../../ui/icons";

const PAGE = 50;
export type TxQueryParams = { q?: string; range?: string; from?: string; to?: string; account?: string; category?: string; dir?: string; sort?: string; page?: string };
const RANGES: Record<string, string> = { "30d": "Last 30 days", "90d": "Last 90 days", month: "This month", lastmonth: "Last month", year: "This year", "12m": "Last 12 months", all: "All time" };

export type ActiveFilterPill = { key: string; label: string; href: string };

export function txQueryHref(sp: TxQueryParams, patch: Partial<TxQueryParams>): string {
  const p = new URLSearchParams(
    Object.entries({ ...sp, ...patch }).filter(([, v]) => v !== undefined && v !== "") as [string, string][],
  );
  const qs = p.toString();
  return qs ? `/transactions?${qs}` : "/transactions";
}

export function showingRange(page: number, pageSize: number, rowCount: number, totalCount: number): string {
  const from = rowCount === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = rowCount === 0 ? 0 : (page - 1) * pageSize + rowCount;
  return `Showing ${from.toLocaleString("en-US")} to ${to.toLocaleString("en-US")} of ${totalCount.toLocaleString("en-US")}`;
}

export function netCountLabel(count: number): string {
  return `Net of ${count.toLocaleString("en-US")} ${count === 1 ? "transaction" : "transactions"}`;
}

export function buildFilterPills(
  sp: TxQueryParams,
  opts: {
    range: string;
    accountLabel?: (id: string) => string;
    categoryLabel?: (key: string) => string;
  },
): ActiveFilterPill[] {
  const pills: ActiveFilterPill[] = [];
  if (sp.q) {
    pills.push({ key: "q", label: `“${sp.q}”`, href: txQueryHref(sp, { q: undefined, page: undefined }) });
  }
  if (opts.range !== "all") {
    const label = opts.range === "custom"
      ? `${plainDate(sp.from ?? null)} – ${plainDate(sp.to ?? null)}`
      : (RANGES[opts.range] ?? opts.range);
    pills.push({
      key: "range",
      label,
      href: txQueryHref(sp, { range: undefined, from: undefined, to: undefined, page: undefined }),
    });
  }
  if (sp.account) {
    pills.push({
      key: "account",
      label: opts.accountLabel ? opts.accountLabel(sp.account) : sp.account,
      href: txQueryHref(sp, { account: undefined, page: undefined }),
    });
  }
  if (sp.category) {
    pills.push({
      key: "category",
      label: opts.categoryLabel ? opts.categoryLabel(sp.category) : sp.category,
      href: txQueryHref(sp, { category: undefined, page: undefined }),
    });
  }
  if (sp.dir === "in" || sp.dir === "out") {
    pills.push({
      key: "dir",
      label: sp.dir === "in" ? "Money in" : "Money out",
      href: txQueryHref(sp, { dir: undefined, page: undefined }),
    });
  }
  return pills;
}

function rangeDates(range: string, today: string): { from?: string; to?: string } {
  const d = (n: number) => new Date(new Date(today + "T00:00:00Z").getTime() - n * 86400_000).toISOString().slice(0, 10);
  const y = today.slice(0, 4), m = today.slice(0, 7);
  switch (range) {
    case "30d": return { from: d(29) };
    case "90d": return { from: d(89) };
    case "month": return { from: `${m}-01` };
    case "lastmonth": {
      const s = new Date(`${m}-01T00:00:00Z`); s.setUTCMonth(s.getUTCMonth() - 1);
      return { from: s.toISOString().slice(0, 10), to: d(Number(today.slice(8, 10))) };
    }
    case "year": return { from: `${y}-01-01` };
    case "12m": return { from: d(364) };
    default: return {};
  }
}

export async function TransactionsPage(c: C) {
  const sp = c.req.query() as TxQueryParams;
  const { baseCurrency: cur } = await prefs();
  const today = await q.localToday();
  const range = sp.range ?? (sp.from || sp.to ? "custom" : "all");
  const dates = range === "custom" ? { from: sp.from, to: sp.to } : rangeDates(range, today);
  const page = Math.max(1, Number(sp.page) || 1);
  const sort = (["date_desc", "date_asc", "amount_asc", "amount_desc"].includes(sp.sort ?? "") ? sp.sort : "date_desc") as q.TxFilters["sort"];
  const filters: q.TxFilters = {
    text: sp.q || undefined, start_date: dates.from, end_date: dates.to, account_id: sp.account || undefined,
    category: sp.category || undefined, direction: sp.dir === "in" || sp.dir === "out" ? sp.dir : undefined,
  };
  const [{ accounts }, conns, list, totals, categories] = await Promise.all([
    q.listAccounts({ includeHidden: true }), q.connections(),
    q.searchTransactions({ ...filters, sort, limit: PAGE, offset: (page - 1) * PAGE }), q.transactionTotals(filters),
    listCategories(),
  ]);

  if (!conns.length) {
    return (
      <>
        <PageHead title="Transactions" />
        <EmptyState title="No transactions yet" body="Connect a bank or card and your recent transactions will appear here." action={<a className="btn btn-primary" href="/setup">Connect account</a>} />
      </>
    );
  }

  const catLookup = categoryLookup(categories);
  const accountById = new Map(accounts.map((a) => [String(a.account_id), `${String(a.name)} ${mask(a.mask as string)}`.trim()]));
  const pills = buildFilterPills(sp, {
    range,
    accountLabel: (id) => accountById.get(id) ?? id,
    categoryLabel: (k) => catLookup.label(k),
  });
  const qs = (patch: Partial<TxQueryParams>) => txQueryHref(sp, patch);
  const sortLink = (col: "date" | "amount") => {
    const curSort = sort!.startsWith(col) ? sort : null;
    const next = curSort === `${col}_desc` ? `${col}_asc` : `${col}_desc`;
    return {
      href: qs({ sort: next, page: undefined }),
      aria: (curSort ? (curSort.endsWith("desc") ? "descending" : "ascending") : undefined) as "descending" | "ascending" | undefined,
      icon: curSort ? (curSort.endsWith("desc") ? <IconDown /> : <IconUp />) : null,
    };
  };
  const ds = sortLink("date"), as = sortLink("amount");

  const rows = list.transactions;
  const byDate = sort === "date_desc" || sort === "date_asc";
  const byDay = new Map<string, typeof rows>();
  if (byDate) {
    for (const t of rows) {
      const d = String(t.date);
      byDay.set(d, [...(byDay.get(d) ?? []), t]);
    }
  }

  const amt = (t: (typeof rows)[number]) => (
    <Money
      value={Number(t.amount)}
      currency={String(t.currency ?? cur)}
      base={cur}
      kind={t.is_transfer ? "transfer" : undefined}
    />
  );

  const renderDesktopRow = (t: (typeof rows)[number]) => (
    <tr key={String(t.id)} className={t.pending ? "tx is-pending" : "tx"}>
      <td className="d num"><time dateTime={String(t.date)}>{plainDate(String(t.date), { today })}</time></td>
      <td className="de" title={String(t.description ?? "")}>
        <span className="tx-merchant">
          <b>{String(t.merchant)}</b>
          {t.pending ? <span className="badge badge-outline">Pending</span> : null}
        </span>
        <small>{String(t.account)} <span className="mask">{mask(t.account_mask as string)}</span></small>
      </td>
      <td className="ca"><CategoryChip category={t.category as string} lookup={catLookup} /></td>
      <td className="am r">{amt(t)}</td>
    </tr>
  );

  const renderPhoneRow = (t: (typeof rows)[number], showDate: boolean) => (
    <li key={String(t.id)} className={t.pending ? "tx is-pending" : "tx"}>
      <div style={{ minWidth: 0 }}>
        <div className="t">
          <span className="tx-merchant">
            <span>{String(t.merchant)}</span>
            {t.pending ? <span className="badge badge-outline">Pending</span> : null}
          </span>
        </div>
        <div className="s">
          <CategoryChip category={t.category as string} lookup={catLookup} />
          {showDate ? <span>· {plainDate(String(t.date), { today })}</span> : null}
          <span>· {String(t.account)} {mask(t.account_mask as string)}</span>
        </div>
      </div>
      <span className="amt">{amt(t)}</span>
    </li>
  );

  return (
    <>
      <PageHead
        eyebrow={`${totals.count.toLocaleString("en-US")} transactions`}
        title="Transactions"
        actions={
          <>
            <a className="btn btn-secondary" href="/settings/import">Import CSV</a>
            <a className="btn btn-quiet" href="/settings#rules">Rules</a>
          </>
        }
      />

      <form method="get" className="filterbar filt">
        <input className="in input-search" type="search" name="q" value={sp.q} placeholder="Search merchant, note or amount" aria-label="Search" />
        <span className="f-sep only-desktop" aria-hidden="true" />
        <select className={`f-ctl${range !== "all" ? " is-active" : ""}`} name="range" aria-label="Date range">
          {Object.entries(RANGES).map(([k, v]) => <option key={k} value={k} selected={k === range}>{v}</option>)}
          {range === "custom" ? <option value="custom" selected>{plainDate(sp.from ?? null)} – {plainDate(sp.to ?? null)}</option> : null}
        </select>
        <span className="f-sep only-desktop" aria-hidden="true" />
        <select className={`f-ctl${sp.account ? " is-active" : ""}`} name="account" aria-label="Account">
          <option value="" selected={!sp.account}>All accounts</option>
          {accounts.map((a) => <option key={String(a.account_id)} value={String(a.account_id)} selected={sp.account === String(a.account_id)}>{String(a.name)} {mask(a.mask as string)}</option>)}
        </select>
        <span className="f-sep only-desktop" aria-hidden="true" />
        <select className={`f-ctl${sp.category ? " is-active" : ""}`} name="category" aria-label="Category">
          <option value="" selected={!sp.category}>All categories</option>
          {categories.map((cat) => <option key={cat.key} value={cat.key} selected={sp.category === cat.key}>{cat.label}</option>)}
        </select>
        <span className="f-sep only-desktop" aria-hidden="true" />
        <select className={`f-ctl${sp.dir ? " is-active" : ""}`} name="dir" aria-label="Direction">
          <option value="" selected={!sp.dir}>Money in and out</option>
          <option value="out" selected={sp.dir === "out"}>Money out</option>
          <option value="in" selected={sp.dir === "in"}>Money in</option>
        </select>
        {range === "custom" && sp.from ? <input type="hidden" name="from" value={sp.from} /> : null}
        {range === "custom" && sp.to ? <input type="hidden" name="to" value={sp.to} /> : null}
        {sort !== "date_desc" ? <input type="hidden" name="sort" value={sort} /> : null}
        <noscript><button className="btn btn-secondary">Apply</button></noscript>
        {pills.length ? (
          <div className="f-pills">
            {pills.map((p) => (
              <a key={p.key} className="f-on" href={p.href} aria-label={`Remove filter: ${p.label}`}>
                <span>{p.label}</span>
                <IconX />
              </a>
            ))}
            <a className="btn-quiet f-clear" href="/transactions">Clear filters</a>
          </div>
        ) : null}
      </form>

      {!rows.length ? (
        <EmptyState title="No transactions match these filters" action={<a className="btn btn-secondary" href="/transactions">Clear filters</a>} />
      ) : (
        <>
          <div className="lab tbl-l">Ledger</div>
          <div className="only-desktop">
            <table className="ledger">
              <thead>
                <tr>
                  <th scope="col" className="c-date" aria-sort={ds.aria}><a href={ds.href}>Date{ds.icon}</a></th>
                  <th scope="col">Description</th>
                  <th scope="col" className="c-cat">Category</th>
                  <th scope="col" className="c-amt r" aria-sort={as.aria}><a href={as.href}>Amount{as.icon}</a></th>
                </tr>
              </thead>
              <tbody>
                {byDate
                  ? [...byDay.entries()].flatMap(([d, ts]) => [
                      <tr key={`day-${d}`} className="dayh">
                        <td colSpan={4}><span className="lab">{dayHeader(d, today)}</span></td>
                      </tr>,
                      ...ts.map(renderDesktopRow),
                    ])
                  : rows.map(renderDesktopRow)}
              </tbody>
            </table>
          </div>

          <div className="only-phone">
            {byDate ? (
              [...byDay.entries()].map(([d, ts]) => (
                <div key={`pday-${d}`}>
                  <div className="dayp"><span className="lab">{dayHeader(d, today)}</span></div>
                  <ul className="txl">{ts.map((t) => renderPhoneRow(t, false))}</ul>
                </div>
              ))
            ) : (
              <ul className="txl">{rows.map((t) => renderPhoneRow(t, true))}</ul>
            )}
          </div>

          <div className="totals">
            <div className="totals-show">
              <span className="showing lab">{showingRange(page, PAGE, rows.length, totals.count)}</span>
              {page > 1 || list.truncated ? (
                <nav className="pager" aria-label="Pagination">
                  {page > 1 ? <a className="btn-link" href={qs({ page: String(page - 1) })}>‹ Previous</a> : null}
                  {list.truncated ? <a className="btn-link" href={qs({ page: String(page + 1) })}>Next ›</a> : null}
                </nav>
              ) : null}
            </div>
            <div className="totals-net">
              <div className="lab">{netCountLabel(totals.count)}</div>
              <div className="figure"><Amount value={totals.net} currency={cur} sign="auto" /></div>
            </div>
          </div>
        </>
      )}
    </>
  );
}
