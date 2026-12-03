import type { C } from "../ctx";
import * as q from "@/lib/queries";
import { prefs } from "@/lib/settings";
import { categoryColor } from "@/lib/categories";
import { moneyWhole, percent, plainDate } from "@/lib/format";
import { ColumnChart } from "../../ui/column-chart";
import { Amount, CategoryChip, EmptyState, formatSpendingDelta, heroSizeClass, monthSlot, PageHead } from "../../ui/ui";

export async function SpendingPage(c: C) {
  const sp = c.req.query();
  const days = [30, 90, 365].includes(Number(sp.days)) ? Number(sp.days) : 30;
  const { baseCurrency: cur } = await prefs();
  const today = await q.localToday();
  const start = new Date(new Date(`${today}T00:00:00Z`).getTime() - (days - 1) * 86400_000).toISOString().slice(0, 10);
  const months12 = Array.from({ length: 12 }, (_, i) => monthSlot(today, i - 11));
  const twelveMonthsStart = months12[0].start;

  const opts = { start_date: start, end_date: today, group_by: "category" as const, limit: 20 };
  const [cats, prev, merchants, rec, monthly] = await Promise.all([
    q.spendingSummary(opts),
    q.previousPeriod(opts),
    q.spendingSummary({ ...opts, group_by: "merchant", limit: 10 }),
    q.recurring({ direction: "outflow" }),
    q.spendingSummary({ start_date: twelveMonthsStart, end_date: today, group_by: "month", limit: 12 }),
  ]);

  if (!cats.totals.transactions) {
    const hasAccounts = (await q.listAccounts()).accounts.length > 0;
    return (
      <>
        <PageHead title="Spending" />
        {hasAccounts ? (
          <EmptyState title="No spending in this period." />
        ) : (
          <EmptyState
            title="Nothing to add up yet"
            body="Spending is calculated from your connected accounts."
            action={<a className="btn btn-primary" href="/setup">Connect account</a>}
          />
        )}
      </>
    );
  }

  const spent = Number(cats.totals.spent ?? 0);
  const prevSpent = Number(prev.totals.spent ?? 0);
  const change = prev.totals.transactions ? spent - prevSpent : null;
  const totalDelta = change != null ? formatSpendingDelta(change, cur) : null;
  const prevBy = new Map(prev.groups.map((g) => [String(g.key), Number(g.spent)]));
  const groups = cats.groups.filter((g) => Number(g.spent) > 0);
  const max = Math.max(...groups.map((g) => Number(g.spent)), 1);
  const topMerchants = merchants.groups.filter((g) => Number(g.spent) > 0);
  const mMax = Math.max(...topMerchants.map((g) => Number(g.spent)), 1);

  const heroFormatted = moneyWhole(spent, { currency: cur });
  const heroCls = heroSizeClass(heroFormatted);

  const byMonth = new Map(monthly.groups.map((g) => [String(g.key), Number(g.spent ?? 0)]));
  const monthlyGroups = months12.map((m) => ({ label: m.label, spending: byMonth.get(m.ym) ?? 0 }));
  const nonZeroMonths = monthlyGroups.filter((m) => m.spending > 0).length;
  const avgMonthly = monthlyGroups.reduce((s, m) => s + m.spending, 0) / monthlyGroups.length;
  const recurringMonthly = Math.abs(Number(rec.monthly_outflow ?? 0));

  return (
    <>
      <PageHead
        title="Spending"
        eyebrow={`Last ${days} days · ${plainDate(start, { today })} to ${plainDate(today, { today })}`}
        subtitle="Excludes transfers between your accounts and card payments."
        actions={
          <nav className="ranges" aria-label="Period">
            {[30, 90, 365].map((d) => (
              <a key={d} href={`/spending?days=${d}`} aria-current={d === days ? "true" : undefined}>
                {d === 365 ? "1Y" : `${d}D`}
              </a>
            ))}
          </nav>
        }
      />

      <section className="sec is-strong sp-top">
        <div className="sec-m">
          <h2 className="lab">Spent, last {days} days</h2>
          {change != null ? (
            <p className="said">
              {Math.round(change) === 0
                ? `No change from the previous ${days} days.`
                : `${moneyWhole(Math.abs(change), { currency: cur })} ${change < 0 ? "less" : "more"} than the previous ${days} days.`}
            </p>
          ) : null}
        </div>
        <div className="sec-b">
          <div className={`figure hero-fig${heroCls ? ` ${heroCls}` : ""}`} title={String(spent)}>
            {heroFormatted}
          </div>
          <dl className="figs">
            <div>
              <dt className="lab">vs. previous {days} days</dt>
              <dd className={totalDelta ? (totalDelta.tone === "positive" ? "pos" : totalDelta.tone === "negative" ? "neg" : "muted") : "muted"}>
                {totalDelta ? totalDelta.text : "—"}
              </dd>
              {change != null && prevSpent > 0 && Math.round(change) !== 0 ? (
                <dd className="sub">
                  {percent(Math.abs((change / prevSpent) * 100))} {change < 0 ? "less" : "more"}
                </dd>
              ) : null}
            </div>
            <div>
              <dt className="lab">Daily average</dt>
              <dd>{moneyWhole(spent / days, { currency: cur })}</dd>
              <dd className="sub">across {days} days</dd>
            </div>
            <div>
              <dt className="lab">Recurring per month</dt>
              <dd>{moneyWhole(recurringMonthly, { currency: cur })}</dd>
              {rec.streams.length ? (
                <dd className="sub">{rec.streams.length} {rec.streams.length === 1 ? "bill" : "bills"}</dd>
              ) : null}
            </div>
          </dl>
        </div>
      </section>

      <div className={`sp-grid${nonZeroMonths >= 2 ? "" : " no-trend"}${rec.streams.length ? "" : " no-rec"}`}>
      <section className="sec sp-cat">
        <div className="sec-m"><h2 className="lab">Where it went</h2></div>
        <div className="sec-b">
          <div className="sec-h">
            <h2>By category</h2>
            <span className="meta">against previous {days} days</span>
          </div>
          <div className="sp-cats">
            <div className="sp-head lab">
              <span>Category</span>
              <span className="sp-hb" />
              <span className="r">Share</span>
              <span className="r">Amount</span>
              <span className="r">vs. prev.</span>
            </div>
            {groups.map((g) => {
              const v = Number(g.spent);
              const pv = prevBy.get(String(g.key));
              const delta = pv != null ? formatSpendingDelta(v - pv, cur) : null;
              const color = categoryColor(String(g.key)) ?? "var(--chart-other)";
              return (
                <a
                  key={String(g.key)}
                  className="sp-row"
                  href={`/transactions?category=${encodeURIComponent(String(g.key))}&start_date=${start}&end_date=${today}`}
                >
                  <span className="sp-n"><CategoryChip category={String(g.key)} /></span>
                  <span className="sp-bar"><i style={{ width: `${(v / max) * 100}%`, background: color }} /></span>
                  <span className="sp-pct num">{percent((v / spent) * 100, { digits: 0 })}</span>
                  <span className="sp-amt"><Amount value={v} currency={cur} /></span>
                  <span className="sp-vs num">{delta ? delta.text : "—"}</span>
                </a>
              );
            })}
            <div className="sp-total">
              <span className="sp-n lab">Total spent</span>
              <span className="sp-bar" />
              <span className="sp-pct num">100%</span>
              <span className="sp-amt"><Amount value={spent} currency={cur} /></span>
              <span className="sp-vs num">{totalDelta ? totalDelta.text : "—"}</span>
            </div>
          </div>
        </div>
      </section>

      {nonZeroMonths >= 2 ? (
        <section className="sec sp-trend">
          <div className="sec-m"><h2 className="lab">Trend</h2></div>
          <div className="sec-b">
            <div className="sec-h">
              <h2>Month by month</h2>
              <span className="meta">{moneyWhole(avgMonthly, { currency: cur })} average</span>
            </div>
            <ColumnChart
              groups={monthlyGroups}
              currency={cur}
              label="Monthly spending"
              height={190}
              mode="spending"
              dimBefore={monthlyGroups.length - 1}
            />
          </div>
        </section>
      ) : null}

      <section className="sec sp-merchants">
        <div className="sec-m"><h2 className="lab">Merchants</h2></div>
        <div className="sec-b">
          <div className="sec-h">
            <h2>Top merchants</h2>
            <span className="meta">last {days} days</span>
          </div>
          <ul className="led sp-merch">
            {topMerchants.map((g) => {
              const v = Number(g.spent);
              return (
                <li key={String(g.key)}>
                  <div className="t">{String(g.key)}</div>
                  <span className="sp-bar"><i style={{ width: `${(v / mMax) * 100}%`, background: "var(--chart-1)" }} /></span>
                  <span className="amt"><Amount value={v} currency={cur} /></span>
                </li>
              );
            })}
          </ul>
        </div>
      </section>

      {rec.streams.length > 0 ? (
        <section className="sec sp-rec">
          <div className="sec-m"><h2 className="lab">Standing bills</h2></div>
          <div className="sec-b">
            <div className="sec-h">
              <h2>Recurring</h2>
              <span className="meta"><Amount value={recurringMonthly} currency={cur} /> per month</span>
            </div>
            <ul className="led">
              {rec.streams.map((r) => (
                <li key={String(r.id)}>
                  <div>
                    <div className="t">{String(r.merchant)}</div>
                    <div className="s">
                      {String(r.frequency ?? "").toLowerCase().replace("_", "-")}
                      {r.predicted_next_date ? ` · next ${plainDate(String(r.predicted_next_date))}` : ""}
                    </div>
                  </div>
                  <span className="amt">
                    <Amount value={Math.abs(Number(r.average_amount))} currency={cur} />
                    {String(r.frequency ?? "").toLowerCase() === "monthly" ? null : (
                      <small><Amount value={Math.abs(Number(r.monthly_equivalent))} currency={cur} /> / mo</small>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </section>
      ) : null}
      </div>
    </>
  );
}
