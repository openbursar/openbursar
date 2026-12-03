import type { C } from "../ctx";
import { benchmarkSeries, type BenchmarkSeries } from "@/lib/benchmark";
import { portfolioReturnSeries, type PortfolioReturnResult } from "@/lib/portfolio-return";
import * as q from "@/lib/queries";
import { localDate, prefs } from "@/lib/settings";
import { moneyWhole, percent, plainDate } from "@/lib/format";
import { alignBenchmarkComparison } from "../../ui/benchmark";
import { formatSinceMonth, InvestmentsChart } from "../../ui/benchmark-chart";
import { Amount, EmptyState, formatGainLoss, heroSizeClass, holdingLabel, PageHead, summarizePortfolioTotals } from "../../ui/ui";

const SLOT: Record<string, number> = { equity: 1, etf: 2, "mutual fund": 3, "fixed income": 4, cash: 5, cryptocurrency: 6 };
const CLASS: Record<string, string> = {
  equity: "Stocks",
  etf: "ETFs",
  "mutual fund": "Mutual funds",
  "fixed income": "Bonds",
  cash: "Cash",
  cryptocurrency: "Crypto",
  derivative: "Derivatives",
  other: "Other",
};
const cls = (k: unknown) => CLASS[String(k)] ?? String(k);
const slotColor = (k: unknown) => `var(--chart-${SLOT[String(k)] ?? "other"})`;

function gainToneClass(tone: "positive" | "negative" | "neutral"): string {
  if (tone === "positive") return "pos";
  if (tone === "negative") return "neg";
  return "muted";
}

function renderGainCell(gain: number | null, currency: string) {
  if (gain == null || Number.isNaN(gain)) return <span className="muted">—</span>;
  const g = formatGainLoss(gain, { currency });
  return (
    <span className={gainToneClass(g.tone)}>
      {g.parts.sign}{g.parts.whole}{g.parts.cents ? <i className="ct">{g.parts.cents}</i> : null}
    </span>
  );
}

const RANGES = [["1m", 30], ["3m", 91], ["6m", 182], ["1y", 365], ["all", 100000]] as const;
const DAY_FMT = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const formatSinceDay = (d: string) => { const t = new Date(`${d}T00:00:00Z`); return Number.isNaN(t.getTime()) ? null : DAY_FMT.format(t); };

export async function InvestmentsPage(c: C) {
  const { baseCurrency: cur, timezone } = await prefs();
  const [pos, byType, hist, act, divs] = await Promise.all([
    q.holdings(),
    q.holdings({ group_by: "security_type" }),
    q.portfolioHistory({ interval: "day" }),
    q.investmentActivity({ limit: 8 }),
    q.dividendIncome(),
  ]);

  if (!pos.rows.length) {
    return (
      <>
        <PageHead title="Investments" />
        <EmptyState
          title="No investment accounts connected"
          body="Connect a brokerage or retirement account to see holdings and allocation."
          action={<a className="btn btn-primary" href="/setup">Connect account</a>}
        />
      </>
    );
  }

  const series = hist.series.map((p) => ({ date: String(p.date), value: Number(p.value) }));
  const range = RANGES.find(([k]) => k === c.req.query("range"))?.[0] ?? "1y";
  const days = RANGES.find(([k]) => k === range)![1];
  const today = localDate(timezone);
  const cutoff = localDate(timezone, -days);
  const inRange = series.filter((p) => p.date >= cutoff);
  // A range with fewer than two points cannot draw a line: show the full history and mark ALL, not the range asked for.
  const shortRange = inRange.length < 2;
  const chartSeries = shortRange ? series : inRange;
  const activeRange = shortRange ? "all" : range;
  const sinceLabel = (d: string) => (range === "1m" || range === "3m" ? formatSinceDay(d) : formatSinceMonth(d));
  let bench: BenchmarkSeries | null = null;
  let portfolioReturn: PortfolioReturnResult | null = null;
  if (chartSeries.length >= 2) {
    const start_date = chartSeries[0].date;
    const end_date = chartSeries[chartSeries.length - 1].date;
    try {
      [bench, portfolioReturn] = await Promise.all([
        benchmarkSeries({ series: "sp500", start_date, end_date, interval: "day" }).catch(() => null),
        portfolioReturnSeries({ start_date, end_date, interval: "day" }).catch(() => null),
      ]);
    } catch {
      bench = null;
      portfolioReturn = null;
    }
  }
  const activeReturn = portfolioReturn && portfolioReturn.points.length >= 2 ? portfolioReturn : null;
  const aligned = bench?.available
    ? alignBenchmarkComparison(activeReturn ? activeReturn.points : chartSeries, bench.points)
    : null;
  let lede: string | null = null;
  if (activeReturn?.mode === "twr") {
    const pts = activeReturn.points;
    const twrPct = aligned
      ? aligned.portfolioPct
      : pts[0].value > 0
        ? ((pts[pts.length - 1].value / pts[0].value) - 1) * 100
        : 0;
    const startLabel = sinceLabel(aligned ? aligned.portfolio[0].date : pts[0].date);
    lede = `Time-weighted return ${percent(twrPct, { sign: true, digits: 1 })}${startLabel ? ` since ${startLabel}` : ""}.`;
  } else if (chartSeries.length >= 2) {
    const endPt = chartSeries[chartSeries.length - 1];
    const alignedStartDate = aligned?.portfolio[0].date;
    const startPt = (alignedStartDate ? chartSeries.find((p) => p.date === alignedStartDate) : undefined) ?? chartSeries[0];
    const change = endPt.value - startPt.value;
    const spanDays = (Date.parse(`${endPt.date}T00:00:00Z`) - Date.parse(`${startPt.date}T00:00:00Z`)) / 86400_000;
    const startLabel = sinceLabel(startPt.date);
    const periodPhrase = startLabel && (spanDays < 330 || spanDays > 400) ? `since ${startLabel}` : "over the past year";
    lede =
      Math.round(change) === 0
        ? `No change ${periodPhrase}.`
        : `${change > 0 ? "Up" : "Down"} ${moneyWhole(Math.abs(change), { currency: cur })}${startPt.value ? ` (${percent(Math.abs((change / startPt.value) * 100))})` : ""} ${periodPhrase}.`;
  }
  const total = Number(pos.total_value);
  const { totalCostBasis, unrealizedGain: portfolioGain, noBasisCount: noBasis } = summarizePortfolioTotals(pos.rows);

  // Live value minus the last snapshot taken before today. Deposits, withdrawals and account changes are in it.
  const baseSnap = [...series].reverse().find((p) => p.date < today) ?? null;
  const snapChange = baseSnap ? total - baseSnap.value : null;
  const snapPct = snapChange != null && baseSnap && baseSnap.value > 0 ? (snapChange / baseSnap.value) * 100 : null;
  const snapGain = snapChange != null ? formatGainLoss(snapChange, { currency: cur, whole: true }) : null;
  const gainPct = portfolioGain != null && totalCostBasis ? (portfolioGain / totalCostBasis) * 100 : null;
  const asOf = pos.rows.map((r) => (r.as_of ? String(r.as_of).slice(0, 10) : "")).sort().pop() || null;

  const heroFormatted = moneyWhole(total, { currency: cur });
  const heroCls = heroSizeClass(heroFormatted);
  const totalGainFmt = formatGainLoss(portfolioGain, { currency: cur, whole: true });

  // Group holdings by account preserving value order.
  type HoldingRow = (typeof pos.rows)[number];
  const accountMap = new Map<string, { id: string; name: string; institution: string | null; rows: HoldingRow[]; totalValue: number; totalGain: number; hasGain: boolean }>();
  for (const r of pos.rows) {
    const id = String(r.account_id ?? r.account ?? "unknown");
    const name = String(r.account ?? "Account");
    const institution = r.institution ? String(r.institution) : null;
    let group = accountMap.get(id);
    if (!group) {
      group = { id, name, institution, rows: [], totalValue: 0, totalGain: 0, hasGain: false };
      accountMap.set(id, group);
    }
    group.rows.push(r);
    group.totalValue += Number(r.value);
    if (r.unrealized_gain != null) {
      group.totalGain += Number(r.unrealized_gain);
      group.hasGain = true;
    }
  }
  const accountGroups = Array.from(accountMap.values());
  const holdingCount = pos.rows.length;

  return (
    <>
      <PageHead title="Investments" eyebrow={asOf ? `Holdings as of ${plainDate(asOf)}` : undefined} />

      <section className="sec is-strong iv-top">
        <div className="sec-m">
          <h2 className="lab">Portfolio value</h2>
          {lede ? <p className="said">{lede}</p> : null}
        </div>
        <div className="sec-b">
          <div className="hero-row">
            <div className={`figure hero-fig${heroCls ? ` ${heroCls}` : ""}`} title={String(total)}>
              {heroFormatted}
            </div>
          </div>
          {series.length >= 14 ? (
            <nav className="ranges iv-rng" aria-label="Range">
              {RANGES.map(([k]) => (
                <a key={k} href={`/investments?range=${k}`} aria-current={k === activeRange ? "true" : undefined}>
                  {k.toUpperCase()}
                </a>
              ))}
            </nav>
          ) : null}
          <InvestmentsChart series={chartSeries} currency={cur} bench={bench} portfolioReturn={portfolioReturn} />
          <dl className="figs n2 iv-figs">
            <div>
              <dt className="lab">Cost basis</dt>
              <dd>{totalCostBasis != null ? moneyWhole(totalCostBasis, { currency: cur }) : "—"}</dd>
            </div>
            <div>
              <dt className="lab">Unrealized gain</dt>
              <dd className={gainToneClass(totalGainFmt.tone)}>{totalGainFmt.text}</dd>
              {gainPct != null ? <dd className="sub desk-only">{percent(gainPct, { sign: true, digits: 1 })} on cost basis</dd> : null}
            </div>
            {snapGain && baseSnap ? (
              <div className="desk-only">
                <dt className="lab">Change since {plainDate(baseSnap.date, { today })}</dt>
                <dd className={gainToneClass(snapGain.tone)}>{snapGain.text}</dd>
                <dd className="sub">{snapPct != null ? `${percent(snapPct, { sign: true, digits: 2 })}, ` : ""}including transfers and account changes</dd>
              </div>
            ) : null}
            <div className="desk-only">
              <dt className="lab">Dividends this year</dt>
              <dd>{divs.total != null ? moneyWhole(divs.total, { currency: cur }) : "—"}</dd>
            </div>
          </dl>
        </div>
      </section>

      <div className={`iv-grid${act.activity.length ? "" : " no-act"}`}>
      <section className="sec iv-mix">
        <div className="sec-m"><h2 className="lab">Mix</h2></div>
        <div className="sec-b">
          <div className="sec-h">
            <h2>Allocation</h2>
            <span className="meta">
              {moneyWhole(total, { currency: cur })} in {byType.rows.length} asset {byType.rows.length === 1 ? "class" : "classes"}
            </span>
          </div>
          <div className="iv-bar" role="img" aria-label={byType.rows.map((r) => `${cls(r.key)} ${percent(Number(r.allocation_pct))}`).join(", ")}>
            {byType.rows.map((r) => (
              <i
                key={String(r.key)}
                style={{ flex: Math.max(Number(r.value), 0.01), background: slotColor(r.key) }}
                title={`${cls(r.key)}: ${moneyWhole(Number(r.value), { currency: cur })}`}
              />
            ))}
          </div>
          <table className="iv-tbl iv-al">
            <thead>
              <tr>
                <th>Asset class</th>
                <th className="r">Share</th>
                <th className="r">Value</th>
              </tr>
            </thead>
            <tbody>
              {byType.rows.map((r) => (
                <tr key={String(r.key)}>
                  <td>
                    <span className="iv-sq" style={{ background: slotColor(r.key) }} />
                    {cls(r.key)}
                  </td>
                  <td className="r">{percent(Number(r.allocation_pct), { digits: 0 })}</td>
                  <td className="r am"><Amount value={Number(r.value)} currency={cur} /></td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="iv-tot">
                <td>Total</td>
                <td className="r">100%</td>
                <td className="r am"><Amount value={total} currency={cur} /></td>
              </tr>
            </tfoot>
          </table>
        </div>
      </section>

      <section className="sec iv-holdings">
        <div className="sec-m"><h2 className="lab">Positions</h2></div>
        <div className="sec-b">
          <div className="sec-h"><h2>Holdings</h2></div>

          <div className="only-desktop">
            <table className="iv-tbl iv-hold">
              <thead>
                <tr>
                  <th>Holding</th>
                  <th className="r c-q">Quantity</th>
                  <th className="r c-p">Price</th>
                  <th className="r c-v">Value</th>
                  <th className="r c-g">Gain or loss</th>
                  <th className="r c-s">Share</th>
                </tr>
              </thead>
              <tbody>
                {accountGroups.map((grp) => {
                  const grpGain = grp.hasGain ? formatGainLoss(grp.totalGain, { currency: cur }) : null;
                  return (
                    <>
                      <tr key={`gh-${grp.id}`} className="iv-gh">
                        <td colSpan={3}>
                          <span className="lab iv-gl">{grp.name}</span>
                          {grp.institution ? <span className="iv-gi">{grp.institution}</span> : null}
                        </td>
                        <td className="r iv-gt"><Amount value={grp.totalValue} currency={cur} /></td>
                        <td className={`r iv-gt${grpGain ? ` ${gainToneClass(grpGain.tone)}` : " muted"}`}>
                          {grp.hasGain ? renderGainCell(grp.totalGain, cur) : "—"}
                        </td>
                        <td />
                      </tr>
                      {grp.rows.map((r, i) => {
                        const hl = holdingLabel(r);
                        const cash = hl.cash;
                        const gain = cash || r.unrealized_gain == null ? null : Number(r.unrealized_gain);
                        return (
                          <tr key={`${grp.id}-${i}`}>
                            <td>
                              <span className="iv-tk">{hl.ticker}</span>
                              <span className="iv-nm">{hl.name}</span>
                            </td>
                            <td className="r am">
                              {!cash && r.quantity != null ? Number(r.quantity).toLocaleString("en-US", { maximumFractionDigits: 4 }) : "—"}
                            </td>
                            <td className="r am">
                              {r.price != null ? <Amount value={Number(r.price)} currency={cur} /> : "—"}
                            </td>
                            <td className="r am"><Amount value={Number(r.value)} currency={cur} /></td>
                            <td className="r am">{renderGainCell(gain, cur)}</td>
                            <td className="r am">{percent(Number(r.allocation_pct), { digits: 0 })}</td>
                          </tr>
                        );
                      })}
                    </>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="iv-tot">
                  <td colSpan={3}>Total · {holdingCount} {holdingCount === 1 ? "holding" : "holdings"}</td>
                  <td className="r iv-gt"><Amount value={total} currency={cur} /></td>
                  <td className="r iv-gt">{renderGainCell(portfolioGain, cur)}</td>
                  <td className="r am">100%</td>
                </tr>
              </tfoot>
            </table>
          </div>

          <div className="only-phone">
            {accountGroups.map((grp) => (
              <div key={`ph-${grp.id}`}>
                <div className="gh">
                  <span className="lab">{grp.name}</span>
                  <span className="tot"><Amount value={grp.totalValue} currency={cur} /></span>
                </div>
                <ul className="iv-hl">
                  {grp.rows.map((r, i) => {
                    const hl = holdingLabel(r);
                    const cash = hl.cash;
                    const gain = cash || r.unrealized_gain == null ? null : Number(r.unrealized_gain);
                    const qty = !cash && r.quantity != null ? Number(r.quantity).toLocaleString("en-US", { maximumFractionDigits: 4 }) : null;
                    return (
                      <li key={`${grp.id}-p-${i}`}>
                        <span className="iv-a">
                          <b>{hl.ticker}</b>
                          <i>{percent(Number(r.allocation_pct), { digits: 0 })}</i>
                        </span>
                        <span className="iv-v"><Amount value={Number(r.value)} currency={cur} /></span>
                        <span className="iv-b">
                          <em>{hl.name || hl.ticker}</em>
                          {qty != null ? <s>{qty} sh</s> : null}
                        </span>
                        <span className="iv-g">{renderGainCell(gain, cur)}</span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
            <div className="grand">
              <span className="lab">Total · {holdingCount} {holdingCount === 1 ? "holding" : "holdings"}</span>
              <span className="figure"><Amount value={total} currency={cur} /></span>
            </div>
          </div>

          {noBasis > 0 ? (
            <div className="iv-foot">
              <p className="muted">
                Excludes {noBasis} {noBasis === 1 ? "position" : "positions"} without cost basis from gain totals.
              </p>
            </div>
          ) : null}
        </div>
      </section>

      {act.activity.length > 0 ? (
        <section className="sec iv-act">
          <div className="sec-m"><h2 className="lab">Activity</h2></div>
          <div className="sec-b">
            <div className="sec-h"><h2>Recent activity</h2></div>
            <ul className="led">
              {act.activity.map((a) => {
                const title = a.description
                  ? String(a.description)
                  : [a.type ? String(a.type) : null, a.ticker ? holdingLabel({ ticker: a.ticker }).ticker : null].filter(Boolean).join(" ") || "Activity";
                return (
                  <li key={String(a.id)}>
                    <div>
                      <div className="t">{title}</div>
                      <div className="s">
                        {plainDate(String(a.date))}
                        {a.account ? ` · ${String(a.account)}` : ""}
                      </div>
                    </div>
                    <span className="amt">
                      <Amount value={a.amount != null ? Number(a.amount) : null} currency={String(a.currency ?? cur)} base={cur} />
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
        </section>
      ) : null}
      </div>
    </>
  );
}
