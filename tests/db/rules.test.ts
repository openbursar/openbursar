// Categorization rules as set-based SQL on D1 (port of scripts/test-rules-queries.mts, plus the sync path).
import { closeDb, count, resetData, seedDemo, startDb, T, W } from "../helpers/db";
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { applyRulesToAll, deleteRuleRow, insertRule, listRules, parseRule, setRuleEnabledRow } from "../../lib/rules";
import { syncAll } from "../../lib/sync";
import { CATEGORIES } from "../../lib/categories";

const BUILTIN = Object.entries(CATEGORIES).map(([key, v]) => ({ key, label: v.label }));

let wholeFoodsId = "";
before(async () => { await startDb(); await resetData(); await seedDemo(); });
after(closeDb);

const catCount = async (merchant: string, category: string) =>
  Number((await T`select count(*) as n from agent_transactions where merchant = ${merchant} and category = ${category}`)[0].n);

describe("rules", () => {
  test("setup: a user category exists on one Whole Foods transaction", async () => {
    wholeFoodsId = String((await T`select id from fin_transactions where merchant = 'Whole Foods' limit 1`)[0].id);
    await W`update fin_transactions set category_user = 'MEDICAL' where id = ${wholeFoodsId}`;
  });

  test("lower priority number wins; category_user is never overwritten; provider transfer flag is never overwritten", async () => {
    await insertRule(parseRule({ match: { merchant_contains: "whole foods" }, action: { category: "PERSONAL_CARE" } }, BUILTIN));
    await insertRule(parseRule({ name: "higher-priority", match: { merchant_contains: "whole" }, action: { category: "HOME_IMPROVEMENT" }, priority: 50 }, BUILTIN));
    await insertRule(parseRule({ name: "untransfer", match: { merchant_contains: "payment thank you" }, action: { is_transfer: false } }, BUILTIN));
    const changed = await applyRulesToAll();
    assert.ok(changed > 0);
    const total = Number((await T`select count(*) as n from fin_transactions where merchant = 'Whole Foods'`)[0].n);
    assert.equal(await catCount("Whole Foods", "HOME_IMPROVEMENT"), total - 1, "priority 50 beats 100 everywhere except the user-categorised one");
    assert.equal((await T`select category from agent_transactions where id = ${wholeFoodsId}`)[0].category, "MEDICAL");
    assert.equal((await T`select category_user from fin_transactions where id = ${wholeFoodsId}`)[0].category_user, "MEDICAL");

    const pt = await T`select is_transfer, count(*) as n from agent_transactions where merchant = 'Payment Thank You' group by 1`;
    assert.equal(pt.length, 1);
    assert.equal(pt[0].is_transfer, 0, "a rule un-marks the provider's transfer");
    assert.equal((await T`select is_transfer from fin_transactions where merchant = 'Payment Thank You' limit 1`)[0].is_transfer, 1, "provider value untouched");
  });

  test("a second application changes nothing; disabling and deleting restore the lower-priority result", async () => {
    assert.equal(await applyRulesToAll(), 0, "idempotent: only changed rows are written");
    const rules = await listRules();
    const untransfer = rules.find((r) => r.name === "untransfer")!;
    assert.ok(untransfer.matches > 0, "match counts are computed in SQL");
    await setRuleEnabledRow(untransfer.id, false);
    await applyRulesToAll();
    assert.equal((await T`select is_transfer from agent_transactions where merchant = 'Payment Thank You' limit 1`)[0].is_transfer, 1);
    await deleteRuleRow(rules.find((r) => r.name === "higher-priority")!.id);
    await applyRulesToAll();
    const total = Number((await T`select count(*) as n from fin_transactions where merchant = 'Whole Foods'`)[0].n);
    assert.equal(await catCount("Whole Foods", "PERSONAL_CARE"), total - 1);
  });

  test("amount range is compared in cents on the signed amount", async () => {
    await insertRule(parseRule({ name: "amz", match: { merchant_contains: "amazon", amount_min: -50, amount_max: -10 }, action: { category: "ENTERTAINMENT" } }, BUILTIN));
    await applyRulesToAll();
    const inRange = Number((await T`select count(*) as n from fin_transactions where merchant = 'Amazon' and amount_cents between -5000 and -1000`)[0].n);
    const got = Number((await T`select count(*) as n from fin_transactions where category_rule = 'ENTERTAINMENT'`)[0].n);
    assert.ok(got > 0);
    assert.equal(got, inRange);
  });

  test("the sync path applies rules to the rows it wrote, in the same sync", async () => {
    await W`update fin_transactions set category_rule = null, is_transfer_rule = null`;
    await W`update fin_connections set cursor = null`;
    const [r] = await syncAll("refresh");
    assert.deepEqual(r.errors, []);
    const total = Number((await T`select count(*) as n from fin_transactions where merchant = 'Whole Foods'`)[0].n);
    assert.equal(await catCount("Whole Foods", "PERSONAL_CARE"), total - 1);
    assert.equal((await T`select category_user from fin_transactions where id = ${wholeFoodsId}`)[0].category_user, "MEDICAL");
  });

  test("an empty match is rejected (never 'everything'), and an empty-match row in the table matches nothing", async () => {
    assert.throws(() => parseRule({ match: {}, action: { category: "FOOD_AND_DRINK" } }, BUILTIN), /at least one condition/);
    await W`insert into fin_rules (id, name, match, action) values (${crypto.randomUUID()}, 'sneaky', '{}', '{"category":"TRAVEL"}')`;
    const before = await count("transactions", "category_rule = 'TRAVEL'");
    await applyRulesToAll();
    assert.equal(await count("transactions", "category_rule = 'TRAVEL'"), before);
  });

  test("account_id and provider_category conditions", async () => {
    const acct = String((await T`select id from fin_accounts where external_id = 'chk' limit 1`)[0].id);
    await insertRule(parseRule({ name: "acct-cat", match: { account_id: acct.toUpperCase(), provider_category: "FOOD_AND_DRINK" }, action: { category: "TRAVEL" }, priority: 10 }, BUILTIN));
    await applyRulesToAll();
    const expected = Number((await T`select count(*) as n from fin_transactions where account_id = ${acct} and category_provider = 'FOOD_AND_DRINK'`)[0].n);
    assert.equal(await count("transactions", `category_rule = 'TRAVEL' and account_id = '${acct}'`), expected);
    assert.ok(expected > 0);
  });
});
