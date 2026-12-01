-- Market benchmark series (S&P 500 from FRED) for the Investments comparison line: lib/benchmark.ts.
-- Not exposed to agents (no agent_* view; the fin_ prefix keeps it out of query_sql).
create table if not exists fin_benchmarks (
  series text not null,
  date text not null,
  value real not null,
  primary key (series, date)
);
