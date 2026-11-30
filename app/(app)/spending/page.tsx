import Link from "next/link";
import * as q from "@/lib/queries";
import { prefs } from "@/lib/settings";
import { categoryColor, categoryLabel } from "@/lib/categories";
import { money, moneyWhole, percent, plainDate, toneOf } from "@/lib/format";
import { Card, CategoryChip, Delta, EmptyState, PageHead, StatTile } from "@/components/ui";

export const metadata = { title: "Spending" };

export default async function SpendingPage({ searchParams }: { searchParams: Promise<{ days?: string }> }) {
  const sp = await searchParams;
  const days = [30, 90, 365].includes(Number(sp.days)) ? Number(sp.days) : 30;
  const { baseCurrency: cur } = await prefs();
  const today = await q.localToday();
  const start = new Date(new Date(today + "T00:00:00Z").getTime() - (days - 1) * 86400_000).toISOString().slice(0, 10);
  const opts = { start_date: start, end_date: today, group_by: "category" as const, limit: 20 };
  const [cats, prev, merchants, rec] = await Promise.all([
    q.spendingSummary(opts), q.previousPeriod(opts),
    q.spendingSummary({ ...opts, group_by: "merchant", limit: 10 }), q.recurring({ direction: "outflow" }),
  ]);
  if (!cats.totals.transactions) return <><PageHead title="Spending" /><EmptyState title="Nothing to add up yet" body="Spending is calculated from your connected accounts." action={<Link className="btn btn-primary" href="/setup">Connect account</Link>} /></>;

  const spent = Number(cats.totals.spent ?? 0), prevSpent = Number(prev.totals.spent ?? 0);
  const change = prev.totals.transactions ? spent - prevSpent : null;
  const prevBy = new Map(prev.groups.map((g) => [String(g.key), Number(g.spent)]));
  const groups = cats.groups.filter((g) => Number(g.spent) > 0);
  const max = Math.max(...groups.map((g) => Number(g.spent)), 1);
  const mMax = Math.max(...merchants.groups.map((g) => Number(g.spent)), 1);

  return (
    <>
      <PageHead title="Spending" subtitle="Excludes transfers between your accounts and card payments."
        actions={<nav className="ranges" aria-label="Period">{[30, 90, 365].map((d) => <Link key={d} href={`/spending?days=${d}`} aria-current={d === days ? "true" : undefined}>{d === 365 ? "1Y" : `${d}D`}</Link>)}</nav>} />
      <div className="grid">
        <div className="tiles span-12">
          <StatTile label={`Spent, last ${days} days`} value={moneyWhole(spent, { currency: cur })} />
          <section className="card tile"><div className="tile-label">vs. previous {days} days</div>
            {change != null ? <div className="mt-1"><Delta text={`${moneyWhole(Math.abs(change), { currency: cur })} (${percent(prevSpent ? (change / prevSpent) * 100 : null)})`} tone={toneOf(change, false)} dir={change < 0 ? "down" : "up"} /></div> : <div className="tile-value">—</div>}</section>
          <StatTile label="Daily average" value={moneyWhole(spent / days, { currency: cur })} />
          <StatTile label="Recurring per month" value={moneyWhole(Math.abs(Number(rec.monthly_outflow ?? 0)), { currency: cur })} />
        </div>
        <Card label="Categories" className="span-6">
          <ul className="stack" style={{ gap: 12 }}>
            {groups.map((g) => {
              const v = Number(g.spent), pv = prevBy.get(String(g.key));
              return (
                <li key={String(g.key)}>
                  <div className="row-between"><CategoryChip category={String(g.key)} /><span className="num"><b>{moneyWhole(v, { currency: cur })}</b> <span className="muted">{percent((v / spent) * 100)}</span></span></div>
                  <div style={{ height: 8, borderRadius: 4, marginTop: 4, width: `${(v / max) * 100}%`, background: categoryColor(String(g.key)) ?? "var(--chart-other)" }} title={categoryLabel(String(g.key))} />
                  {pv != null ? <div className="help num mt-1">{v - pv >= 0 ? "+" : "−"}{moneyWhole(Math.abs(v - pv), { currency: cur })} vs. prev.</div> : null}
                </li>
              );
            })}
          </ul>
        </Card>
        <Card label="Top merchants" className="span-6">
          <ul className="stack" style={{ gap: 12 }}>
            {merchants.groups.filter((g) => Number(g.spent) > 0).map((g) => (
              <li key={String(g.key)}>
                <div className="row-between"><span>{String(g.key)}</span><span className="num"><b>{moneyWhole(Number(g.spent), { currency: cur })}</b></span></div>
                <div style={{ height: 8, borderRadius: 4, marginTop: 4, width: `${(Number(g.spent) / mMax) * 100}%`, background: "var(--chart-1)" }} />
              </li>
            ))}
          </ul>
        </Card>
        {rec.streams.length ? (
          <Card label="Recurring" flush className="span-12" action={<span className="muted num">{money(-Math.abs(Number(rec.monthly_outflow ?? 0)), { currency: cur })} per month</span>}>
            <div className="table-wrap"><table className="tbl">
              <thead><tr><th>Name</th><th>Cadence</th><th>Next</th><th className="r">Amount</th><th className="r">Monthly equiv.</th></tr></thead>
              <tbody>{rec.streams.map((r) => (
                <tr key={String(r.id)}><td>{String(r.merchant)}</td><td className="muted">{String(r.frequency ?? "").toLowerCase().replace("_", "-")}</td>
                  <td className="muted num">{plainDate(r.predicted_next_date as string)}</td>
                  <td className="r num">{money(Number(r.average_amount), { currency: cur })}</td><td className="r num">{money(-Math.abs(Number(r.monthly_equivalent)), { currency: cur })}</td></tr>
              ))}</tbody>
            </table></div>
          </Card>
        ) : null}
      </div>
    </>
  );
}
