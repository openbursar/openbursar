import Link from "next/link";
import * as q from "@/lib/queries";
import { prefs } from "@/lib/settings";
import { getOwner } from "@/lib/supabase/server";
import { db } from "@/lib/db";
import { initials, longDate, mask, money, moneyWhole, percent, plainDate, toneOf } from "@/lib/format";
import { refreshAll } from "@/app/actions";
import { SetupChecklist } from "@/components/setup";
import { DashboardQueries } from "@/components/dashboard-queries";
import { LineChart } from "@/components/line-chart";
import { PlaidLinkButton, RefreshButton, SyncPoller } from "@/components/client";
import { Banner, Card, CardLink, CategoryChip, Delta, PageHead, StatTile } from "@/components/ui";

export const metadata = { title: "Overview" };

const daysInMonth = (iso: string) => new Date(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)), 0)).getUTCDate();

const RANGES = [["1m", 30], ["3m", 91], ["6m", 182], ["1y", 365], ["all", 100000]] as const;
const GROUPS: [string, string[]][] = [["Cash", ["depository"]], ["Credit cards", ["credit"]], ["Loans", ["loan"]], ["Investments", ["investment"]], ["Other", ["other"]]];

export default async function OverviewPage({ searchParams }: { searchParams: Promise<{ range?: string }> }) {
  const sp = await searchParams;
  const conns = await q.connections();
  const active = conns.filter((c) => c.status !== "disconnected");
  const owner = await getOwner();

  if (!active.length) {
    return (
      <>
        <PageHead title="Welcome to OpenBursar" subtitle="A few steps left before your dashboard has data." />
        <SetupChecklist signedIn ownerEmail={owner?.email} />
      </>
    );
  }

  const { baseCurrency: cur } = await prefs();
  const today = await q.localToday();
  const [ov, { accounts, totals }, pace, series, income, recent, cooldown, syncing] = await Promise.all([
    q.overview(), q.listAccounts(), q.spendingPace(), q.typeSeries(30), q.incomeThisMonth(),
    q.searchTransactions({ limit: 6 }),
    db()`select max(started_at) + interval '5 minutes' as until from fin.sync_runs where kind = 'refresh' and started_at > now() - interval '5 minutes'`,
    db()`select 1 from fin.connections where sync_lease_until > now() limit 1`,
  ]);

  // Net-worth history with range presets (default 1Y, or All while there's under a year of history).
  const full = await q.netWorthSeries({ interval: "day" });
  const histDays = full.series.length;
  const range = RANGES.find(([k]) => k === sp.range)?.[0] ?? (histDays > 365 ? "1y" : "all");
  const days = RANGES.find(([k]) => k === range)![1];
  const cut = new Date(Date.now() - days * 86400_000).toISOString().slice(0, 10);
  const pts = full.series.filter((p) => String(p.date) >= cut).map((p) => ({ date: String(p.date), value: Number(p.net_worth) }));
  const nw = ov.net_worth;
  const nwPct = nw.change_30d != null && nw.net_worth ? (nw.change_30d / (nw.net_worth - nw.change_30d)) * 100 : null;

  const broken = active.filter((c) => c.status === "needs_reauth" || c.status === "error");
  const sumType = (types: string[]) => accounts.filter((a) => !a.hidden && a.in_base_currency && types.includes(String(a.type)))
    .reduce((t, a) => t + Number(a.net_worth_contribution), 0);
  const tile = (label: string, type: string, sign = 1, upIsGood = true) => {
    const s = series[type] ?? [];
    if (!s.length) return null;
    const vals = s.map((p) => p.value * sign);
    const change = vals.length > 1 ? vals[vals.length - 1] - vals[0] : null;
    return <StatTile key={label} label={label} value={moneyWhole(sumType([type]), { currency: cur })} series={vals}
      delta={change != null ? { text: moneyWhole(change, { currency: cur, sign: "always" }), tone: toneOf(change, upIsGood), dir: change < 0 ? "down" : "up", period: "past 30 days" } : undefined} />;
  };

  const paceDelta = pace.hasTypical && pace.current.length
    ? pace.current[pace.current.length - 1].value - (pace.typical[pace.day - 1]?.value ?? 0) : null;
  const cooldownUntil = cooldown[0]?.until ? new Date(String(cooldown[0].until)).getTime() : null;

  return (
    <>
      <PageHead title="Overview" subtitle={longDate(today)} actions={<RefreshButton action={refreshAll} cooldownUntil={cooldownUntil} />} />
      <SyncPoller active={syncing.length > 0} />

      {broken.length === 1 ? (
        <Banner title={`${broken[0].institution_name ?? "A connection"} needs attention.`}
          detail={`Its data was last updated ${broken[0].last_synced_at ? plainDate(new Date(String(broken[0].last_synced_at)).toISOString()) : "a while ago"}. Everything else is current.`}
          action={broken[0].provider === "plaid" ? <PlaidLinkButton connectionId={String(broken[0].id)} label="Reconnect" className="btn btn-secondary btn-sm" /> : <Link className="btn btn-secondary btn-sm" href="/settings">Review</Link>} />
      ) : broken.length > 1 ? (
        <Banner title={`${broken.length} connections need attention.`} detail="Their balances may be out of date." action={<Link className="btn btn-secondary btn-sm" href="/settings">Review</Link>} />
      ) : null}

      <div className="grid">
        <section className="card span-8">
          <div className="card-head">
            <div>
              <h2 className="card-label">Net worth</h2>
              <div className="hero" title={String(nw.net_worth)}>{moneyWhole(nw.net_worth, { currency: cur })}</div>
              {nw.change_30d != null ? (
                <Delta text={`${moneyWhole(nw.change_30d, { currency: cur, sign: "always" })} (${percent(nwPct, { sign: true })})`} tone={toneOf(nw.change_30d)} period="past 30 days" />
              ) : null}
            </div>
            {histDays >= 14 ? (
              <nav className="ranges" aria-label="Range">
                {RANGES.map(([k]) => <Link key={k} href={`/?range=${k}`} aria-current={k === range ? "true" : undefined} scroll={false}>{k.toUpperCase()}</Link>)}
              </nav>
            ) : null}
          </div>
          {pts.length >= 2 ? <LineChart series={pts} label="Net worth" currency={cur} xDays={days <= 31} />
            : <div className="chart-empty">Net-worth history starts today. This chart fills in as daily snapshots are recorded.</div>}
          <dl className="split">
            <div><dt>Assets</dt><dd className="num">{money(nw.assets, { currency: cur })}</dd></div>
            <div><dt>Liabilities</dt><dd className="num">{money(-(nw.liabilities ?? 0), { currency: cur })}</dd></div>
          </dl>
          {totals.excluded_other_currency ? <p className="help mt-2">Excludes {totals.excluded_other_currency.join(", ")}.</p> : null}
        </section>

        <section className="card span-4">
          <h2 className="card-label">Spending this month</h2>
          <div className="figure">{moneyWhole(ov.spending.month_to_date, { currency: cur })}</div>
          {paceDelta != null ? (
            <Delta text={Math.abs(paceDelta) < 1 ? "On pace" : `${moneyWhole(Math.abs(paceDelta), { currency: cur })} ${paceDelta < 0 ? "less" : "more"} than typical`}
              tone={toneOf(paceDelta, false)} dir={paceDelta < 0 ? "down" : "up"} period={`by ${plainDate(today)}`} />
          ) : <p className="help mt-1">Not enough history to compare yet.</p>}
          <div className="legend mt-3"><span><i className="key key-1" />This month</span>{pace.hasTypical ? <span><i className="key key-muted" />Typical</span> : null}</div>
          {pace.current.length >= 1 ? (
            <LineChart height={168} fromZero currency={cur} label="This month" xDays xTicks={4}
              series={pace.current.map((p) => ({ date: `${today.slice(0, 8)}${String(p.d).padStart(2, "0")}`, value: p.value }))}
              compare={pace.hasTypical ? { name: "Typical", points: pace.typical.slice(0, daysInMonth(today)).map((p) => ({ date: `${today.slice(0, 8)}${String(p.d).padStart(2, "0")}`, value: p.value })) } : undefined} />
          ) : null}
          <CardLink href="/spending">View spending</CardLink>
        </section>

        <div className="tiles span-12">
          {tile("Cash", "depository")}
          {tile("Investments", "investment")}
          {tile("Credit cards", "credit", -1, true)}
          <StatTile label="Income this month" value={moneyWhole(income, { currency: cur })} />
        </div>

        <Card label="Accounts" flush className="span-7" action={<CardLink href="/settings">Manage</CardLink>}>
          {GROUPS.map(([label, types]) => {
            const list = accounts.filter((a) => types.includes(String(a.type)) && !a.hidden);
            if (!list.length) return null;
            return (
              <div key={label} className="acct-group">
                <div className="acct-head"><span>{label}</span><span className="num">{money(sumType(types), { currency: cur })}</span></div>
                {list.map((a) => {
                  const stale = a.connection_status === "needs_reauth" || a.connection_status === "error";
                  return (
                    <Link key={String(a.account_id)} className="acct-row" href={`/transactions?account=${a.account_id}`}>
                      <span className="mono-tile">{initials(String(a.institution))}</span>
                      <span className="acct-main">
                        <span className="acct-name">{String(a.name)}{stale ? <span className="badge badge-warn">Reconnect needed</span> : null}</span>
                        <span className="acct-sub">{String(a.institution)} <span className="mask">{mask(a.mask as string)}</span></span>
                      </span>
                      <span className={`acct-bal num ${stale ? "is-stale" : ""}`}>{money(Number(a.net_worth_contribution), { currency: String(a.currency ?? cur), base: cur })}</span>
                    </Link>
                  );
                })}
              </div>
            );
          })}
        </Card>

        <div className="stack span-5">
          {ov.upcoming_bills_14d.length ? (
            <Card label="Upcoming bills" flush action={<span className="muted num">{money(ov.upcoming_bills_14d.reduce((t, b) => t + Number(b.average_amount), 0), { currency: cur })} / 14 d</span>}>
              {ov.upcoming_bills_14d.slice(0, 5).map((b) => (
                <div key={`${b.merchant}-${b.predicted_next_date}`} className="list-row">
                  <span className="list-date">{plainDate(String(b.predicted_next_date))}</span>
                  <span className="list-main"><span>{String(b.merchant)}</span></span>
                  <span className="num">{money(Number(b.average_amount), { currency: cur })} <span className="muted">est.</span></span>
                </div>
              ))}
            </Card>
          ) : null}
          <Card label="Recent transactions" flush action={<CardLink href="/transactions">View all</CardLink>}>
            {recent.transactions.map((t) => (
              <div key={String(t.id)} className={`list-row tx ${t.pending ? "is-pending" : ""}`}>
                <span className="list-date">{plainDate(String(t.date))}</span>
                <span className="list-main">
                  <span className="tx-merchant">{String(t.merchant)}{t.pending ? <span className="badge badge-outline">Pending</span> : null}</span>
                  <CategoryChip category={t.category as string} />
                </span>
                <span className={`num ${t.is_transfer ? "tx-amt xfer" : Number(t.amount) > 0 ? "tx-amt in" : "tx-amt"}`}>
                  {money(Number(t.amount), { currency: String(t.currency ?? cur), base: cur, sign: t.is_transfer ? "auto" : "always" })}
                </span>
              </div>
            ))}
          </Card>
        </div>
      </div>
      <DashboardQueries currency={cur} />
    </>
  );
}
