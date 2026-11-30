#!/usr/bin/env bash
# What does D1 itself allow, with NO validator in front? (deployed worker, owner-gated /api/spike/probe/raw)
cd "$(dirname "$0")"
run() { echo "--- [$1] $2"; ./p.sh "raw?mode=$1" "$2" | head -c 420; }
run pragma "insert into fin_settings(key,value) values ('qo_test','1')"
run plain  "insert into fin_settings(key,value) values ('plain_test','1')"
run pragma "with x as (select 'cte_test' k) insert into fin_settings(key,value) select k,'1' from x"
run plain  "select key from fin_settings"
run plain  "attach database ':memory:' as m"
run plain  "select name, type from sqlite_master where type='table' limit 3"
run plain  "select * from pragma_table_info('fin_settings')"
run plain  "select 1; select 2"
run plain  "pragma query_only"
run plain  "pragma writable_schema=1"
run plain  "select load_extension('x')"
run plain  "delete from fin_settings where key in ('qo_test','plain_test','cte_test')"
run exec   "select 1; select 2"
