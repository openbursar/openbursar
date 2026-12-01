// S&P 500 benchmark: refresh (stubbed fetch, hardening, backoff), series read, scheduled-sync isolation, agent isolation.
import { closeDb, resetData, seedDemo, startDb, T, W, daysAgo } from "../helpers/db";
import { test, describe, before, beforeEach, after, afterEach } from "node:test";
import assert from "node:assert/strict";
import { getEnv, readonlyQuery, type ExecutionContext } from "../../lib/db";
import { setSetting } from "../../lib/settings";
import { runScheduledSync } from "../../lib/sync";
import { AGENT_VIEWS } from "../../lib/sql-sandbox";
import { benchmarkSeries, getBenchmarkEnabled, refreshBenchmark, setBenchmarkEnabled, BENCHMARK_ATTRIBUTION, BENCHMARK_LABEL } from "../../lib/benchmark";

before(startDb);
beforeEach(async () => { await resetData(); await W`delete from fin_benchmarks`; });
after(closeDb);

const URL_OK = "https://fred.stlouisfed.org/graph/fredgraph.csv?id=SP500";
const URL_FIRST = `${URL_OK}&cosd=${daysAgo(400)}`; // first fetch with no snapshots: today - 400
const csvFor = (days: number[], base = 6000) => "observation_date,SP500\n" + days.map((n, i) => `${daysAgo(n)},${base + i}`).join("\n") + "\n";
type Call = { url: string; init?: RequestInit };
function stub(respond: () => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fn = (async (url: string | URL | Request, init?: RequestInit) => { calls.push({ url: String(url), init }); return respond(); }) as unknown as typeof fetch;
  return { fn, calls };
}
const ok = (body: string) => () => new Response(body, { status: 200 });
const stored = async () => Number((await T`select count(*) as n from fin_benchmarks`)[0].n);
const insertRows = async (rows: [number, number][]) => { for (const [d, v] of rows) await W`insert into fin_benchmarks (series, date, value) values ('sp500', ${daysAgo(d)}, ${v})`; };

describe("refreshBenchmark", () => {
  test("refresh with a stubbed fetch stores rows; the request is the hard-coded FRED URL with redirect error", async () => {
    const s = stub(ok(csvFor([4, 3, 2, 1])));
    const r = await refreshBenchmark({ fetch: s.fn });
    assert.deepEqual(r, { fetched: true, added: 4 });
    assert.equal(await stored(), 4);
    assert.equal(s.calls.length, 1);
    assert.equal(s.calls[0].url, URL_FIRST);
    assert.equal(s.calls[0].init?.redirect, "error");
    assert.equal(s.calls[0].init?.credentials, "omit");
    assert.ok(s.calls[0].init?.signal instanceof AbortSignal);
  });

  test("request headers: exact user-agent, no authorization or cookie", async () => {
    const s = stub(ok(csvFor([2, 1])));
    await refreshBenchmark({ fetch: s.fn });
    const h = new Headers(s.calls[0].init?.headers);
    assert.equal(h.get("user-agent"), "OpenBursar benchmark fetch");
    assert.equal(h.get("authorization"), null);
    assert.equal(h.get("cookie"), null);
    assert.equal(h.get("proxy-authorization"), null);
  });

  describe("first-fetch window", () => {
    const snap = async (daysBack: number) => {
      await seedDemo();
      await W`delete from fin_holding_snapshots`;
      const [a] = await T`select id from fin_accounts limit 1`;
      const [sec] = await T`select id from fin_securities limit 1`;
      await W`insert into fin_holding_snapshots (account_id, security_id, date) values (${a.id}, ${sec.id}, ${daysAgo(daysBack)})`;
    };
    const firstUrl = async () => {
      const s = stub(ok(csvFor([2, 1])));
      await refreshBenchmark({ fetch: s.fn });
      return s.calls[0].url;
    };
    test("no snapshots: today - 400", async () => { assert.equal(await firstUrl(), `${URL_OK}&cosd=${daysAgo(400)}`); });
    test("snapshots from 3 years ago: today - 400", async () => { await snap(1095); assert.equal(await firstUrl(), `${URL_OK}&cosd=${daysAgo(400)}`); });
    // earliest - 14 = today - 16 here; the min() against today - 14 keeps the window at least 14 days wide.
    test("snapshots from 2 days ago: window is at least 14 days (min of earliest - 14 and today - 14)", async () => { await snap(2); assert.equal(await firstUrl(), `${URL_OK}&cosd=${daysAgo(16)}`); });
    test("snapshots from today: today - 14", async () => { await snap(0); assert.equal(await firstUrl(), `${URL_OK}&cosd=${daysAgo(14)}`); });
    test("snapshots from 100 days ago: earliest - 14", async () => { await snap(100); assert.equal(await firstUrl(), `${URL_OK}&cosd=${daysAgo(114)}`); });
  });

  test("an empty 200 on the first fetch is a quiet success: no error, attempt recorded, throttled for 6 hours", async () => {
    const s = stub(ok("observation_date,SP500\n"));
    assert.deepEqual(await refreshBenchmark({ fetch: s.fn }), { fetched: true, added: 0 });
    assert.deepEqual(await refreshBenchmark({ fetch: s.fn }), { fetched: false, added: 0 });
    assert.equal(s.calls.length, 1);
  });

  test("a second refresh the same day makes no fetch call", async () => {
    const s = stub(ok(csvFor([4, 3, 2, 1])));
    await refreshBenchmark({ fetch: s.fn });
    const again = await refreshBenchmark({ fetch: s.fn });
    assert.deepEqual(again, { fetched: false, added: 0 });
    assert.equal(s.calls.length, 1);
  });

  test("when the newest row is old the next fetch is incremental (cosd) and upserts without duplicating", async () => {
    await insertRows([[30, 5000], [20, 5100]]);
    const s = stub(ok(csvFor([20, 19, 18, 1], 5100)));
    const r = await refreshBenchmark({ fetch: s.fn });
    assert.equal(r.added, 3);
    assert.equal(await stored(), 5);
    assert.equal(s.calls[0].url, `${URL_OK}&cosd=${daysAgo(27)}`);
  });

  test("disabled makes no fetch call", async () => {
    await setBenchmarkEnabled(false);
    const s = stub(ok(csvFor([1])));
    assert.deepEqual(await refreshBenchmark({ fetch: s.fn }), { fetched: false, added: 0 });
    assert.deepEqual(await refreshBenchmark({ fetch: s.fn, force: true }), { fetched: false, added: 0 });
    assert.equal(s.calls.length, 0);
    assert.equal(await getBenchmarkEnabled(), false);
    await setBenchmarkEnabled(true);
    assert.equal(await getBenchmarkEnabled(), true);
  });

  test("the setting defaults to enabled when unset", async () => {
    assert.equal(await getBenchmarkEnabled(), true);
  });

  const failures: [string, () => Response | Promise<Response>, RegExp][] = [
    ["a redirect response", () => new Response(null, { status: 302, headers: { location: "https://evil.example/" } }), /HTTP 302/],
    ["a redirect rejected by fetch (redirect: error)", () => { throw new TypeError("fetch failed: redirect mode is set to error"); }, /redirect/],
    ["a non-200", () => new Response("nope", { status: 500 }), /HTTP 500/],
    ["a body over 1 MiB", () => new Response("observation_date,SP500\n" + "x".repeat(1024 * 1024 + 1), { status: 200 }), /too large/],
    ["a timeout", () => { throw new DOMException("The operation timed out.", "TimeoutError"); }, /timed out/],
    ["a wrong header", () => new Response("date,price\n2026-01-01,1\n", { status: 200 }), /header/],
  ];
  for (const [name, respond, msg] of failures) {
    test(`hardening: ${name} returns an error, stores nothing new and does not throw`, async () => {
      await insertRows([[40, 5000]]);
      const s = stub(respond);
      const r = await refreshBenchmark({ fetch: s.fn });
      assert.equal(r.added, 0);
      assert.match(r.error ?? "", msg);
      assert.equal(await stored(), 1);
      assert.equal(s.calls.length, 1);
      assert.ok(s.calls[0].url.startsWith("https://fred.stlouisfed.org/graph/fredgraph.csv?id=SP500"));
      assert.equal(s.calls[0].init?.redirect, "error");
    });
  }

  test("a body over 1 MiB is cut off while streaming, even without a Content-Length", async () => {
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(c) { pulled++; c.enqueue(new Uint8Array(256 * 1024)); if (pulled > 1000) c.close(); },
    });
    const s = stub(() => new Response(body, { status: 200 }));
    const r = await refreshBenchmark({ fetch: s.fn });
    assert.match(r.error ?? "", /too large/);
    assert.ok(pulled < 20, `read ${pulled} chunks`);
  });

  test("failure backoff: after a failure a second refresh within 6 hours makes no fetch call", async () => {
    const s = stub(() => new Response("nope", { status: 503 }));
    const first = await refreshBenchmark({ fetch: s.fn });
    assert.ok(first.error);
    const second = await refreshBenchmark({ fetch: s.fn });
    assert.deepEqual(second, { fetched: false, added: 0 });
    assert.equal(s.calls.length, 1);
    // 7 hours later it tries again.
    await setSetting("benchmark.sp500.last_attempt", { at: Date.now() - 7 * 3_600_000, ok: false });
    await refreshBenchmark({ fetch: s.fn });
    assert.equal(s.calls.length, 2);
  });

  test("force bypasses the throttle", async () => {
    const s = stub(ok(csvFor([2, 1])));
    await refreshBenchmark({ fetch: s.fn });
    await refreshBenchmark({ fetch: s.fn, force: true });
    assert.equal(s.calls.length, 2);
  });
});

describe("benchmarkSeries", () => {
  const req = (o: Partial<Parameters<typeof benchmarkSeries>[0]> = {}) => benchmarkSeries({ series: "sp500", start_date: daysAgo(20), ...o });

  test("normalises so the first point on/after start_date is 100, with label and attribution", async () => {
    await insertRows([[30, 4000], [10, 5000], [9, 5500], [8, 4500], [1, 6000]]);
    const r = await req({ interval: "day", start_date: daysAgo(15) });
    assert.equal(r.available, true);
    assert.equal(r.reason, undefined);
    assert.deepEqual(r.points.map((p) => p.value), [100, 110, 90, 120]);
    assert.equal(r.points[0].date, daysAgo(10));
    assert.equal(r.label, BENCHMARK_LABEL);
    assert.equal(r.label, "S&P 500 (price, excludes dividends)");
    assert.equal(r.attribution, BENCHMARK_ATTRIBUTION);
    assert.equal(r.attribution, "S&P Dow Jones Indices LLC, S&P 500 [SP500], retrieved from FRED, Federal Reserve Bank of St. Louis");
  });

  test("rounds to 2 decimals and honours end_date", async () => {
    await insertRows([[10, 3], [9, 4], [1, 10]]);
    const r = await req({ interval: "day", end_date: daysAgo(5) });
    assert.deepEqual(r.points.map((p) => p.value), [100, 133.33]);
  });

  test("buckets by interval, taking the last value in each bucket (Monday weeks, YYYY-MM months)", async () => {
    // 14 consecutive days ending yesterday, value = 100 + index
    const rows: [number, number][] = Array.from({ length: 14 }, (_, i) => [14 - i, 100 + i]);
    await insertRows(rows);
    const day = await req({ interval: "day" });
    assert.equal(day.points.length, 14);
    const week = await req({ interval: "week" });
    const mondays = new Set(rows.map(([d]) => { const dt = new Date(daysAgo(d) + "T00:00:00Z"); return daysAgo(d) && new Date(dt.getTime() - ((dt.getUTCDay() + 6) % 7) * 86400_000).toISOString().slice(0, 10); }));
    assert.equal(week.points.length, mondays.size);
    assert.equal(week.points.at(-1)!.date, daysAgo(1));
    assert.equal(week.points.at(-1)!.value, 113);
    const month = await req({ interval: "month" });
    const months = new Set(rows.map(([d]) => daysAgo(d).slice(0, 7)));
    assert.equal(month.points.length, months.size);
    assert.equal(month.points.at(-1)!.value, 113);
    // the default interval is week, like portfolioHistory
    assert.deepEqual((await req()).points, week.points);
  });

  test("available=false with reason disabled when the setting is off (stored rows stay)", async () => {
    await insertRows([[2, 5000], [1, 5100]]);
    await setBenchmarkEnabled(false);
    const r = await req();
    assert.deepEqual([r.available, r.reason, r.points], [false, "disabled", []]);
    assert.equal(r.label, BENCHMARK_LABEL);
    assert.equal(await stored(), 2);
  });

  test("available=false with reason unavailable when there is no data or none in range", async () => {
    const none = await req();
    assert.deepEqual([none.available, none.reason, none.points], [false, "unavailable", []]);
    await insertRows([[3, 5000], [2, 5100]]);
    const out = await req({ start_date: daysAgo(0) });
    assert.deepEqual([out.available, out.reason, out.points], [false, "unavailable", []]);
  });

  test("available=false when the newest point is more than 7 days old (stale feed); rows stay stored", async () => {
    await insertRows([[30, 5000], [8, 5100]]);
    const stale = await req({ start_date: daysAgo(40) });
    assert.deepEqual([stale.available, stale.reason, stale.points], [false, "unavailable", []]);
    assert.equal(await stored(), 2);
    await insertRows([[7, 5200]]);
    const fresh = await req({ start_date: daysAgo(40), interval: "day" });
    assert.equal(fresh.available, true);
    assert.equal(fresh.points.length, 3);
  });
});

describe("scheduled sync and agent isolation", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = realFetch; });

  test("the scheduled sync still succeeds when the benchmark fetch rejects", async () => {
    const urls: string[] = [];
    globalThis.fetch = (async (u: string | URL | Request) => { urls.push(String(u)); throw new Error("FRED is down"); }) as typeof fetch;
    await seedDemo();
    await W`delete from fin_sync_runs`;
    const pending: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => { pending.push(p); }, passThroughOnException() {} } as unknown as ExecutionContext;
    const result = await runScheduledSync(getEnv(), ctx, { inline: true });
    assert.deepEqual(result, { dispatched: 0, inline: 1 });
    const settled = await Promise.allSettled(pending);
    assert.ok(settled.every((s) => s.status === "fulfilled"), JSON.stringify(settled));
    const [run] = await T`select ok from fin_sync_runs where kind = 'cron'`;
    assert.equal(run.ok, 1);
    assert.deepEqual(urls, [URL_FIRST]);
    assert.equal(await stored(), 0);
  });

  test("a scheduled sync with zero connections still refreshes the benchmark and stores rows", async () => {
    const s = stub(ok(csvFor([4, 3, 2, 1])));
    globalThis.fetch = s.fn;
    const pending: Promise<unknown>[] = [];
    const ctx = { waitUntil: (p: Promise<unknown>) => { pending.push(p); }, passThroughOnException() {} } as unknown as ExecutionContext;
    const result = await runScheduledSync(getEnv(), ctx, { inline: true });
    assert.deepEqual(result, { dispatched: 0, inline: 0 });
    await Promise.allSettled(pending);
    assert.equal(s.calls.length, 1);
    assert.equal(await stored(), 4);
  });

  test("query_sql cannot read fin_benchmarks and it is not an agent view", async () => {
    await insertRows([[1, 5000]]);
    await assert.rejects(() => readonlyQuery("select * from fin_benchmarks"));
    await assert.rejects(() => readonlyQuery("select * from main.fin_benchmarks"));
    assert.ok(!(AGENT_VIEWS as readonly string[]).some((v) => v.includes("benchmark")));
  });
});
