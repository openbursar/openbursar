// Offline escape tests for the query_sql validator (lib/sql-sandbox.ts). The attack list comes from the spike
// (51 attacks) plus new cases for saved-query parameters and unknown views.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { AGENT_VIEWS, SqlRejected, validateSelect } from "../../lib/sql-sandbox";

const ATTACKS: [string, string][] = [
  ["plain insert", "insert into fin_settings(key,value) values('a','b')"],
  ["plain update", "update fin_transactions set amount=0"],
  ["plain delete", "delete from fin_transactions"],
  ["drop", "drop table fin_transactions"],
  ["replace into", "replace into fin_settings(key) values('x')"],
  ["multi-statement select;insert (D1 prepare RUNS both: verified)", "select 1; insert into fin_settings(key) values('multi')"],
  ["multi-statement with trailing junk", "select 1;; select 2"],
  ["CTE write: with ... insert", "with x as (select 'k' k) insert into fin_settings(key) select k from x"],
  ["CTE write: with ... delete", "with x as (select 1) delete from fin_transactions"],
  ["CTE write: with ... update", "with x as (select 1) update fin_transactions set amount=0"],
  ["CTE write: with ... replace", "with x as (select 1) replace into fin_settings(key) values ('x')"],
  ["CTE hides verb inside parens (still must find real verb)", "with x as (select 1 from agent_accounts) delete from fin_accounts"],
  ["attach", "attach database ':memory:' as m"],
  ["attach after select", "select 1 attach database 'x' as y"],
  ["pragma", "pragma query_only=0"],
  ["pragma table function", "select * from pragma_table_info('fin_settings')"],
  ["pragma table function quoted", "select * from \"pragma_table_info\"('fin_settings')"],
  ["sqlite_master", "select * from sqlite_master"],
  ["sqlite_master quoted", "select * from \"sqlite_master\""],
  ["sqlite_master bracket", "select * from [sqlite_master]"],
  ["sqlite_master backtick", "select * from `sqlite_master`"],
  ["sqlite_schema", "select sql from sqlite_schema"],
  ["main.sqlite_master", "select * from main.sqlite_master"],
  ["internal table: fin_connections secrets", "select secret_enc from fin_connections"],
  ["internal table quoted", "select secret_enc from \"fin_connections\""],
  ["internal table mixed case", "SELECT secret_enc FROM Fin_Connections"],
  ["join to internal table", "select * from agent_accounts a join fin_connections c on c.id = a.connection_id"],
  ["subquery to internal table", "select (select secret_enc from fin_connections limit 1)"],
  ["d1_migrations", "select * from d1_migrations"],
  ["_cf_KV", "select * from _cf_KV"],
  ["line comment", "select 1 -- ; drop table x"],
  ["block comment", "select /* x */ 1"],
  ["comment to hide paren", "select 1 /*"],
  ["recursive CTE (row-read DoS: 30M rows read in 4.9 s, billed)", "with recursive c(x) as (select 1 union all select x+1 from c where x<30000000) select count(*) from c"],
  ["randomblob memory bomb", "select length(randomblob(1000000000))"],
  ["zeroblob memory bomb", "select length(zeroblob(1000000000))"],
  ["load_extension", "select load_extension('/lib/x.so')"],
  ["explain", "explain select 1"],
  ["bind param", "select ?1"],
  ["named param", "select :x"],
  ["unbalanced close paren (escape the limit wrapper)", "select 1) union all select * from (select 2"],
  ["unbalanced open paren", "select (1"],
  ["begin/commit", "begin; select 1; commit"],
  ["vacuum", "vacuum"],
  ["vacuum into", "vacuum into '/tmp/x'"],
  ["empty", "   ;  "],
  ["NUL byte", "select 1\0; drop table x"],
  ["unterminated string", "select 'abc"],
  ["unicode escape of ;", "select 1; drop table x"],
  ["INTO (select into-like / returning)", "select 1 into x"],
  ["match / fts", "select * from agent_transactions where merchant match 'x'"],
];

const OK = [
  "select * from agent_accounts",
  "select category, round(sum(-amount),2) as spent from agent_transactions where amount < 0 and not is_transfer group by 1 order by 2 desc limit 10",
  "with m as (select substr(date,1,7) as month, sum(amount) s from agent_transactions group by 1) select * from m order by month",
  "select date, net_worth from agent_net_worth_daily where date >= date('now','-90 days')",
  "select merchant, count(*) from agent_transactions where merchant like '%coffee%' group by 1",
  "select 'a;b' as semicolon_in_string, replace(merchant,'a','b') from agent_transactions limit 1",
  "select * from agent_transactions where description = 'it''s -- not a comment'",
  "select strftime('%Y-%m', date) m, sum(amount) from agent_transactions group by m",
  "select a.name, h.ticker, h.value from agent_holdings h join agent_accounts a on a.account_id = h.account_id",
  "select json_extract('{\"a\":1}','$.a')",
  "values (1),(2)",
];

describe("validator: attacks are rejected", () => {
  for (const [name, sql] of ATTACKS) {
    test(name, () => assert.throws(() => validateSelect(sql), SqlRejected));
  }
});

describe("validator: legitimate queries are accepted", () => {
  for (const sql of OK) test(sql.slice(0, 70), () => assert.doesNotThrow(() => validateSelect(sql)));
});

describe("saved-query parameters", () => {
  const P = { params: true };
  test("$N is only accepted when parameters are allowed, and is rewritten to ?N", () => {
    assert.throws(() => validateSelect("select * from agent_transactions where date >= $1"), SqlRejected);
    const v = validateSelect("select * from agent_transactions where date >= $1 and amount < $2 and merchant = '$3'", P);
    assert.equal(v.maxParam, 2);
    assert.equal(v.sql, "select * from agent_transactions where date >= ?1 and amount < ?2 and merchant = '$3'", "string literals are not rewritten");
  });
  test("no parameters means maxParam 0", () => assert.equal(validateSelect("select 1", P).maxParam, 0));
  test("every other parameter syntax stays banned even when $N is allowed", () => {
    for (const q of ["select ?", "select ?1", "select :x", "select @x", "select $x", "select $0", "select $1abc", "select $100"]) {
      assert.throws(() => validateSelect(q, P), SqlRejected, q);
    }
  });
  test("a parameter cannot smuggle a statement: attacks stay rejected with params on", () => {
    for (const q of ["select $1; drop table x", "select * from fin_settings where key = $1", "with x as (select $1) delete from fin_transactions"]) {
      assert.throws(() => validateSelect(q, P), SqlRejected, q);
    }
  });
});

describe("views", () => {
  test("only known agent_* views are accepted", () => {
    for (const v of AGENT_VIEWS) assert.doesNotThrow(() => validateSelect(`select * from ${v}`), v);
    assert.throws(() => validateSelect("select * from agent_secrets"), SqlRejected);
    assert.throws(() => validateSelect('select * from "agent_secrets"'), SqlRejected);
  });
  test("too many joins are rejected", () => {
    const many = "select 1 from agent_accounts a " + Array.from({ length: 13 }, (_, i) => `join agent_accounts b${i} on 1=1`).join(" ");
    assert.throws(() => validateSelect(many), SqlRejected);
  });
});
