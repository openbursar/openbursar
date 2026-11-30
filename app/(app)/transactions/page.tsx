import Link from "next/link";
import * as q from "@/lib/queries";
import { prefs } from "@/lib/settings";
import { categoryLabel, CATEGORIES } from "@/lib/categories";
import { dayHeader, mask, money, plainDate } from "@/lib/format";
import { FilterForm } from "@/components/filter-form";
import { CategoryChip, EmptyState, PageHead } from "@/components/ui";
import { IconDown, IconUp } from "@/components/icons";

export const metadata = { title: "Transactions" };
const PAGE = 50;
type SP = { q?: string; range?: string; from?: string; to?: string; account?: string; category?: string; dir?: string; sort?: string; page?: string };
const RANGES: Record<string, string> = { "30d": "Last 30 days", "90d": "Last 90 days", month: "This month", lastmonth: "Last month", year: "This year", "12m": "Last 12 months", all: "All time" };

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

export default async function TransactionsPage({ searchParams }: { searchParams: Promise<SP> }) {
  const sp = await searchParams;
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
  const [{ accounts }, conns, list, totals] = await Promise.all([
    q.listAccounts({ includeHidden: true }), q.connections(),
    q.searchTransactions({ ...filters, sort, limit: PAGE, offset: (page - 1) * PAGE }), q.transactionTotals(filters),
  ]);
  const active = Object.values(filters).some((v) => v !== undefined);
  const qs = (patch: Partial<SP>) => {
    const p = new URLSearchParams(Object.entries({ ...sp, ...patch }).filter(([, v]) => v) as [string, string][]);
    return `/transactions?${p.toString()}`;
  };
  const sortLink = (col: "date" | "amount") => {
    const cur = sort!.startsWith(col) ? sort : null;
    const next = cur === `${col}_desc` ? `${col}_asc` : `${col}_desc`;
    return { href: qs({ sort: next, page: undefined }), aria: (cur ? (cur.endsWith("desc") ? "descending" : "ascending") : undefined) as "descending" | "ascending" | undefined, icon: cur ? (cur.endsWith("desc") ? <IconDown /> : <IconUp />) : null };
  };
  const ds = sortLink("date"), as = sortLink("amount");

  if (!conns.length) {
    return <><PageHead title="Transactions" /><EmptyState title="No transactions yet" body="Connect a bank or card and your recent transactions will appear here." action={<Link className="btn btn-primary" href="/setup">Connect account</Link>} /></>;
  }

  const rows = list.transactions;
  const amt = (t: (typeof rows)[number]) => (
    <span className={`num ${t.is_transfer ? "tx-amt xfer" : Number(t.amount) > 0 ? "tx-amt in" : "tx-amt"}`} title={String(t.amount)}>
      {money(Number(t.amount), { currency: String(t.currency ?? cur), base: cur, sign: t.is_transfer ? "auto" : "always" })}
    </span>
  );
  const byDay = new Map<string, typeof rows>();
  for (const t of rows) { const d = String(t.date); byDay.set(d, [...(byDay.get(d) ?? []), t]); }

  return (
    <>
      <PageHead title="Transactions" actions={<span className="muted num" aria-live="polite">{totals.count.toLocaleString("en-US")} results · {money(totals.net, { currency: cur })}</span>} />
      <FilterForm>
        <input className="input input-search" type="search" name="q" defaultValue={sp.q} placeholder="Search merchant or description" aria-label="Search" />
        <select className={`input ${range !== "all" ? "is-active" : ""}`} name="range" defaultValue={range} aria-label="Date range">
          {Object.entries(RANGES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          {range === "custom" ? <option value="custom">{plainDate(sp.from ?? null)} – {plainDate(sp.to ?? null)}</option> : null}
        </select>
        <select className={`input ${sp.account ? "is-active" : ""}`} name="account" defaultValue={sp.account ?? ""} aria-label="Account">
          <option value="">All accounts</option>
          {accounts.map((a) => <option key={String(a.account_id)} value={String(a.account_id)}>{String(a.name)} {mask(a.mask as string)}</option>)}
        </select>
        <select className={`input ${sp.category ? "is-active" : ""}`} name="category" defaultValue={sp.category ?? ""} aria-label="Category">
          <option value="">All categories</option>
          {Object.keys(CATEGORIES).map((k) => <option key={k} value={k}>{categoryLabel(k)}</option>)}
        </select>
        <select className={`input ${sp.dir ? "is-active" : ""}`} name="dir" defaultValue={sp.dir ?? ""} aria-label="Direction">
          <option value="">Money in and out</option><option value="out">Money out</option><option value="in">Money in</option>
        </select>
        {sort !== "date_desc" ? <input type="hidden" name="sort" value={sort} /> : null}
        <noscript><button className="btn btn-secondary">Apply</button></noscript>
        {active ? <Link className="btn-link" href="/transactions">Clear filters</Link> : null}
      </FilterForm>

      {!rows.length ? (
        <EmptyState title="No transactions match these filters" action={<Link className="btn btn-secondary" href="/transactions">Clear filters</Link>} />
      ) : (
        <section className="card card-flush">
          <div className="table-wrap tbl-tx">
            <table className="tbl">
              <thead><tr>
                <th scope="col" aria-sort={ds.aria} style={{ width: 88 }}><Link href={ds.href}>Date{ds.icon}</Link></th>
                <th scope="col">Description</th>
                <th scope="col" style={{ width: 168 }}>Category</th>
                <th scope="col" style={{ width: 168 }}>Account</th>
                <th scope="col" className="r" aria-sort={as.aria} style={{ width: 128 }}><Link href={as.href}>Amount{as.icon}</Link></th>
              </tr></thead>
              <tbody>
                {rows.map((t) => (
                  <tr key={String(t.id)} className={t.pending ? "tx is-pending" : "tx"}>
                    <td className="muted num"><time dateTime={String(t.date)}>{plainDate(String(t.date), { today })}</time></td>
                    <td className="desc" title={String(t.description ?? "")}>
                      <span className="tx-merchant">{String(t.merchant)}{t.pending ? <span className="badge badge-outline">Pending</span> : null}</span>
                    </td>
                    <td><CategoryChip category={t.category as string} /></td>
                    <td className="muted">{String(t.account)} <span className="mask">{mask(t.account_mask as string)}</span></td>
                    <td className="r">{amt(t)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="tx-list">
            {[...byDay.entries()].map(([d, ts]) => (
              <div key={d}>
                <div className="day-head"><span>{dayHeader(d, today)}</span><span className="num">{money(ts.reduce((s, t) => s + Number(t.amount), 0), { currency: cur })}</span></div>
                {ts.map((t) => (
                  <div key={String(t.id)} className="tx-li">
                    <div style={{ minWidth: 0 }}>
                      <div className="tx-merchant">{String(t.merchant)}{t.pending ? <span className="badge badge-outline">Pending</span> : null}</div>
                      <div className="sub"><CategoryChip category={t.category as string} /> · {String(t.account)} {mask(t.account_mask as string)}</div>
                    </div>
                    {amt(t)}
                  </div>
                ))}
              </div>
            ))}
          </div>
          <div className="pager">
            <span className="num">{((page - 1) * PAGE + 1).toLocaleString("en-US")}–{((page - 1) * PAGE + rows.length).toLocaleString("en-US")} of {totals.count.toLocaleString("en-US")}</span>
            <span className="row">
              {page > 1 ? <Link className="btn-link" href={qs({ page: String(page - 1) })}>‹ Previous</Link> : null}
              {list.truncated ? <Link className="btn-link" href={qs({ page: String(page + 1) })}>Next ›</Link> : null}
            </span>
          </div>
        </section>
      )}
    </>
  );
}
