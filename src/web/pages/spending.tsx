import type { C } from "../ctx";
import * as q from "@/lib/queries";
import { prefs } from "@/lib/settings";
import { categoryColor } from "@/lib/categories";
import { moneyWhole, percent, plainDate } from "@/lib/format";
import { daysInMonth, parseSpendingPeriod, shiftMonth, spendingHref } from "@/lib/spending-period";
import { ColumnChart } from "../../ui/column-chart";
import { IconChevron } from "../../ui/icons";
import { LineChart } from "../../ui/line-chart";
import { Amount, CategoryChip, EmptyState, formatSpendingDelta, heroSizeClass, monthSlot, PageHead } from "../../ui/ui";

const monthName = (ym: string, o: Intl.DateTimeFormatOptions = { month: "long", year: "numeric" }) =>
  new Intl.DateTimeFormat("en-US", { timeZone: "UTC", ...o }).format(new Date(`${ym}-01T00:00:00Z`));
const spanDays = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86400_000) + 1;

/** "$13 under" / "$54 over" / "On typical" (within $1); no red or green, over is heavier than under. */
function againstTypical(spent: number, typical: number, cur: string, isNew = false) {
  if (isNew) return { text: "New", cls: "sp-new" };
  const d = spent - typical;
  if (Math.abs(d) < 1) return { text: "On typical", cls: "sp-even" };
  return { text: `${moneyWhole(Math.abs(d), { currency: cur })} ${d < 0 ? "under" : "over"}`, cls: d < 0 ? "sp-under" : "sp-over" };
}

export async function SpendingPage(c: C) {
  const sp = c.req.query();
  const { baseCurrency: cur } = await prefs();
  const today = await q.localToday();
  const curYm = today.slice(0, 7);
  const earliestYm = sp.period === "3m" || sp.period === "year" ? null : await q.earliestSpendingMonth();
  const per = parseSpendingPeriod(sp, today, earliestYm);
  const isMonth = per.kind === "month";
  const { start, end } = per;
  const monthsEnd = isMonth ? per.ym : curYm;
  const months12 = Array.from({ length: 12 }, (_, i) => monthSlot(`${monthsEnd}-01`, i - 11));
  const twelveMonthsStart = months12[0].start;
  const monthsStop = isMonth && !per.isCurrent ? end : today;

  const opts = { start_date: start, end_date: end, group_by: "category" as const, limit: 20 };
  const [cats, prev, merchants, rec, monthly, pace, typSums] = await Promise.all([
    q.spendingSummary(opts),
    q.spendingSummary({ ...opts, start_date: per.prevStart, end_date: per.prevEnd, limit: isMonth ? 1 : 50 }),
    q.spendingSummary({ ...opts, group_by: "merchant", limit: 10 }),
    q.recurring({ direction: "outflow" }),
    q.spendingSummary({ start_date: twelveMonthsStart, end_date: monthsStop, group_by: "month", limit: 12 }),
    isMonth ? q.spendingPace(per.ym) : null,
    isMonth ? q.typicalByCategory(per.ym, per.isCurrent ? Number(today.slice(8, 10)) : null) : null,
  ]);

  const stepper = isMonth ? (
    <nav className="sp-step" aria-label="Month">
      {!earliestYm || per.ym <= earliestYm ? (
        <span className="sp-step-btn is-prev is-off" aria-disabled="true" aria-label="Previous month, no earlier spending"><IconChevron /></span>
      ) : (
        <a className="sp-step-btn is-prev" href={spendingHref("month", shiftMonth(per.ym, -1))} rel="prev" aria-label={`Previous month, ${monthName(shiftMonth(per.ym, -1))}`}>
          <IconChevron />
        </a>
      )}
      <span className="sp-step-label">{monthName(per.ym)}</span>
      {per.isCurrent ? (
        <span className="sp-step-btn is-next is-off" aria-disabled="true" aria-label="Next month, not yet"><IconChevron /></span>
      ) : (
        <a className="sp-step-btn is-next" href={spendingHref("month", shiftMonth(per.ym, 1) === curYm ? undefined : shiftMonth(per.ym, 1))} rel="next" aria-label={`Next month, ${monthName(shiftMonth(per.ym, 1))}`}>
          <IconChevron />
        </a>
      )}
    </nav>
  ) : null;
  const actions = (
    <>
      {stepper}
      <nav className="ranges" aria-label="Period">
        <a href={spendingHref("month")} aria-current={isMonth && per.isCurrent ? "true" : undefined}>This month</a>
        <a href={spendingHref("3m")} aria-current={per.kind === "3m" ? "true" : undefined}>Last 3 months</a>
        <a href={spendingHref("year")} aria-current={per.kind === "year" ? "true" : undefined}>Year</a>
      </nav>
    </>
  );
  const periodName = isMonth ? (per.isCurrent ? "this month" : `in ${monthName(per.ym, { month: "long" })}`) : per.kind === "3m" ? "last 3 months" : "this year";
  const eyebrow = `${isMonth ? monthName(per.ym) : per.kind === "3m" ? "Last 3 months" : "Year to date"} · ${plainDate(start, { today })} to ${plainDate(end, { today })}`;

  if (!cats.totals.transactions) {
    const hasAccounts = (await q.listAccounts()).accounts.length > 0;
    return (
      <>
        <PageHead title="Spending" eyebrow={eyebrow} actions={actions} />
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
  const change = prevSpent > 0 ? spent - prevSpent : null;
  const totalDelta = change != null ? formatSpendingDelta(change, cur) : null;
  const prevBy = new Map(prev.groups.map((g) => [String(g.key), Number(g.spent)]));
  const groups = cats.groups.filter((g) => Number(g.spent) > 0);
  const max = Math.max(...groups.map((g) => Number(g.spent)), 1);
  const topMerchants = merchants.groups.filter((g) => Number(g.spent) > 0);
  const mMax = Math.max(...topMerchants.map((g) => Number(g.spent)), 1);

  const heroFormatted = moneyWhole(spent, { currency: cur });
  const heroCls = heroSizeClass(heroFormatted);

  // Typical month (one definition, queries.typicalMonth): everything below is hidden when there is none.
  const hasTypical = !!pace?.hasTypical;
  const typCount = pace?.typicalCount ?? 0;
  const typTotal = !hasTypical || !pace ? null : per.isCurrent ? pace.typical[pace.day - 1]?.value ?? 0 : pace.typicalAverage ?? 0;
  const typDelta = hasTypical && pace && typTotal != null ? (pace.current[pace.current.length - 1]?.value ?? spent) - typTotal : null;
  const typSentence =
    typDelta == null
      ? null
      : Math.abs(typDelta) < 1
        ? per.isCurrent ? `On pace with a typical month by ${plainDate(today)}.` : "About the same as a typical month."
        : `${moneyWhole(Math.abs(typDelta), { currency: cur })} ${typDelta < 0 ? "less" : "more"} than a typical month${per.isCurrent ? ` by ${plainDate(today)}` : ""}.`;
  const typNote = !isMonth || !hasTypical ? null : `against the average of your last ${typCount === 1 ? "month" : `${typCount} months`}`;
  const vsHead = isMonth ? (hasTypical ? "Against typical" : null) : per.kind === "3m" ? "vs. prev." : "vs. prev.";
  const typPer = (k: string) => (typSums?.upto.get(k) ?? 0) / Math.max(typCount, 1);
  // "New" only when the category has no spending anywhere in the typical window (not merely none by day N).
  const noTypical = (k: string) => !((typSums?.window.get(k) ?? 0) > 0);

  const byMonth = new Map(monthly.groups.map((g) => [String(g.key), Number(g.spent ?? 0)]));
  const firstWith = months12.findIndex((m) => (byMonth.get(m.ym) ?? 0) > 0);
  const shown = firstWith < 0 ? [] : months12.slice(firstWith);
  const monthlyGroups = shown.map((m) => ({ label: m.label, spending: byMonth.get(m.ym) ?? 0 }));
  const nonZeroMonths = monthlyGroups.filter((m) => m.spending > 0).length;
  const finished = shown.filter((m) => m.ym < curYm);
  const avgMonthly = finished.length ? finished.reduce((t, m) => t + (byMonth.get(m.ym) ?? 0), 0) / finished.length : null;
  const dimBefore = isMonth ? shown.length - 1 : shown.findIndex((m) => m.ym >= start.slice(0, 7));
  const recurringMonthly = Math.abs(Number(rec.monthly_outflow ?? 0));
  const days = isMonth ? (per.isCurrent ? Number(today.slice(8, 10)) : daysInMonth(per.ym)) : spanDays(start, end);
  const showPace = isMonth && pace != null;
  const showTrend = nonZeroMonths >= 2;
  const dayDate = (d: number) => `${per.ym}-${String(d).padStart(2, "0")}`;
  const heroLabel = isMonth ? (per.isCurrent ? "Spent this month" : `Spent in ${monthName(per.ym, { month: "long" })}`) : per.kind === "3m" ? "Spent, last 3 months" : "Spent this year";
  const prevLabel = isMonth ? "last month" : per.kind === "3m" ? "previous 3 months" : "previous year";

  return (
    <>
      <PageHead
        title="Spending"
        eyebrow={eyebrow}
        subtitle="Excludes transfers between your accounts and card payments."
        actions={actions}
      />

      <section className="sec is-strong sp-top">
        <div className="sec-m">
          <h2 className="lab">{heroLabel}</h2>
        </div>
        <div className="sec-b">
          <div className={`figure hero-fig${heroCls ? ` ${heroCls}` : ""}`} title={String(spent)}>
            {heroFormatted}
          </div>
          {isMonth ? (
            typSentence ? <p className="said sp-said">{typSentence}</p> : null
          ) : change != null ? (
            <p className="said sp-said sp-said-np">
              {Math.round(change) === 0
                ? `No change from the ${prevLabel}.`
                : `${moneyWhole(Math.abs(change), { currency: cur })} ${change < 0 ? "less" : "more"} than the ${prevLabel}.`}
            </p>
          ) : null}
          <dl className={`figs${isMonth && !hasTypical ? " n2" : ""}`}>
            {!isMonth || hasTypical ? (
              <div>
                <dt className="lab">Against {prevLabel}</dt>
                <dd className={totalDelta ? (totalDelta.tone === "positive" ? "pos" : totalDelta.tone === "negative" ? "neg" : "muted") : "muted"}>
                  {totalDelta ? totalDelta.text : "—"}
                </dd>
                {change != null && prevSpent > 0 && Math.round(change) !== 0 ? (
                  <dd className="sub">
                    {percent(Math.abs((change / prevSpent) * 100))} {change < 0 ? "less" : "more"}
                    {isMonth && per.isCurrent ? ", same days" : ""}
                  </dd>
                ) : null}
              </div>
            ) : null}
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

      <div className={`sp-grid${showPace || showTrend ? "" : " no-side"}${rec.streams.length ? "" : " no-rec"}`}>
      <section className="sec sp-cat">
        <div className="sec-m"><h2 className="lab">Where it went</h2></div>
        <div className="sec-b">
          <div className="sec-h">
            <h2>By category</h2>
            <span className="meta">{typNote ?? (isMonth ? null : `against the ${prevLabel}`)}</span>
          </div>
          <div className={`sp-cats${vsHead ? "" : " no-vs"}`}>
            <div className="sp-head lab">
              <span>Category</span>
              <span className="sp-hb" />
              <span className="r">Share</span>
              <span className="r">Amount</span>
              {vsHead ? <span className="r">{vsHead}</span> : null}
            </div>
            {groups.map((g) => {
              const v = Number(g.spent);
              const key = String(g.key);
              const cell = isMonth
                ? hasTypical ? againstTypical(v, typPer(key), cur, noTypical(key)) : null
                : prevBy.has(key) ? { ...formatSpendingDelta(v - prevBy.get(key)!, cur), cls: "" } : { text: "New", cls: "sp-new" };
              const color = key === "UNCATEGORIZED" ? "var(--text-3)" : categoryColor(key) ?? "var(--chart-other)";
              return (
                <a
                  key={key}
                  className="sp-row"
                  href={`/transactions?category=${encodeURIComponent(key)}&from=${start}&to=${end}`}
                >
                  <span className="sp-n">
                    {key === "UNCATEGORIZED" ? <span className="chip"><span className="dot dot-uncat" />Uncategorized</span> : <CategoryChip category={key} />}
                  </span>
                  <span className="sp-bar"><i style={{ width: `${(v / max) * 100}%`, background: color }} /></span>
                  <span className="sp-pct num">{percent((v / spent) * 100, { digits: 0 })}</span>
                  <span className="sp-amt"><Amount value={v} currency={cur} /></span>
                  {vsHead ? <span className={`sp-vs num ${cell?.cls ?? ""}`}>{cell ? cell.text : "—"}</span> : null}
                </a>
              );
            })}
            <div className="sp-total">
              <span className="sp-n lab">Total spent</span>
              <span className="sp-bar" />
              <span className="sp-pct num">100%</span>
              <span className="sp-amt"><Amount value={spent} currency={cur} /></span>
              {vsHead ? (
                <span className={`sp-vs num ${isMonth && typTotal != null ? againstTypical(spent, typTotal, cur).cls : ""}`}>
                  {isMonth ? (typTotal != null ? againstTypical(spent, typTotal, cur).text : "—") : totalDelta ? totalDelta.text : "—"}
                </span>
              ) : null}
            </div>
          </div>
        </div>
      </section>

      {showPace || showTrend ? (
        <div className="sp-side">
          {showPace && pace ? (
            <section className={`sec sp-pace${hasTypical && per.isCurrent && pace.day <= daysInMonth(per.ym) * 0.75 ? " is-in" : ""}`}>
              <div className="sec-m"><h2 className="lab">Pace</h2></div>
              <div className="sec-b">
                <div className="sec-h">
                  <h2>{per.isCurrent ? "This month so far" : `${monthName(per.ym, { month: "long" })}, day by day`}</h2>
                  <span className="legend sp-legend">
                    <span><i className="key key-1" />{per.isCurrent ? "This month" : monthName(per.ym, { month: "short" })}</span>
                    {hasTypical ? <span><i className="key key-muted" />Typical</span> : null}
                  </span>
                </div>
                <LineChart
                  height={190}
                  fromZero
                  currency={cur}
                  label={per.isCurrent ? "This month" : monthName(per.ym)}
                  xDays
                  xTicks={4}
                  xTicksNarrow={3}
                  series={pace.current.map((p) => ({ date: dayDate(p.d), value: p.value }))}
                  compare={
                    hasTypical
                      ? { name: "Typical", points: pace.typical.slice(0, daysInMonth(per.ym)).map((p) => ({ date: dayDate(p.d), value: p.value })) }
                      : undefined
                  }
                />
              </div>
            </section>
          ) : null}
          {showTrend ? (
            <section className="sec sp-trend">
              <div className="sec-m"><h2 className="lab">Trend</h2></div>
              <div className="sec-b">
                <div className="sec-h">
                  <h2>Month by month</h2>
                  {avgMonthly != null ? <span className="meta">{moneyWhole(avgMonthly, { currency: cur })} average, finished months</span> : null}
                </div>
                <ColumnChart
                  groups={monthlyGroups}
                  currency={cur}
                  label="Monthly spending"
                  height={190}
                  mode="spending"
                  dimBefore={dimBefore < 0 ? 0 : dimBefore}
                />
              </div>
            </section>
          ) : null}
        </div>
      ) : null}

      <section className="sec sp-merchants">
        <div className="sec-m"><h2 className="lab">Merchants</h2></div>
        <div className="sec-b">
          <div className="sec-h">
            <h2>Top merchants</h2>
            <span className="meta">{periodName}</span>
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
