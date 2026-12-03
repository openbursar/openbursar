import type { Child } from "hono/jsx";
import type { C } from "../ctx";
import * as q from "@/lib/queries";
import { categoryLookup, listCategories } from "@/lib/categories";
import { countUnreviewed } from "@/lib/transactions";
import { prefs } from "@/lib/settings";
import { requestOrigin } from "@/lib/owner";
import { anySyncing, refreshCooldownUntil } from "@/lib/sync";
import { longDate, mask, moneyWhole, percent, plainDate, toneOf } from "@/lib/format";
import { SetupChecklist } from "../../ui/setup";
import { DashboardQueries } from "../../ui/dashboard-queries";
import { ColumnChart } from "../../ui/column-chart";
import { LineChart } from "../../ui/line-chart";
import { ACCOUNT_GROUPS } from "../../ui/rail";
import { PlaidLinkButton, RefreshButton, SyncPoller } from "../../islands/client";
import { Amount, Banner, CardLink, CategoryChip, EmptyState, heroSizeClass, Money, monthSlot, PageHead } from "../../ui/ui";

const daysInMonth = (iso: string) => new Date(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)), 0)).getUTCDate();

const RANGES = [["1m", 30], ["3m", 91], ["6m", 182], ["1y", 365], ["all", 100000]] as const;

export async function OverviewPage(c: C) {
  const sp = c.req.query();
  const conns = await q.connections();
  const active = conns.filter((c) => c.status !== "disconnected");

  if (!active.length) {
    if (sp.skip === "1") {
      return (
        <>
          <PageHead title="Overview" />
          <EmptyState
            title="No accounts connected yet"
            body="Connect a bank, card or brokerage, or load demo data, when you're ready."
            action={<a className="btn btn-primary" href="/setup">Continue setup</a>}
          />
        </>
      );
    }
    return (
      <>
        <PageHead title="Welcome to OpenBursar" subtitle="A few steps left before your dashboard has data." />
        <SetupChecklist signedIn site={requestOrigin(c.req.raw)} />
      </>
    );
  }

  const { baseCurrency: cur } = await prefs();
  const today = await q.localToday();
  const months6 = [-5, -4, -3, -2, -1, 0].map((o) => monthSlot(today, o));
  const sixMonthsStart = months6[0].start;

  const [ov, { accounts, totals }, pace, series, income, recent, monthlySummary, cooldown, syncing, unreviewedCount, unreviewedList, categories] = await Promise.all([
    q.overview(),
    q.listAccounts(),
    q.spendingPace(),
    q.typeSeries(30),
    q.incomeThisMonth(),
    q.searchTransactions({ limit: 6 }),
    q.spendingSummary({ start_date: sixMonthsStart, end_date: today, group_by: "month", limit: 6 }),
    refreshCooldownUntil(),
    anySyncing(),
    countUnreviewed(),
    q.searchTransactions({ reviewed: false, limit: 3 }),
    listCategories(),
  ]);
  const catLookup = categoryLookup(categories);

  const full = await q.netWorthSeries({ interval: "day" });
  const histDays = full.series.length;
  const range = RANGES.find(([k]) => k === sp.range)?.[0] ?? (histDays > 365 ? "1y" : "all");
  const days = RANGES.find(([k]) => k === range)![1];
  const cut = new Date(Date.now() - days * 86400_000).toISOString().slice(0, 10);
  const nw = ov.net_worth;
  const pts = full.series.filter((p) => String(p.date) >= cut).map((p) => ({ date: String(p.date), value: Number(p.net_worth) }));
  // The chart ends on today's live total (the headline's own number), so the two cannot disagree before the daily snapshot.
  const todayIso = today.slice(0, 10);
  if (nw.net_worth != null) {
    if (pts.length && pts[pts.length - 1].date.slice(0, 10) >= todayIso) pts.pop();
    pts.push({ date: todayIso, value: nw.net_worth });
  }
  const prevNw = nw.change_30d != null && nw.net_worth != null ? nw.net_worth - nw.change_30d : null;
  const nwPct = prevNw != null && prevNw !== 0 && nw.change_30d != null ? (nw.change_30d / Math.abs(prevNw)) * 100 : null;
  const heroFormatted = moneyWhole(nw.net_worth, { currency: cur });
  const heroCls = heroSizeClass(heroFormatted);

  const broken = active.filter((c) => c.status === "needs_reauth" || c.status === "error");
  const sumType = (types: string[]) =>
    accounts.filter((a) => !a.hidden && a.in_base_currency && types.includes(String(a.type)))
      .reduce((t, a) => t + Number(a.net_worth_contribution), 0);

  const summaryTiles: Child[] = [];
  const pushTypeTile = (label: string, type: string, opts: { negate?: boolean; upIsGood?: boolean } = {}) => {
    const s = series[type] ?? [];
    if (!s.length) return;
    const rawVal = sumType([type]);
    const displayVal = opts.negate ? Math.abs(rawVal) : rawVal;
    const vals = s.map((p) => (opts.negate ? Math.abs(p.value) : p.value));
    const change = vals.length > 1 ? vals[vals.length - 1] - vals[0] : null;
    const changeTone = change != null ? toneOf(change, opts.upIsGood ?? true) : "neutral";
    summaryTiles.push(
      <div key={label}>
        <dt className="lab">{label}</dt>
        <dd>{moneyWhole(displayVal, { currency: cur })}</dd>
        {change != null && Math.round(change) !== 0 ? (
          <dd className="sub">
            <b className={changeTone === "positive" ? "pos" : changeTone === "negative" ? "neg" : undefined}>
              {moneyWhole(change, { currency: cur, sign: "always" })}
            </b>{" "}
            past 30 days
          </dd>
        ) : null}
      </div>,
    );
  };

  pushTypeTile("Cash", "depository", { upIsGood: true });
  pushTypeTile("Investments", "investment", { upIsGood: true });
  pushTypeTile("Credit cards owed", "credit", { negate: true, upIsGood: false });
  summaryTiles.push(
    <div key="Income this month">
      <dt className="lab">Income this month</dt>
      <dd>{moneyWhole(income, { currency: cur })}</dd>
    </div>,
  );
  const figsColsClass = summaryTiles.length === 2 ? "figs n2" : summaryTiles.length === 4 ? "figs n4" : "figs";

  const byMonth = new Map(monthlySummary.groups.map((g) => [String(g.key), { income: Number(g.received ?? 0), spending: Number(g.spent ?? 0) }]));
  const monthlyGroups = months6.map((m) => {
    const row = byMonth.get(m.ym);
    return { label: m.label, income: row?.income ?? 0, spending: row?.spending ?? 0 };
  });
  const curMonthData = monthlyGroups[monthlyGroups.length - 1] ?? { income: 0, spending: 0 };
  const cashFlowNet = curMonthData.income - curMonthData.spending;
  const currentMonthName = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "long" }).format(
    new Date(`${today.slice(0, 10)}T00:00:00Z`),
  );

  const paceDelta = pace.hasTypical && pace.current.length
    ? pace.current[pace.current.length - 1].value - (pace.typical[pace.day - 1]?.value ?? 0)
    : null;

  // Which of the three columns (To review | Upcoming bills | Recent) exist; empty ones give their width to the rest.
  const cols = [unreviewedCount > 0 && "rev", ov.upcoming_bills_14d.length > 0 && "bills", "recent"].filter(Boolean) as string[];
  const colCount = cols.length;
  const colCls = (k: string) => `${k === cols[0] ? " b-col-first" : ""}${k === cols[colCount - 1] ? " b-col-last" : ""}`;
  const upcomingTotal = ov.upcoming_bills_14d.reduce((t, b) => t + Number(b.average_amount), 0);

  return (
    <>
      <PageHead title="Overview" eyebrow={longDate(today)} actions={<RefreshButton cooldownUntil={cooldown} />} />
      <SyncPoller active={syncing} />

      <div className={`ov-grid cols-${colCount}${broken.length > 0 ? " has-notice" : ""}`}>
      {broken.length > 0 ? (
        <section className="sec b-notice">
          <div className="sec-m"><h2 className="lab">Notice</h2></div>
          <div className="sec-b">
            {broken.length === 1 ? (
              <Banner
                title={`${broken[0].institution_name ?? "A connection"} needs attention.`}
                detail={`Its data was last updated ${broken[0].last_synced_at ? plainDate(new Date(String(broken[0].last_synced_at)).toISOString()) : "a while ago"}. Everything else is current.`}
                action={
                  broken[0].provider === "plaid" ? (
                    <PlaidLinkButton connectionId={String(broken[0].id)} label="Reconnect" className="btn btn-secondary btn-sm" />
                  ) : (
                    <a className="btn btn-secondary btn-sm" href="/settings">Review</a>
                  )
                }
              />
            ) : (
              <Banner
                title={`${broken.length} connections need attention.`}
                detail="Their balances may be out of date."
                action={<a className="btn btn-secondary btn-sm" href="/settings">Review</a>}
              />
            )}
          </div>
        </section>
      ) : null}

      <section className="sec is-strong b-nw">
        <div className="sec-m">
          <h2 className="lab">Net worth</h2>
          {nw.change_30d != null ? (
            <p className="said">
              {Math.round(nw.change_30d) === 0
                ? "No change in the past 30 days."
                : `${nw.change_30d > 0 ? "Up" : "Down"} ${moneyWhole(Math.abs(nw.change_30d), { currency: cur })}${nwPct != null ? ` (${percent(Math.abs(nwPct))})` : ""} in the past 30 days.`}
            </p>
          ) : null}
        </div>
        <div className="sec-b">
          <div className="hero-row">
            <div className={`figure hero-fig${heroCls ? ` ${heroCls}` : ""}`} title={String(nw.net_worth)}>
              {heroFormatted}
            </div>
            {histDays >= 14 ? (
              <nav className="ranges" aria-label="Range">
                {RANGES.map(([k]) => (
                  <a key={k} href={`/?range=${k}`} aria-current={k === range ? "true" : undefined}>
                    {k.toUpperCase()}
                  </a>
                ))}
              </nav>
            ) : null}
          </div>
          {pts.length >= 2 ? (
            <LineChart series={pts} label="Net worth" currency={cur} height={180} xDays={days <= 31} />
          ) : (
            <div className="chart-empty">Net-worth history starts today. This chart fills in as daily snapshots are recorded.</div>
          )}
          <dl className={`figs${nw.change_365d == null ? " n2" : ""}`}>
            <div>
              <dt className="lab">Assets</dt>
              <dd>{moneyWhole(nw.assets, { currency: cur })}</dd>
            </div>
            <div>
              <dt className="lab">Liabilities</dt>
              <dd>{moneyWhole(Math.abs(nw.liabilities ?? 0), { currency: cur })}</dd>
            </div>
            {nw.change_365d != null ? (
              <div>
                <dt className="lab">Change this year</dt>
                <dd className={Math.round(nw.change_365d) === 0 ? undefined : nw.change_365d > 0 ? "pos" : "neg"}>
                  {Math.round(nw.change_365d) === 0
                    ? moneyWhole(0, { currency: cur })
                    : moneyWhole(nw.change_365d, { currency: cur, sign: "always" })}
                </dd>
              </div>
            ) : null}
          </dl>
          {totals.excluded_other_currency ? (
            <p className="help mt-2">Excludes {totals.excluded_other_currency.join(", ")}.</p>
          ) : null}
        </div>
      </section>

      <section className="sec b-sum">
        <div className="sec-m"><h2 className="lab">Summary</h2></div>
        <div className="sec-b">
          <dl className={figsColsClass}>{summaryTiles}</dl>
        </div>
      </section>

      {unreviewedCount > 0 ? (
        <section className={`sec b-col b-rev${colCls("rev")}`} id="attention">
          <div className="sec-m"><h2 className="lab">Attention</h2></div>
          <div className="sec-b">
            <div className="sec-h">
              <h2>{unreviewedCount.toLocaleString("en-US")} to review</h2>
              <CardLink href="/transactions?tab=review">Review all</CardLink>
            </div>
            <ul className="led is-un">
              {unreviewedList.transactions.map((t) => {
                const cat = t.category as string | null;
                const needsCat = !cat || cat === "UNCATEGORIZED";
                return (
                  <li key={String(t.id)}>
                    <div>
                      <div className="t">{String(t.merchant)}</div>
                      <div className="s">
                        <span>{plainDate(String(t.date), { today })}</span>
                        {" · "}
                        {needsCat ? <span className="chip-uncat">Needs a category</span> : catLookup.label(cat)}
                      </div>
                    </div>
                    <span className="amt">
                      <Money value={Number(t.amount)} currency={String(t.currency ?? cur)} base={cur} kind={t.is_transfer ? "transfer" : "auto"} />
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
        </section>
      ) : null}

      {ov.upcoming_bills_14d.length > 0 ? (
        <section className={`sec b-col b-bills${colCls("bills")}`}>
          <div className="sec-m"><h2 className="lab">Ahead</h2></div>
          <div className="sec-b">
            <div className="sec-h">
              <h2>Upcoming bills</h2>
              <span className="meta bills-meta"><Amount value={Math.abs(upcomingTotal)} currency={cur} /> in the next 14 days</span>
            </div>
            <ul className="led">
              {ov.upcoming_bills_14d.slice(0, 5).map((b) => (
                <li key={`${b.merchant}-${b.predicted_next_date}`}>
                  <div>
                    <div className="t">{String(b.merchant)}</div>
                    <div className="s">
                      {plainDate(String(b.predicted_next_date))}
                      {b.frequency ? ` · ${String(b.frequency).toLowerCase().replace("_", "-")}` : ""}
                    </div>
                  </div>
                  <span className="amt">
                    <Amount value={Math.abs(Number(b.average_amount))} currency={cur} />
                    <small>est.</small>
                  </span>
                </li>
              ))}
            </ul>
            <p className="meta bills-foot"><Amount value={Math.abs(upcomingTotal)} currency={cur} /> in the next 14 days</p>
          </div>
        </section>
      ) : null}

      <section className={`sec b-col b-recent${colCls("recent")}`}>
        <div className="sec-m"><h2 className="lab">Recent</h2></div>
        <div className="sec-b">
          <div className="sec-h">
            <h2>Recent transactions</h2>
            <CardLink href="/transactions">All<span className="nr-hide"> transactions</span></CardLink>
          </div>
          <ul className="led">
            {recent.transactions.map((t) => (
              <li key={String(t.id)} className={t.pending ? "tx is-pending" : undefined}>
                <div>
                  <div className="t">
                    <span>{String(t.merchant)}</span>
                    {t.pending ? <span className="badge badge-outline">Pending</span> : null}
                  </div>
                  <div className="s">
                    <span>{plainDate(String(t.date))}</span>
                    <CategoryChip category={t.category as string} />
                  </div>
                </div>
                <span className="amt">
                  <Money value={Number(t.amount)} currency={String(t.currency ?? cur)} base={cur} kind={t.is_transfer ? "transfer" : "auto"} />
                </span>
              </li>
            ))}
          </ul>
        </div>
      </section>

      <section className="sec b-month">
        <div className="sec-m"><h2 className="lab">{currentMonthName}</h2></div>
        <div className="sec-b">
          <div className="duo">
            <div>
              <div className="sec-h" style={{ marginBottom: 0 }}><h2>Cash flow</h2><span className="lab desk-show">{currentMonthName}</span></div>
              <div className={`figure${Math.round(cashFlowNet) > 0 ? " pos" : ""}`}>
                {Math.round(cashFlowNet) === 0
                  ? moneyWhole(0, { currency: cur })
                  : moneyWhole(cashFlowNet, { currency: cur, sign: "always" })}
              </div>
              <p className="said">
                {Math.round(cashFlowNet) === 0
                  ? `even in ${currentMonthName}`
                  : cashFlowNet > 0
                    ? curMonthData.income > 0
                      ? `kept in ${currentMonthName} · ${Math.round((cashFlowNet / curMonthData.income) * 100)}% of income`
                      : `kept in ${currentMonthName}`
                    : `spent more than earned in ${currentMonthName}`}
              </p>
              <ColumnChart groups={monthlyGroups} currency={cur} label="Cash flow" height={130} />
            </div>
            <div>
              <div className="sec-h" style={{ marginBottom: 0 }}>
                <h2>Spending this month</h2>
                <span className="lab desk-show">{currentMonthName}</span>
              </div>
              <div className="figure">{moneyWhole(ov.spending.month_to_date, { currency: cur })}</div>
              <p className="said">
                {paceDelta != null
                  ? Math.abs(paceDelta) < 1
                    ? `On pace by ${plainDate(today)}`
                    : `${moneyWhole(Math.abs(paceDelta), { currency: cur })} ${paceDelta < 0 ? "less" : "more"} than typical by ${plainDate(today)}`
                  : "Not enough history to compare yet."}
              </p>
              <div className="legend">
                <span><i className="key key-1" />This month</span>
                {pace.hasTypical ? <span><i className="key key-muted" />Typical</span> : null}
              </div>
              {pace.current.length >= 1 ? (
                <LineChart
                  height={130}
                  fromZero
                  currency={cur}
                  label="This month"
                  xDays
                  xTicks={4}
                  xTicksNarrow={3}
                  series={pace.current.map((p) => ({ date: `${today.slice(0, 8)}${String(p.d).padStart(2, "0")}`, value: p.value }))}
                  compare={
                    pace.hasTypical
                      ? { name: "Typical", points: pace.typical.slice(0, daysInMonth(today)).map((p) => ({ date: `${today.slice(0, 8)}${String(p.d).padStart(2, "0")}`, value: p.value })) }
                      : undefined
                  }
                />
              ) : null}
              <div className="sp-more"><CardLink href="/spending">View spending</CardLink></div>
            </div>
          </div>
        </div>
      </section>

      <section className="sec desk-hide b-acct">
        <div className="sec-m"><h2 className="lab">Position</h2></div>
        <div className="sec-b">
          <div className="sec-h">
            <h2>Accounts</h2>
            <CardLink href="/settings">Manage</CardLink>
          </div>
          {ACCOUNT_GROUPS.map(([label, types]) => {
            const list = accounts.filter((a) => types.includes(String(a.type)) && !a.hidden);
            if (!list.length) return null;
            return (
              <div key={label}>
                <div className="gh">
                  <span className="lab">{label}</span>
                  <span className="tot"><Amount value={sumType(types)} currency={cur} /></span>
                </div>
                <ul className="led is-acct">
                  {list.map((a) => {
                    const stale = a.connection_status === "needs_reauth" || a.connection_status === "error";
                    return (
                      <li key={String(a.account_id)}>
                        <a href={`/transactions?account=${a.account_id}`}>
                          <div>
                            <div className="t">
                              <span>{String(a.name)}</span>
                              {stale ? <span className="stale">Reconnect needed</span> : null}
                            </div>
                            <div className="s">
                              {String(a.institution)} {mask(a.mask as string)}
                            </div>
                          </div>
                          <span className={`amt${stale ? " is-stale" : ""}`}>
                            <Amount value={Number(a.net_worth_contribution)} currency={String(a.currency ?? cur)} base={cur} />
                          </span>
                        </a>
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          })}
          <div className="grand">
            <span className="lab">Net worth</span>
            <span className="figure"><Amount value={nw.net_worth} currency={cur} /></span>
          </div>
        </div>
      </section>

      </div>

      <DashboardQueries currency={cur} />
    </>
  );
}
