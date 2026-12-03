import type { C } from "../ctx";
import * as q from "@/lib/queries";
import { prefs } from "@/lib/settings";
import { categoryLookup, listCategories } from "@/lib/categories";
import { countUnreviewed } from "@/lib/transactions";
import { dayHeader, mask, plainDate } from "@/lib/format";
import { Amount, EmptyState, formatBadgeCount, PageHead } from "../../ui/ui";
import { IconX } from "../../ui/icons";
import { TransactionLedger, type TxLedgerRow } from "../../islands/transaction-ledger";

const PAGE = 50;
export type TxTab = "all" | "review" | "uncategorized";
export type TxQueryParams = { tab?: string; q?: string; range?: string; from?: string; to?: string; account?: string; category?: string; dir?: string; sort?: string; page?: string };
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

export function transactionsEyebrow(totalCount: number, unreviewedCount: number): string {
  const base = `${totalCount.toLocaleString("en-US")} ${totalCount === 1 ? "transaction" : "transactions"}`;
  return unreviewedCount > 0
    ? `${base} · ${unreviewedCount.toLocaleString("en-US")} to review`
    : base;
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
  if (sp.category && sp.tab !== "uncategorized") {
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

const TYPE_LABEL: Record<string, string> = { credit: "credit card", loan: "loan", investment: "investment account", other: "account" };

/** The small-caps label over an account's name: "Summit Bank ••7731 · credit card". */
export function accountEyebrow(a: { institution?: unknown; mask?: unknown; type?: unknown; subtype?: unknown }): string {
  const kind = a.type === "depository" ? (a.subtype ? String(a.subtype) : "cash account") : (TYPE_LABEL[String(a.type)] ?? "account");
  return [`${a.institution ? String(a.institution) : ""} ${mask(a.mask as string)}`.trim(), kind].filter(Boolean).join(" · ");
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
  const tab: TxTab = sp.tab === "review" ? "review" : sp.tab === "uncategorized" ? "uncategorized" : "all";
  const { baseCurrency: cur } = await prefs();
  const today = await q.localToday();
  const range = sp.range ?? (sp.from || sp.to ? "custom" : "all");
  const dates = range === "custom" ? { from: sp.from, to: sp.to } : rangeDates(range, today);
  const page = Math.max(1, Number(sp.page) || 1);
  const sort = (["date_desc", "date_asc", "amount_asc", "amount_desc"].includes(sp.sort ?? "") ? sp.sort : "date_desc") as NonNullable<q.TxFilters["sort"]>;
  const filters: q.TxFilters = {
    text: sp.q || undefined, start_date: dates.from, end_date: dates.to, account_id: sp.account || undefined,
    category: tab === "uncategorized" ? "UNCATEGORIZED" : (sp.category || undefined),
    reviewed: tab === "review" ? false : undefined,
    direction: sp.dir === "in" || sp.dir === "out" ? sp.dir : undefined,
  };
  const [{ accounts }, conns, list, totals, categories, unreviewedCount, uncatTotals] = await Promise.all([
    q.listAccounts({ includeHidden: true }), q.connections(),
    q.searchTransactions({ ...filters, sort, limit: PAGE, offset: (page - 1) * PAGE }, { reviewState: true }),
    q.transactionTotals(filters),
    listCategories(),
    countUnreviewed(),
    q.transactionTotals({ category: "UNCATEGORIZED" }),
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
    const curSort = sort.startsWith(col) ? sort : null;
    const next = curSort === `${col}_desc` ? `${col}_asc` : `${col}_desc`;
    return {
      href: qs({ sort: next, page: undefined }),
      aria: (curSort ? (curSort.endsWith("desc") ? "descending" : "ascending") : undefined) as "descending" | "ascending" | undefined,
    };
  };
  const ds = sortLink("date"), as = sortLink("amount");

  const rows = list.transactions;
  const byDate = sort === "date_desc" || sort === "date_asc";
  const ledgerRows: TxLedgerRow[] = rows.map((t) => ({
    id: String(t.id),
    date: String(t.date),
    dateLabel: plainDate(String(t.date), { today }),
    dayHeader: dayHeader(String(t.date), today),
    merchant: String(t.merchant),
    description: String(t.description ?? ""),
    account: String(t.account),
    accountMask: String(t.account_mask ?? ""),
    category: (t.category as string | null) ?? null,
    amount: Number(t.amount),
    currency: String(t.currency ?? cur),
    pending: Boolean(t.pending),
    isTransfer: Boolean(t.is_transfer),
    reviewedAt: t.reviewed_at ? String(t.reviewed_at) : null,
  }));

  const eyebrow = transactionsEyebrow(totals.count, unreviewedCount);
  // Filtered to one account (the rail's links): its name is the title and its balance replaces the three totals.
  const acct = sp.account ? accounts.find((a) => String(a.account_id) === sp.account) : undefined;
  const acctCur = acct ? String(acct.currency ?? cur) : cur;
  const owed = acct && (acct.type === "credit" || acct.type === "loan");
  // The head totals are sums of the filtered list (transfers included, exactly what the table shows), not spending / income.
  const allHref = qs({ account: undefined, page: undefined });

  return (
    <>
      <PageHead
        eyebrow={acct ? accountEyebrow(acct) : eyebrow}
        title={acct ? String(acct.name) : "Transactions"}
        aside={acct ? (
          <div className="tx-tot tx-bal">
            <div><span className="lab">{owed ? "Balance owed" : "Balance"}</span><span className="figure"><Amount value={owed ? Math.abs(Number(acct.net_worth_contribution)) : Number(acct.net_worth_contribution)} currency={acctCur} base={cur} /></span></div>
          </div>
        ) : (
          <div className="tx-tot" role="group" aria-label="Totals for the filtered list">
            <div><span className="lab">Money out</span><span className="figure"><Amount value={totals.spent} currency={cur} /></span></div>
            <div><span className="lab">Money in</span><span className="figure"><Amount value={totals.income} currency={cur} /></span></div>
            <div><span className="lab">Net</span><span className="figure"><Amount value={totals.net} currency={cur} sign="auto" /></span></div>
          </div>
        )}
        actions={
          <>
            {acct ? <a className="btn btn-quiet" href={allHref}>All transactions</a> : null}
            <a className="btn btn-secondary" href="/settings/import">Import CSV</a>
            <a className="btn btn-quiet" href="/settings#rules">Rules</a>
          </>
        }
      />

      <form method="get" className={`filterbar filt${sp.account ? " is-acct" : ""}`}>
        <nav className="tx-tabs" aria-label="Transaction views">
          <a
            href={qs({ tab: undefined, page: undefined, category: tab === "uncategorized" ? undefined : sp.category })}
            className={tab === "all" ? "is-on" : undefined}
            aria-current={tab === "all" ? "page" : undefined}
          >
            All
          </a>
          <a
            href={qs({ tab: "review", page: undefined })}
            className={tab === "review" ? "is-on" : undefined}
            aria-current={tab === "review" ? "page" : undefined}
          >
            To review{unreviewedCount > 0 ? <sup title={unreviewedCount > 99 ? `${unreviewedCount.toLocaleString("en-US")} to review` : undefined}>{formatBadgeCount(unreviewedCount)}</sup> : null}
          </a>
          <a
            href={qs({ tab: "uncategorized", page: undefined, category: undefined })}
            className={tab === "uncategorized" ? "is-on" : undefined}
            aria-current={tab === "uncategorized" ? "page" : undefined}
          >
            Uncategorized{uncatTotals.count > 0 ? <sup title={uncatTotals.count > 99 ? `${uncatTotals.count.toLocaleString("en-US")} uncategorized` : undefined}>{formatBadgeCount(uncatTotals.count)}</sup> : null}
          </a>
          <details className="tx-menu">
            <summary aria-label="Other views"><span className="tx-chev" aria-hidden="true" />{tab !== "review" && unreviewedCount > 0 ? <sup>{formatBadgeCount(unreviewedCount)}</sup> : null}</summary>
            <div className="tx-menu-l">
              <a href={qs({ tab: undefined, page: undefined, category: tab === "uncategorized" ? undefined : sp.category })} aria-current={tab === "all" ? "page" : undefined}>All</a>
              <a href={qs({ tab: "review", page: undefined })} aria-current={tab === "review" ? "page" : undefined}>To review</a>
              <a href={qs({ tab: "uncategorized", page: undefined, category: undefined })} aria-current={tab === "uncategorized" ? "page" : undefined}>Uncategorized</a>
            </div>
          </details>
        </nav>
        <input className="in input-search" type="search" name="q" value={sp.q} placeholder="Search" data-ph-full="Search merchant, note or amount" data-ph-short="Search" aria-label="Search" />
        <span className="f-sep only-desktop" aria-hidden="true" />
        {sp.account ? (
          <a className="f-tok" href={allHref} aria-label={`Remove filter: ${acct ? `Account ${String(acct.name)}` : "Unknown account"}`}>
            <span>{acct ? `Account: ${String(acct.name)}` : "Unknown account"}</span>
            <IconX />
          </a>
        ) : null}
        <select className={`f-ctl f-acct${sp.account ? " is-active" : ""}`} name="account" aria-label="Account">
          <option value="" selected={!sp.account}>All accounts</option>
          {accounts.map((a) => <option key={String(a.account_id)} value={String(a.account_id)} selected={sp.account === String(a.account_id)}>{String(a.name)} {mask(a.mask as string)}</option>)}
        </select>
        <span className="f-sep only-desktop" aria-hidden="true" />
        <select className={`f-ctl f-cat${sp.category ? " is-active" : ""}`} name="category" aria-label="Category">
          <option value="" selected={!sp.category}>All categories</option>
          {categories.map((cat) => <option key={cat.key} value={cat.key} selected={sp.category === cat.key}>{cat.label}</option>)}
        </select>
        <span className="f-sep only-desktop" aria-hidden="true" />
        <select className={`f-ctl f-rng${range !== "all" ? " is-active" : ""}`} name="range" aria-label="Date range">
          {Object.entries(RANGES).map(([k, v]) => <option key={k} value={k} selected={k === range}>{v}</option>)}
          {range === "custom" ? <option value="custom" selected>{plainDate(sp.from ?? null)} – {plainDate(sp.to ?? null)}</option> : null}
        </select>
        <span className="f-sep only-desktop" aria-hidden="true" />
        <select className={`f-ctl f-dir${sp.dir ? " is-active" : ""}`} name="dir" aria-label="Direction">
          <option value="" selected={!sp.dir}>In and out</option>
          <option value="out" selected={sp.dir === "out"}>Money out</option>
          <option value="in" selected={sp.dir === "in"}>Money in</option>
        </select>
        {tab !== "all" ? <input type="hidden" name="tab" value={tab} /> : null}
        {range === "custom" && sp.from ? <input type="hidden" name="from" value={sp.from} /> : null}
        {range === "custom" && sp.to ? <input type="hidden" name="to" value={sp.to} /> : null}
        {sort !== "date_desc" ? <input type="hidden" name="sort" value={sort} /> : null}
        <noscript><button className="btn btn-secondary">Apply</button></noscript>
      </form>
        {pills.length ? (
          <div className={`f-pills${range === "custom" ? " has-x" : ""}`}>
            {pills.map((p) => (
              <a key={p.key} className={p.key === "range" && range === "custom" ? "f-on f-x" : "f-on"} href={p.href} aria-label={`Remove filter: ${p.label}`}>
                <span>{p.label}</span>
                <IconX />
              </a>
            ))}
            <a className="btn-quiet f-clear" href="/transactions">Clear filters</a>
          </div>
        ) : null}

      {!rows.length ? (
        <EmptyState title="No transactions match these filters" action={<a className="btn btn-secondary" href="/transactions">Clear filters</a>} />
      ) : (
        <>
          <TransactionLedger
            rows={ledgerRows}
            categories={categories}
            byDate={byDate}
            baseCurrency={cur}
            sort={sort}
            sortDateHref={ds.href}
            sortDateAria={ds.aria}
            sortAmtHref={as.href}
            sortAmtAria={as.aria}
            tab={tab}
            unreviewedCount={unreviewedCount}
          />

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
