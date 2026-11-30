// Integration test for rules + saved queries against a local Postgres with demo data (see work/rules-and-queries.md).
//   npx tsx --env-file=.env.local scripts/test-rules-queries.mts
import { db } from "../lib/db";
import { applyRulesToAll, parseRule } from "../lib/rules";
import { readonlyQuery } from "../lib/db";
import { validateQueryInput, runSavedQuery } from "../lib/saved-queries";

const sql = db();
let fails = 0;
const ok = (name: string, cond: boolean, extra?: unknown) => { console.log(cond ? "PASS" : "FAIL", name, extra ?? ""); if (!cond) fails++; };

// ---- rules ----
await sql`delete from fin.rules`; await sql`update fin.transactions set category_user = null, category_rule = null, is_transfer_rule = null`;
const [wf] = await sql`select id from fin.transactions where merchant = 'Whole Foods' limit 1`;
await sql`update fin.transactions set category_user = 'MEDICAL' where id = ${wf.id}`;
const r1 = parseRule({ match: { merchant_contains: "whole foods" }, action: { category: "PERSONAL_CARE" } });
await sql`insert into fin.rules (name, match, action, priority) values (${r1.name}, ${sql.json(r1.match as never)}, ${sql.json(r1.action as never)}, 100)`;
const r2 = parseRule({ match: { merchant_contains: "whole" }, action: { category: "HOME_IMPROVEMENT" }, priority: 50 });
await sql`insert into fin.rules (name, match, action, priority) values ('higher-priority', ${sql.json(r2.match as never)}, ${sql.json(r2.action as never)}, 50)`;
const r3 = parseRule({ match: { merchant_contains: "payment thank you" }, action: { is_transfer: false } });
await sql`insert into fin.rules (name, match, action) values ('untransfer', ${sql.json(r3.match as never)}, ${sql.json(r3.action as never)})`;
console.log("changed", await applyRulesToAll());
const cat = await sql`select category, count(*)::int n from agent.transactions where merchant = 'Whole Foods' group by 1`;
console.log(cat);
ok("priority 50 rule wins over 100", cat.some((c) => c.category === "HOME_IMPROVEMENT" && c.n === 77));
ok("category_user never overwritten", (await sql`select category from agent.transactions where id = ${wf.id}`)[0].category === "MEDICAL");
ok("category_user column intact", (await sql`select category_user from fin.transactions where id = ${wf.id}`)[0].category_user === "MEDICAL");
const pt = await sql`select is_transfer, count(*)::int n from agent.transactions where merchant = 'Payment Thank You' group by 1`;
ok("rule un-marks provider transfer", pt.length === 1 && pt[0].is_transfer === false, pt);
ok("provider is_transfer untouched", (await sql`select is_transfer from fin.transactions where merchant = 'Payment Thank You' limit 1`)[0].is_transfer === true);
await sql`update fin.rules set enabled = false where name = 'untransfer'`; await applyRulesToAll();
ok("disabling restores provider transfer", (await sql`select is_transfer from agent.transactions where merchant = 'Payment Thank You' limit 1`)[0].is_transfer === true);
await sql`delete from fin.rules where name = 'higher-priority'`; await applyRulesToAll();
ok("deleting rule falls to next", (await sql`select count(*)::int n from agent.transactions where merchant='Whole Foods' and category='PERSONAL_CARE'`)[0].n === 77);
// amount filter
const r4 = parseRule({ match: { merchant_contains: "amazon", amount_min: -50, amount_max: -10 }, action: { category: "ENTERTAINMENT" } });
await sql`insert into fin.rules (name, match, action) values ('amz', ${sql.json(r4.match as never)}, ${sql.json(r4.action as never)})`; await applyRulesToAll();
const [{ n: inRange }] = await sql`select count(*)::int n from fin.transactions where merchant='Amazon' and amount between -50 and -10`;
const [{ n: got }] = await sql`select count(*)::int n from fin.transactions where category_rule='ENTERTAINMENT'`;
ok("amount range", inRange === got && got > 0, { inRange, got });
// sync path: re-run demo sync, rules applied to upserted rows
const { syncAll } = await import("../lib/sync");
await sql`update fin.transactions set category_rule = null, is_transfer_rule = null`;
await sql`update fin.connections set cursor = null`; console.log(JSON.stringify((await syncAll("refresh")).map(r=>r.transactions)));
ok("sync applies rules", (await sql`select count(*)::int n from fin.transactions where category_rule='PERSONAL_CARE'`)[0].n === 78);
ok("sync keeps category_user", (await sql`select category_user from fin.transactions where id = ${wf.id}`)[0].category_user === "MEDICAL");
let threw = ""; try { parseRule({ match: {}, action: { category: "FOOD_AND_DRINK" } }); } catch (e) { threw = (e as Error).message; }
ok("empty match rejected", !!threw, threw);

// ---- saved query security ----
const bad = async (name: string, s: string) => {
  let err = ""; try { await readonlyQuery(s); } catch (e) { err = (e as Error).message; }
  ok(name, !!err, err.slice(0, 80));
};
await bad("cannot read fin schema", "select * from fin.settings");
await bad("cannot read fin.connections secrets", "select secret_enc from fin.connections");
await bad("cannot write (insert)", "with x as (insert into fin.rules(name) values ('x') returning 1) select * from x");
await bad("cannot delete via cte", "with x as (delete from agent.transactions returning 1) select * from x");
await bad("cannot drop", "select 1; drop table fin.rules");
const sq = (sqlText: string, params: unknown[]) => ({ slug: "t_inj", title: "t", description: "", sql: sqlText, params, expose_as_tool: false, show_on_dashboard: false });
const inj = "'; drop table fin.rules; --";
const q = await validateQueryInput(sq("select $1::text as v, $2::numeric as n, count(*) as c from transactions where merchant = $1", [
  { name: "m", type: "text", required: true }, { name: "n", type: "number", required: false, default: 5 }]));
const res = await runSavedQuery(q, { m: inj });
ok("injection value echoed inertly", res.rows[0].v === inj && res.rows[0].c === 0, res.rows[0]);
ok("fin.rules still exists", (await sql`select to_regclass('fin.rules') as t`)[0].t !== null);
let e2 = ""; try { await runSavedQuery(q, { m: "x", n: "abc" }); } catch (e) { e2 = (e as Error).message; }
ok("bad number rejected", !!e2, e2);
let e3 = ""; try { await validateQueryInput(sq("select * from fin.settings", [])); } catch (e) { e3 = (e as Error).message; }
ok("save-time validation rejects fin read", !!e3, e3);
let e4 = ""; try { await validateQueryInput(sq("select $2::text", [{ name: "a", type: "text" }])); } catch (e) { e4 = (e as Error).message; }
ok("save-time rejects $2 w/ one param", !!e4, e4);
let e5 = ""; try { await runSavedQuery(q, {}); } catch (e) { e5 = (e as Error).message; }
ok("missing required param", !!e5, e5);
let e6 = ""; try { await readonlyQuery("select pg_sleep(8)"); } catch (e) { e6 = (e as Error).message; }
ok("timeout enforced", /timeout/i.test(e6), e6);

console.log(fails ? `${fails} FAILURES` : "ALL PASS");
await sql`delete from fin.rules`; await sql`update fin.transactions set category_user = null, category_rule = null, is_transfer_rule = null`;
await sql.end();
process.exit(fails ? 1 : 0);
