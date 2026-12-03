// Pure date and period maths for Spending and the shared "typical month". No database access: every month
// boundary is derived from a household-local date string (queries.ts passes `today` in the household timezone).

const pad = (n: number) => String(n).padStart(2, "0");

/** `ym` (YYYY-MM) moved by `n` calendar months. */
export function shiftMonth(ym: string, n: number): string {
  const d = new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)) - 1 + n, 1));
  return d.toISOString().slice(0, 7);
}

export function daysInMonth(ym: string): number {
  return new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).getUTCDate();
}

/** `date` moved by `n` calendar months, the day clamped to the target month's length (Mar 31 - 1 month = Feb 28). */
export function shiftDateMonths(date: string, n: number): string {
  const ym = shiftMonth(date.slice(0, 7), n);
  return `${ym}-${pad(Math.min(Number(date.slice(8, 10)), daysInMonth(ym)))}`;
}

export const TYPICAL_MONTHS = 3;

/**
 * THE definition of a typical month, used by Overview and Spending alike: the mean spending of the previous three
 * calendar months (before `anchorYm`) that have any spending. At least one such month is needed. Transfers and
 * out-of-scope accounts are excluded by the SQL that builds `spentByMonth`; this only picks and averages the months.
 */
export function pickTypical(spentByMonth: ReadonlyMap<string, number>, anchorYm: string) {
  const window = Array.from({ length: TYPICAL_MONTHS }, (_, i) => shiftMonth(anchorYm, i - TYPICAL_MONTHS));
  const months = window.filter((m) => (spentByMonth.get(m) ?? 0) > 0);
  const count = months.length;
  const average = count ? months.reduce((s, m) => s + (spentByMonth.get(m) ?? 0), 0) / count : null;
  return { window, windowStart: `${window[0]}-01`, windowEnd: `${window[TYPICAL_MONTHS - 1]}-${pad(daysInMonth(window[TYPICAL_MONTHS - 1]))}`, months, count, average };
}

export type SpendingPeriod = {
  kind: "month" | "3m" | "year";
  /** Only for kind "month": the viewed calendar month and whether it is the current one. */
  ym: string;
  isCurrent: boolean;
  start: string;
  end: string;
  /** The span the comparison column and "against" figure use. */
  prevStart: string;
  prevEnd: string;
};

const YM = /^(\d{4})-(0[1-9]|1[0-2])$/;

/**
 * ?period=month&month=YYYY-MM | ?period=3m | ?period=year. Old ?days=30|90|365 links map to this month, 3m and year.
 * Anything invalid, or a month after the current one, falls back to the current month; a month before `earliestYm`
 * (the first month with any spending) falls back to that month.
 */
export function parseSpendingPeriod(sp: Record<string, string | undefined>, today: string, earliestYm?: string | null): SpendingPeriod {
  const curYm = today.slice(0, 7);
  let kind: SpendingPeriod["kind"] = "month";
  let ym = curYm;
  if (sp.period === "3m" || sp.period === "year" || sp.period === "month") {
    kind = sp.period;
    if (kind === "month" && sp.month && YM.test(sp.month) && sp.month <= curYm && sp.month >= "2000-01") ym = sp.month;
    if (kind === "month" && earliestYm && earliestYm <= curYm && ym < earliestYm) ym = earliestYm;
  } else if (sp.days === "90") kind = "3m";
  else if (sp.days === "365") kind = "year";

  if (kind === "month") {
    const isCurrent = ym === curYm;
    const end = isCurrent ? today : `${ym}-${pad(daysInMonth(ym))}`;
    const pym = shiftMonth(ym, -1);
    // Against last month: this month so far is held to the same days of last month; a finished month to the whole of last month.
    const prevEnd = isCurrent ? `${pym}-${pad(Math.min(Number(today.slice(8, 10)), daysInMonth(pym)))}` : `${pym}-${pad(daysInMonth(pym))}`;
    return { kind, ym, isCurrent, start: `${ym}-01`, end, prevStart: `${pym}-01`, prevEnd };
  }
  if (kind === "3m") {
    // The current month so far and the two before it, held to the same span three months earlier.
    return { kind, ym: curYm, isCurrent: true, start: `${shiftMonth(curYm, -2)}-01`, end: today, prevStart: `${shiftMonth(curYm, -5)}-01`, prevEnd: shiftDateMonths(today, -3) };
  }
  return { kind, ym: curYm, isCurrent: true, start: `${today.slice(0, 4)}-01-01`, end: today, prevStart: `${Number(today.slice(0, 4)) - 1}-01-01`, prevEnd: shiftDateMonths(today, -12) };
}

/** The link that selects a period (what the tabs and the stepper point at). */
export function spendingHref(kind: SpendingPeriod["kind"], ym?: string): string {
  if (kind === "month") return ym ? `/spending?period=month&month=${ym}` : "/spending";
  return `/spending?period=${kind}`;
}
