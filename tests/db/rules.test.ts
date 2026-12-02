// Categorization rules as set-based SQL on D1 (port of scripts/test-rules-queries.mts, plus the sync path).
import { closeDb, count, resetData, seedDemo, startDb, T, W } from "../helpers/db";
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { applyRulesToAll, deleteRuleRow, insertRule, listMerchantCategoryOverrides, listRules, parseRule, setMerchantCategory, setRuleEnabledRow } from "../../lib/rules";
import { syncAll } from "../../lib/sync";
import { CATEGORIES, createCategory, deleteCategory } from "../../lib/categories";
import { bindEnv, getEnv } from "../../lib/db";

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

  test("merchant_exact validation and setMerchantCategory overrides, priority, transfer kind, and reversibility", async () => {
    assert.throws(() => parseRule({ match: { merchant_exact: "Bad\u0007Merchant" }, action: { category: "TRAVEL" } }, BUILTIN), /control characters/);
    assert.throws(() => parseRule({ match: { merchant_exact: "x".repeat(201) }, action: { category: "TRAVEL" } }, BUILTIN), /1 to 200/);
    await assert.rejects(() => setMerchantCategory("  ", "TRAVEL"), /1 to 200/);
    await assert.rejects(() => setMerchantCategory("Bad\u200bName", "TRAVEL"), /control characters/);
    await assert.rejects(() => setMerchantCategory("Bad\u3164Name", "TRAVEL"), /control characters/);
    await assert.rejects(() => setMerchantCategory("Bad\uD800Name", "TRAVEL"), /control characters/);
    await assert.rejects(() => setMerchantCategory("Orbit Cloud Backup", "NON_EXISTENT_CAT"), /Unknown category/);

    // Insert an Apex Brokerage transfer transaction to verify transfer-kind category does NOT set is_transfer: false
    const [acct] = await T`select id, connection_id from fin_accounts where external_id = 'chk' limit 1`;
    await W`
      insert into fin_transactions (connection_id, external_id, account_id, date, amount_cents, currency, description, merchant, category_provider, is_transfer)
      values (${acct.connection_id}, 'apex-xfer-test', ${acct.id}, '2026-11-10', -50000, 'USD', 'APEX BROKERAGE', 'Apex Brokerage', 'TRANSFER_OUT', 1),
             (${acct.connection_id}, 'orbit-xfer-test', ${acct.connection_id ? acct.id : acct.id}, '2026-11-11', -1500, 'USD', 'ORBIT CLOUD BACKUP', 'Orbit Cloud Backup', 'TRANSFER_OUT', 1)`;

    const apexRes = await setMerchantCategory("Apex Brokerage", "TRANSFER_OUT");
    assert.ok(apexRes.ruleId);
    const [apexRule] = await T`select action, priority from fin_rules where id = ${apexRes.ruleId}`;
    assert.deepEqual(JSON.parse(String(apexRule.action)), { category: "TRANSFER_OUT" });
    assert.equal(apexRule.priority, 10);
    const [apexTx] = await T`select category, is_transfer from agent_transactions where id in (select id from fin_transactions where external_id = 'apex-xfer-test')`;
    assert.equal(apexTx.category, "TRANSFER_OUT");
    assert.equal(apexTx.is_transfer, 1);

    // Spend category sets is_transfer: false and wins at priority 10 over broader priority-100 rules
    const orbitRes = await setMerchantCategory("orbit cloud backup", "ENTERTAINMENT");
    assert.ok(orbitRes.ruleId);
    assert.equal(orbitRes.transactions, 1);
    const [orbitTx] = await T`select category, is_transfer from agent_transactions where id in (select id from fin_transactions where external_id = 'orbit-xfer-test')`;
    assert.equal(orbitTx.category, "ENTERTAINMENT");
    assert.equal(orbitTx.is_transfer, 0);

    // Updating the same merchant updates the existing rule in place
    const orbitUpd = await setMerchantCategory("Orbit Cloud Backup", "GENERAL_SERVICES");
    assert.equal(orbitUpd.ruleId, orbitRes.ruleId);
    assert.equal(orbitUpd.transactions, 1);

    const overrides = await listMerchantCategoryOverrides();
    assert.ok(overrides.some((o) => o.merchant === "Orbit Cloud Backup" && o.category === "GENERAL_SERVICES" && o.is_transfer === false && o.matches === 1));
    assert.ok(overrides.some((o) => o.merchant === "Apex Brokerage" && o.category === "TRANSFER_OUT" && o.is_transfer === null && o.matches === 1));

    // Clearing reverts cleanly
    const cleared = await setMerchantCategory("Orbit Cloud Backup", null);
    assert.equal(cleared.ruleId, null);
    assert.equal(cleared.transactions, 1);
    const [orbitRev] = await T`select category, is_transfer from agent_transactions where id in (select id from fin_transactions where external_id = 'orbit-xfer-test')`;
    assert.equal(orbitRev.category, "TRANSFER_OUT");
    assert.equal(orbitRev.is_transfer, 1);

    await setMerchantCategory("Apex Brokerage", null);
    await W`delete from fin_transactions where external_id in ('apex-xfer-test', 'orbit-xfer-test')`;
  });

  test("setMerchantCategory aborts atomically when custom category is deleted between pre-check and batch", async () => {
    const custom = await createCategory({ label: "AI Tools" });
    const beforeRules = Number((await T`select count(*) as n from fin_rules`)[0].n);
    const env = getEnv();
    const origDb = env.DB;
    const hookedDb = new Proxy(origDb, {
      get(target, prop) {
        if (prop === "batch") {
          return async (stmts: Parameters<typeof origDb.batch>[0]) => {
            await origDb.prepare("delete from fin_categories where key = ?").bind(custom.key).run();
            return origDb.batch(stmts);
          };
        }
        const v = (target as unknown as Record<string | symbol, unknown>)[prop];
        return typeof v === "function" ? (v as (...args: unknown[]) => unknown).bind(target) : v;
      },
    });
    bindEnv({ ...env, DB: hookedDb });
    try {
      await assert.rejects(
        () => setMerchantCategory("Vector AI", custom.key),
        /CHECK constraint failed/i,
      );
    } finally {
      bindEnv(env);
    }
    assert.equal(Number((await T`select count(*) as n from fin_rules`)[0].n), beforeRules);
  });

  test("deleteCategory cleans up exact-merchant override is_transfer without orphaning or locking transfer state", async () => {
    const [acct] = await T`select id, connection_id from fin_accounts where external_id = 'chk' limit 1`;
    await W`
      insert into fin_transactions (connection_id, external_id, account_id, date, amount_cents, currency, description, merchant, category_provider, is_transfer)
      values (${acct.connection_id}, 'orbit-del-cat-test', ${acct.id}, '2026-11-12', -1500, 'USD', 'ORBIT CLOUD BACKUP', 'Orbit Cloud Backup', 'TRANSFER_OUT', 1)`;

    const customSpendA = await createCategory({ label: "Cloud Tools A" });
    const r1 = await setMerchantCategory("Orbit Cloud Backup", customSpendA.key);
    assert.ok(r1.ruleId);
    const [txOverridden] = await T`select category, is_transfer from agent_transactions where id in (select id from fin_transactions where external_id = 'orbit-del-cat-test')`;
    assert.equal(txOverridden.category, customSpendA.key);
    assert.equal(txOverridden.is_transfer, 0);

    // Delete custom category without reassignment -> exact-merchant override rule is deleted (no orphaned {"is_transfer": false} rule)
    const delNoReassign = await deleteCategory(customSpendA.key);
    assert.equal(delNoReassign.rules, 1);
    assert.equal((await T`select count(*) as n from fin_rules where id = ${r1.ruleId}`)[0].n, 0);
    const [txReverted] = await T`select category, is_transfer from agent_transactions where id in (select id from fin_transactions where external_id = 'orbit-del-cat-test')`;
    assert.equal(txReverted.category, "TRANSFER_OUT");
    assert.equal(txReverted.is_transfer, 1);

    // Delete custom category with reassignTo: "TRANSFER_OUT" -> rule reassigned and $.is_transfer removed
    const customSpendB = await createCategory({ label: "Cloud Tools B" });
    const r2 = await setMerchantCategory("Orbit Cloud Backup", customSpendB.key);
    assert.ok(r2.ruleId);
    const delToTransfer = await deleteCategory(customSpendB.key, { reassignTo: "TRANSFER_OUT" });
    assert.equal(delToTransfer.rules, 1);
    const [reassignedRule] = await T`select action from fin_rules where id = ${r2.ruleId}`;
    assert.deepEqual(JSON.parse(String(reassignedRule.action)), { category: "TRANSFER_OUT" });
    const [txTransfer] = await T`select category, is_transfer from agent_transactions where id in (select id from fin_transactions where external_id = 'orbit-del-cat-test')`;
    assert.equal(txTransfer.category, "TRANSFER_OUT");
    assert.equal(txTransfer.is_transfer, 1);

    await setMerchantCategory("Orbit Cloud Backup", null);
    await W`delete from fin_transactions where external_id = 'orbit-del-cat-test'`;
  });

  test("matchSql treats empty/whitespace merchant like null and falls back to description", async () => {
    const [acct] = await T`select id, connection_id from fin_accounts where external_id = 'chk' limit 1`;
    await W`
      insert into fin_transactions (connection_id, external_id, account_id, date, amount_cents, currency, description, merchant, category_provider, is_transfer)
      values (${acct.connection_id}, 'empty-merchant-exact', ${acct.id}, '2026-11-13', -2500, 'USD', 'HARBOR HOSTING', '', 'TRANSFER_OUT', 1),
             (${acct.connection_id}, 'ws-merchant-exact', ${acct.id}, '2026-11-14', -2500, 'USD', 'HARBOR HOSTING', '   ', 'TRANSFER_OUT', 1)`;

    const res = await setMerchantCategory("Harbor Hosting", "GENERAL_SERVICES");
    assert.ok(res.ruleId);
    assert.equal(res.transactions, 2);
    const rows = await T`select category, is_transfer from agent_transactions where id in (select id from fin_transactions where external_id in ('empty-merchant-exact', 'ws-merchant-exact'))`;
    assert.equal(rows.length, 2);
    for (const r of rows) {
      assert.equal(r.category, "GENERAL_SERVICES");
      assert.equal(r.is_transfer, 0);
    }

    await setMerchantCategory("Harbor Hosting", null);
    await W`delete from fin_transactions where external_id in ('empty-merchant-exact', 'ws-merchant-exact')`;
  });
});
