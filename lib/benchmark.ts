// S&P 500 benchmark series for the Investments comparison line.
//
// One source only: the public FRED CSV below. The URL is built from constants (plus an optional validated start date);
// no user input reaches it. Refresh runs from the scheduled sync, isolated so it can never fail or delay a sync, and
// never throws. Rows live in fin_benchmarks (no agent view; the fin_ prefix keeps it out of query_sql).
import { all, batch, first, sql } from "./db";
import { prefs, localDate, getSetting, setSetting } from "./settings";
import type { Interval } from "./queries";

const FRED_ORIGIN = "https://fred.stlouisfed.org";
const FRED_PATH = "/graph/fredgraph.csv";
const SERIES_ID = "SP500";
const SERIES_KEY = "sp500";

export const BENCHMARK_LABEL = "S&P 500 (price, excludes dividends)";
export const BENCHMARK_ATTRIBUTION = "S&P Dow Jones Indices LLC, S&P 500 [SP500], retrieved from FRED, Federal Reserve Bank of St. Louis";

export const MAX_BODY_BYTES = 1024 * 1024;
export const FETCH_TIMEOUT_MS = 15_000;
export const RETRY_AFTER_MS = 6 * 3_600_000;
const STALE_DAYS = 7;
const MIN_DATE = "1950-01-01";
const OVERLAP_DAYS = 7; // re-fetch this far before the newest stored date (FRED revises recent values)
const ROWS_PER_STATEMENT = 500;
const STATEMENTS_PER_BATCH = 50;
const USER_AGENT = "OpenBursar benchmark fetch";
const ENABLED_KEY = "benchmark.sp500.enabled";
const ATTEMPT_KEY = "benchmark.sp500.last_attempt";

// ---------- setting ----------

export async function getBenchmarkEnabled(): Promise<boolean> {
  return (await getSetting<boolean>(ENABLED_KEY)) !== false;
}
export async function setBenchmarkEnabled(on: boolean): Promise<void> {
  await setSetting(ENABLED_KEY, !!on);
}

// ---------- parse (pure) ----------

export type BenchmarkPoint = { date: string; value: number };
export type ParsedBenchmark = { points: BenchmarkPoint[]; /** "." rows (no trading that day) */ missing: number; /** rows dropped as invalid */ rejected: number };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const NUM_RE = /^\d+(\.\d+)?$/;

/** Arithmetic YYYY-MM-DD check (no Date round-trip: this runs once per CSV row under a tight CPU budget). */
function validDate(s: string): boolean {
  if (!DATE_RE.test(s)) return false;
  const y = +s.slice(0, 4), m = +s.slice(5, 7), d = +s.slice(8, 10);
  if (y < 1900 || y > 2100 || m < 1 || m > 12 || d < 1) return false;
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const dim = m === 2 ? (leap ? 29 : 28) : m === 4 || m === 6 || m === 9 || m === 11 ? 30 : 31;
  return d <= dim;
}
function addDays(date: string, n: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
}

/**
 * Parse the FRED CSV. Throws on a wrong header or when no valid row remains. Never evaluates anything.
 * With allowEmpty, a file with no data rows at all (or only "." rows) returns zero points instead of throwing;
 * rows that were rejected as invalid still throw.
 */
export function parseFredCsv(text: string, opts: { today?: string; allowEmpty?: boolean } = {}): ParsedBenchmark {
  const today = opts.today ?? new Date().toISOString().slice(0, 10);
  const maxDate = addDays(today, 1);
  const lines = text.replace(/^﻿/, "").split(/\r?\n/);
  let i = 0;
  while (i < lines.length && lines[i].trim() === "") i++;
  const header = (lines[i++] ?? "").trim();
  if (header !== `observation_date,${SERIES_ID}` && header !== `DATE,${SERIES_ID}`) throw new Error("unexpected CSV header");
  const byDate = new Map<string, number>();
  let missing = 0, rejected = 0;
  for (; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line === "") continue;
    const parts = line.split(",");
    if (parts.length !== 2) { rejected++; continue; }
    const date = parts[0].trim(), raw = parts[1].trim();
    if (!validDate(date) || date < MIN_DATE || date > maxDate) { rejected++; continue; }
    if (raw === ".") { missing++; continue; }
    const value = NUM_RE.test(raw) ? Number(raw) : NaN;
    if (!Number.isFinite(value) || value <= 0) { rejected++; continue; }
    byDate.set(date, value);
  }
  if (byDate.size === 0 && !(opts.allowEmpty && rejected === 0)) throw new Error("no valid rows in CSV");
  const points = [...byDate].map(([date, value]) => ({ date, value })).sort((a, b) => (a.date < b.date ? -1 : 1));
  return { points, missing, rejected };
}

// ---------- fetch (hardened) ----------

/** The one URL we ever fetch. `since` (YYYY-MM-DD) limits the range for incremental refreshes. */
export function fredUrl(since?: string): string {
  const u = new URL(FRED_PATH, FRED_ORIGIN);
  u.searchParams.set("id", SERIES_ID);
  if (since !== undefined) {
    if (!validDate(since)) throw new Error("invalid start date");
    u.searchParams.set("cosd", since);
  }
  return u.toString();
}

async function readCapped(res: Response, cap: number): Promise<string> {
  const tooBig = () => new Error("response too large");
  if (!res.body) {
    const t = await res.text();
    if (new TextEncoder().encode(t).length > cap) throw tooBig();
    return t;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > cap) { await reader.cancel().catch(() => {}); throw tooBig(); }
    chunks.push(value);
  }
  const buf = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { buf.set(c, off); off += c.byteLength; }
  return new TextDecoder().decode(buf);
}

async function fetchCsv(fetchFn: typeof fetch, since?: string): Promise<string> {
  const res = await fetchFn(fredUrl(since), {
    method: "GET",
    redirect: "error",
    credentials: "omit",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: { "user-agent": USER_AGENT, accept: "text/csv" },
  });
  if (res.redirected) throw new Error("unexpected redirect");
  if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
  return readCapped(res, MAX_BODY_BYTES);
}

// ---------- refresh ----------

const FIRST_FETCH_DAYS = 400; // a first fetch never asks for the full history (CPU budget on the Cloudflare free plan)
const FIRST_FETCH_MIN_DAYS = 14;

/** Start date for the first fetch: cover the portfolio history (minus 14 days), at most 400 days back, at least 14 days. */
async function firstFetchStart(today: string): Promise<string> {
  const earliest = (await first<{ d: string | null }>(sql`select min(date) as d from fin_holding_snapshots`))?.d ?? null;
  const floor = addDays(today, -FIRST_FETCH_DAYS);
  const wanted = earliest && validDate(String(earliest)) ? addDays(String(earliest), -FIRST_FETCH_MIN_DAYS) : floor;
  const start = wanted > floor ? wanted : floor;
  const latest = addDays(today, -FIRST_FETCH_MIN_DAYS);
  return start < latest ? start : latest;
}

type Attempt = { at: number; ok: boolean };
const shortError = (e: unknown) => String((e as Error)?.message ?? e).replace(/\s+/g, " ").slice(0, 100);

async function store(points: BenchmarkPoint[]) {
  const stmts = [];
  for (let i = 0; i < points.length; i += ROWS_PER_STATEMENT) {
    const rows = points.slice(i, i + ROWS_PER_STATEMENT).map((p) => [p.date, p.value]);
    stmts.push(sql`
      insert into fin_benchmarks (series, date, value)
      select ${SERIES_KEY}, json_extract(value, '$[0]'), json_extract(value, '$[1]') from json_each(${JSON.stringify(rows)}) where true
      on conflict (series, date) do update set value = excluded.value`);
  }
  for (let i = 0; i < stmts.length; i += STATEMENTS_PER_BATCH) await batch(stmts.slice(i, i + STATEMENTS_PER_BATCH));
}

/** Fetch new S&P 500 rows if the stored series is behind. Never throws; errors are returned and logged in one short line. */
export async function refreshBenchmark(opts: { fetch?: typeof fetch; force?: boolean } = {}): Promise<{ fetched: boolean; added: number; error?: string }> {
  try {
    if (!(await getBenchmarkEnabled())) return { fetched: false, added: 0 };
    const now = Date.now();
    const { timezone } = await prefs();
    const today = localDate(timezone);
    const newest = (await first<{ d: string | null }>(sql`select max(date) as d from fin_benchmarks where series = ${SERIES_KEY}`))?.d ?? null;
    if (!opts.force) {
      if (newest && newest >= localDate(timezone, -1)) return { fetched: false, added: 0 };
      const last = await getSetting<Attempt>(ATTEMPT_KEY);
      if (last && typeof last.at === "number" && now - last.at < RETRY_AFTER_MS && now >= last.at) return { fetched: false, added: 0 };
    }
    const fetchFn = opts.fetch ?? globalThis.fetch;
    try {
      const csv = await fetchCsv(fetchFn, newest ? addDays(newest, -OVERLAP_DAYS) : await firstFetchStart(today));
      // An empty 200 (weekend/holiday window) is a quiet success: the attempt is recorded, the 6 h throttle applies.
      const { points } = parseFredCsv(csv, { today, allowEmpty: true });
      const before = Number((await first<{ n: number }>(sql`select count(*) as n from fin_benchmarks where series = ${SERIES_KEY}`))?.n ?? 0);
      await store(points);
      const after = Number((await first<{ n: number }>(sql`select count(*) as n from fin_benchmarks where series = ${SERIES_KEY}`))?.n ?? 0);
      await setSetting(ATTEMPT_KEY, { at: now, ok: true } satisfies Attempt);
      return { fetched: true, added: after - before };
    } catch (e) {
      const error = shortError(e);
      console.warn(`benchmark refresh failed: ${error}`);
      await setSetting(ATTEMPT_KEY, { at: now, ok: false } satisfies Attempt).catch(() => {});
      return { fetched: true, added: 0, error };
    }
  } catch (e) {
    const error = shortError(e);
    console.warn(`benchmark refresh failed: ${error}`);
    return { fetched: false, added: 0, error };
  }
}

// ---------- read ----------

/** Start of the bucket containing `date`: day = itself, week = Monday, month = YYYY-MM. */
function bucketKey(date: string, interval: Interval): string {
  if (interval === "day") return date;
  if (interval === "month") return date.slice(0, 7);
  const d = new Date(`${date}T00:00:00Z`);
  const back = (d.getUTCDay() + 6) % 7;
  return addDays(date, -back);
}

export type BenchmarkSeries = {
  available: boolean;
  reason?: "disabled" | "unavailable";
  points: { date: string; value: number }[];
  label: string;
  attribution: string;
};

/** The benchmark rebased so the first point on/after start_date is 100, bucketed like portfolioHistory (last value per bucket). */
export async function benchmarkSeries(o: { series: "sp500"; start_date: string; end_date?: string; interval?: Interval }): Promise<BenchmarkSeries> {
  const base = { label: BENCHMARK_LABEL, attribution: BENCHMARK_ATTRIBUTION };
  const off = (reason: "disabled" | "unavailable"): BenchmarkSeries => ({ available: false, reason, points: [], ...base });
  if (!(await getBenchmarkEnabled())) return off("disabled");
  const interval = o.interval ?? "week";
  const { timezone } = await prefs();
  const newest = (await first<{ d: string | null }>(sql`select max(date) as d from fin_benchmarks where series = ${SERIES_KEY}`))?.d ?? null;
  if (!newest || newest < localDate(timezone, -STALE_DAYS)) return off("unavailable");
  const rows = await all<{ date: string; value: number }>(sql`
    select date, value from fin_benchmarks
    where series = ${SERIES_KEY} and date >= ${o.start_date} ${o.end_date ? sql`and date <= ${o.end_date}` : sql``}
    order by date`);
  if (!rows.length) return off("unavailable");
  const first0 = Number(rows[0].value);
  const last = new Map<string, { date: string; value: number }>();
  for (const r of rows) last.set(bucketKey(String(r.date), interval), { date: String(r.date), value: Math.round((Number(r.value) / first0) * 10000) / 100 });
  return { available: true, points: [...last.values()], ...base };
}
