// K1: owner-defined categories (migration 0011, lib/categories.ts) on D1 (npm test) and node:sqlite (npm run test:node).
import { closeDb, resetData, seedDemo, startDb, T, W } from "../helpers/db";
import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openNodeSqlite } from "../../lib/runtime/node-sqlite";
import { migrate } from "../../lib/runtime/migrate";
import { batch, bindEnv, getEnv, readonlyQuery } from "../../lib/db";
import { CATEGORIES, categoryColor, categoryLabel } from "../../lib/categories";
import {
  categoryLookup, createCategory, deleteCategory, deleteCategoryStatements, listCategories, reorderCategories, updateCategory, MAX_CUSTOM_CATEGORIES,
} from "../../lib/categories";
import { applyRulesAllSql, applyRulesToAll, insertRule, listRules, parseRule } from "../../lib/rules";
import { AGENT_VIEWS } from "../../lib/sql-sandbox";

before(async () => { await startDb(); await resetData(); await seedDemo(); });
after(closeDb);
const clearCustom = async () => { await W`delete from fin_rules`; await W`update fin_transactions set category_user = null, category_rule = null`; await W`delete from fin_categories where builtin = 0`; };
beforeEach(clearCustom);

const BUILTIN_KINDS: Record<string, string> = { INCOME: "income", TRANSFER_IN: "transfer", TRANSFER_OUT: "transfer" };

describe("migration 0011", () => {
  test("seeds the 17 built-ins with the right kinds and slots, grouped by kind in position order", async () => {
    const cats = await listCategories();
    assert.equal(cats.length, 17);
    assert.deepEqual(new Set(cats.map((c) => c.key)), new Set(Object.keys(CATEGORIES)));
    for (const c of cats) {
      assert.equal(c.builtin, true);
      assert.equal(c.label, CATEGORIES[c.key].label, c.key);
      assert.equal(c.slot, CATEGORIES[c.key].slot, c.key);
      assert.equal(c.kind, BUILTIN_KINDS[c.key] ?? "spend", c.key);
    }
    const kinds = cats.map((c) => c.kind);
    assert.deepEqual(kinds, [...kinds].sort((a, b) => ["spend", "income", "transfer"].indexOf(a) - ["spend", "income", "transfer"].indexOf(b)), "grouped spend, income, transfer");
    assert.equal(cats[13].key, "UNCATEGORIZED", "UNCATEGORIZED is last among spend");
    assert.deepEqual(cats.slice(0, 13).map((c) => c.key), Object.keys(CATEGORIES).filter((k) => k !== "UNCATEGORIZED" && !(k in BUILTIN_KINDS)), "spend keeps the CATEGORIES order");
  });

  test("on a database with existing transactions, every row is backfilled reviewed", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "k1-mig-"));
    const scratch = openNodeSqlite(":memory:");
    try {
      for (const f of readdirSync("migrations").filter((f) => f.endsWith(".sql") && !f.startsWith("0011"))) cpSync(path.join("migrations", f), path.join(dir, f));
      const first = await migrate(scratch, dir);
      assert.ok(!first.some((f) => f.startsWith("0011")));
      await scratch.prepare("insert into fin_connections (id, provider, external_id) values ('c1', 'demo', 'x')").run();
      await scratch.prepare("insert into fin_accounts (id, connection_id, external_id, name, type) values ('a1', 'c1', 'x', 'n', 'depository')").run();
      for (const i of [1, 2, 3]) await scratch.prepare("insert into fin_transactions (connection_id, external_id, account_id, date, amount_cents) values ('c1', ?, 'a1', '2026-01-01', -100)").bind(`t${i}`).run();
      cpSync("migrations/0011_categories.sql", path.join(dir, "0011_categories.sql"));
      assert.deepEqual(await migrate(scratch, dir), ["0011_categories.sql"]);
      const rows = (await scratch.prepare("select reviewed_at from fin_transactions").all<{ reviewed_at: string | null }>()).results;
      assert.equal(rows.length, 3);
      assert.ok(rows.every((r) => typeof r.reviewed_at === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(r.reviewed_at)), "all backfilled, in updated_at's format");
      await scratch.prepare("insert into fin_transactions (connection_id, external_id, account_id, date, amount_cents) values ('c1', 't4', 'a1', '2026-01-02', -5)").run();
      assert.equal((await scratch.prepare("select reviewed_at from fin_transactions where external_id = 't4'").first<{ reviewed_at: string | null }>())!.reviewed_at, null, "new rows arrive unreviewed");
    } finally { scratch.close(); rmSync(dir, { recursive: true, force: true }); }
  });

  test("the node migrator applies the real migrations directory, gaps and all, in order (0011 after 0008)", async () => {
    const scratch = openNodeSqlite(":memory:");
    try {
      const applied = await migrate(scratch);
      const files = readdirSync("migrations").filter((f) => f.endsWith(".sql")).sort();
      assert.deepEqual(applied, files);
      assert.ok(applied.indexOf("0011_categories.sql") > applied.indexOf("0008_data.sql"));
      for (const gap of ["0007", "0009", "0010"]) assert.ok(!applied.some((f) => f.startsWith(gap)), `${gap} stays unused`);
      const names = (await scratch.prepare("select name from d1_migrations order by id").all<{ name: string }>()).results.map((r) => r.name);
      assert.deepEqual(names, files);
      assert.equal(Number((await scratch.prepare("select count(*) as n from fin_categories").first<{ n: number }>())!.n), 17);
    } finally { scratch.close(); }
  });
});

describe("lookups", () => {
  test("categoryLookup matches categoryLabel / categoryColor for built-ins and knows custom keys", async () => {
    const custom = await createCategory({ label: "Pet care", slot: 3 });
    const inc = await createCategory({ label: "Side gig", kind: "income" });
    const look = categoryLookup(await listCategories());
    for (const k of [...Object.keys(CATEGORIES), null, undefined, "SOMETHING_ELSE"]) {
      assert.equal(look.label(k), categoryLabel(k), String(k));
      assert.equal(look.color(k), categoryColor(k), String(k));
    }
    assert.equal(look.label(custom.key), "Pet care");
    assert.equal(look.color(custom.key), "var(--chart-3)");
    assert.equal(look.color(inc.key), null);
  });
});

describe("create, update, reorder, delete", () => {
  test("create derives the key, defaults a spend category to slot 0, and places it last in its kind group", async () => {
    const c = await createCategory({ label: "  Pet   care & vet! " });
    assert.deepEqual({ key: c.key, label: c.label, kind: c.kind, slot: c.slot, builtin: c.builtin }, { key: "PET_CARE_VET", label: "Pet   care & vet!", kind: "spend", slot: 0, builtin: false });
    const inc = await createCategory({ label: "Side gig", kind: "income" });
    const tr = await createCategory({ label: "Brokerage move", kind: "transfer" });
    assert.equal(inc.slot, null);
    assert.equal(tr.slot, null);
    const cats = await listCategories();
    const order = cats.map((x) => x.key);
    assert.equal(order[14], "PET_CARE_VET", "after UNCATEGORIZED, the end of spend");
    assert.deepEqual(order.slice(15), ["INCOME", "SIDE_GIG", "TRANSFER_IN", "TRANSFER_OUT", "BROKERAGE_MOVE"]);
    assert.equal(new Set(cats.map((x) => x.position)).size, cats.length, "positions are unique");
    assert.equal((await createCategory({ label: "2nd home" })).key, "C_2ND_HOME", "a leading digit gets the C_ prefix");
  });

  test("update changes the label and slot of a custom category", async () => {
    const c = await createCategory({ label: "Gifts" });
    const u = await updateCategory(c.key, { label: "Presents", slot: 5 });
    assert.deepEqual({ key: u.key, label: u.label, slot: u.slot, kind: u.kind }, { key: c.key, label: "Presents", slot: 5, kind: "spend" });
    assert.equal((await updateCategory(c.key, { label: "PRESENTS" })).label, "PRESENTS", "case-only rename of itself is allowed");
  });

  test("colour rule: income and transfer always store slot null; moving between kinds resets the slot", async () => {
    await assert.rejects(() => createCategory({ label: "Bonus", kind: "income", slot: 2 }), /no colour slot/);
    const c = await createCategory({ label: "Hobby", slot: 4 });
    const toInc = await updateCategory(c.key, { kind: "income" });
    assert.equal(toInc.slot, null);
    assert.equal(toInc.kind, "income");
    const order = (await listCategories()).map((x) => x.key);
    assert.equal(order.indexOf("HOBBY"), order.indexOf("INCOME") + 1, "moved to the end of the income group");
    await assert.rejects(() => updateCategory(c.key, { slot: 3 }), /no colour slot/);
    assert.equal((await updateCategory(c.key, { kind: "spend" })).slot, 0, "back to spend: slot 0");
    assert.equal((await updateCategory(c.key, { kind: "transfer" })).slot, null);
    assert.equal((await updateCategory(c.key, { kind: "spend", slot: 6 })).slot, 6, "or the slot given in the same patch");
    for (const b of Object.values(CATEGORIES)) assert.ok(b.slot === null || (b.slot >= 0 && b.slot <= 8));
    const builtin = (await listCategories()).filter((x) => x.builtin);
    for (const b of builtin) assert.equal(b.slot, CATEGORIES[b.key].slot, "built-in slots unchanged");
  });

  test("reorder rewrites positions; it must be a permutation of all keys that keeps the kinds grouped", async () => {
    const a = await createCategory({ label: "Aaa" });
    const b = await createCategory({ label: "Bbb" });
    const keys = (await listCategories()).map((c) => c.key);
    const swapped = keys.map((k) => (k === a.key ? b.key : k === b.key ? a.key : k));
    await reorderCategories(swapped);
    assert.deepEqual((await listCategories()).map((c) => c.key), swapped);
    await assert.rejects(() => reorderCategories(keys.slice(1)), /every category exactly once/);
    await assert.rejects(() => reorderCategories([...keys.slice(1), keys[1]]), /every category exactly once/);
    await assert.rejects(() => reorderCategories([...keys.slice(0, -1), "NOPE"]), /Unknown category/);
    await assert.rejects(() => reorderCategories([...keys].reverse()), /grouped/);
    assert.deepEqual((await listCategories()).map((c) => c.key), swapped, "failed reorders change nothing");
  });

  test("delete removes a custom category (nothing referencing it)", async () => {
    const c = await createCategory({ label: "Temp" });
    assert.deepEqual(await deleteCategory(c.key), { transactions: 0, rules: 0 });
    assert.ok(!(await listCategories()).some((x) => x.key === c.key));
    await assert.rejects(() => deleteCategory(c.key), /Unknown category/);
  });

  test("rejections: duplicate label (own, any case, built-in), built-in delete/update, bad slot, bad names", async () => {
    await createCategory({ label: "Gifts" });
    await assert.rejects(() => createCategory({ label: "gifts" }), /already exists/);
    await assert.rejects(() => createCategory({ label: "FOOD & DRINK" }), /already exists/);
    await assert.rejects(() => createCategory({ label: "uncategorized" }), /already exists/);
    const other = await createCategory({ label: "Other" });
    await assert.rejects(() => updateCategory(other.key, { label: "shopping" }), /already exists/);
    await assert.rejects(() => deleteCategory("FOOD_AND_DRINK"), /Built-in/);
    await assert.rejects(() => updateCategory("FOOD_AND_DRINK", { label: "Eating" }), /Built-in/);
    await assert.rejects(() => updateCategory("NOPE", { label: "x" }), /Unknown category/);
    for (const slot of [9, -1, 1.5, Number.NaN, "3" as unknown as number]) await assert.rejects(() => createCategory({ label: `Slot ${String(slot)}`, slot }), /slot/i, `slot ${String(slot)}`);
    await assert.rejects(() => updateCategory(other.key, { slot: 12 }), /slot/i);
    await assert.rejects(() => createCategory({ label: "" }), /1 to 40/);
    await assert.rejects(() => createCategory({ label: "   " }), /1 to 40/);
    await assert.rejects(() => createCategory({ label: "x".repeat(41) }), /1 to 40/);
    await assert.rejects(() => createCategory({ label: "bad\u0007bell" }), /control/);
    // Bidi controls and zero-width characters, both ends of every range.
    for (const [lo, hi] of [[0x200b, 0x200f], [0x202a, 0x202e], [0x2060, 0x2069], [0xfeff, 0xfeff]]) {
      for (const cp of new Set([lo, hi])) await assert.rejects(() => createCategory({ label: `Ab${String.fromCodePoint(cp)}cd` }), /control/, `U+${cp.toString(16)}`);
    }
    await assert.rejects(() => createCategory({ label: "!!!" }), /letters or digits/);
    await assert.rejects(() => createCategory({ label: "Fine", kind: "weird" as never }), /Kind/);
    await assert.rejects(() => createCategory({ label: "Food-and-Drink!" }), /already used by another category/, "a key that collides with a built-in key is rejected");
  });

  test("invisible characters, fillers, selectors, separators, private use and unassigned code points are rejected in create and update; NFD normalises to NFC; emoji accepted", async () => {
    const existing = await createCategory({ label: "Existing" });
    const badCodePoints = [
      0x061c, 0x2028, 0x2029, 0x00ad, 0x034f, 0x180e, 0x3164, 0xfff9, 0xfe0f,
      0xe0041, 0xe007f, 0x200b, 0x202e, 0xe000,
      0x115f, 0x1160, 0xffa0, 0xfe00, 0xe0100, 0xe01ef, 0x0378,
    ];
    for (const cp of badCodePoints) {
      const label = `Ab${String.fromCodePoint(cp)}cd`;
      await assert.rejects(() => createCategory({ label }), /control/, `create U+${cp.toString(16)}`);
      await assert.rejects(() => updateCategory(existing.key, { label }), /control/, `update U+${cp.toString(16)}`);
    }
    const cafe = await createCategory({ label: "Cafe\u0301" });
    assert.equal(cafe.label, "Caf\u00e9");
    assert.equal((await T`select label from agent_categories where key = ${cafe.key}`)[0].label, "Caf\u00e9");
    const updatedCafe = await updateCategory(existing.key, { label: "e\u0301".repeat(40) });
    assert.equal(updatedCafe.label, "\u00e9".repeat(40));
    const coffee = await createCategory({ label: "Coffee \u2615" });
    assert.equal(coffee.label, "Coffee \u2615");
  });

  test("the 51st custom category is rejected", async () => {
    for (let i = 1; i <= MAX_CUSTOM_CATEGORIES; i++) await createCategory({ label: `Custom ${i}` });
    assert.equal((await listCategories()).filter((c) => !c.builtin).length, 50);
    await assert.rejects(() => createCategory({ label: "One too many" }), /At most 50/);
    assert.equal((await listCategories()).filter((c) => !c.builtin).length, 50);
  });

  test("the cap is enforced by the INSERT: 50 rows written directly, then createCategory is refused and moves nothing", async () => {
    for (let i = 1; i <= MAX_CUSTOM_CATEGORIES; i++) await W`insert into fin_categories (key, label, kind, slot, position, builtin) values (${`DIRECT_${i}`}, ${`Direct ${i}`}, 'spend', 0, ${100 + i}, 0)`;
    const before = JSON.stringify(await T`select key, position from fin_categories order by key`);
    await assert.rejects(() => createCategory({ label: "Fifty one" }), /At most 50/);
    assert.equal(JSON.stringify(await T`select key, position from fin_categories order by key`), before, "no row inserted and no position shifted");
  });

  test("concurrent 50th insert between listCategories and INSERT still fails createCategory and keeps 50 custom rows", async () => {
    for (let i = 1; i < MAX_CUSTOM_CATEGORIES; i++) {
      await W`insert into fin_categories (key, label, kind, slot, position, builtin) values (${`DIRECT_${i}`}, ${`Direct ${i}`}, 'spend', 0, ${100 + i}, 0)`;
    }
    const env = getEnv();
    const origDb = env.DB;
    let raced = false;
    const hookedDb = new Proxy(origDb, {
      get(target, prop) {
        if (prop === "batch") {
          return async (stmts: Parameters<typeof origDb.batch>[0]) => {
            if (!raced) {
              raced = true;
              await origDb.prepare(
                "insert into fin_categories (key, label, kind, slot, position, builtin) values ('DIRECT_50', 'Direct 50', 'spend', 0, 150, 0)",
              ).run();
            }
            return origDb.batch(stmts);
          };
        }
        const v = (target as unknown as Record<string | symbol, unknown>)[prop];
        return typeof v === "function" ? (v as (...args: unknown[]) => unknown).bind(target) : v;
      },
    });
    bindEnv({ ...env, DB: hookedDb });
    try {
      await assert.rejects(() => createCategory({ label: "Fifty one" }), /At most 50/);
    } finally {
      bindEnv(env);
    }
    assert.equal(raced, true);
    const custom = (await listCategories()).filter((c) => !c.builtin);
    assert.equal(custom.length, MAX_CUSTOM_CATEGORIES);
    assert.ok(!custom.some((c) => c.label === "Fifty one"));
  });
});

describe("rules and custom categories", () => {
  test("a rule can target a custom category; applying it sets agent_transactions.category to the custom key", async () => {
    const builtinOnly = await listCategories();
    const pets = await createCategory({ label: "Pets" });
    assert.throws(() => parseRule({ match: { merchant_contains: "whole foods" }, action: { category: pets.key } }, builtinOnly), /Pick a category/, "unknown without the new category in the list");
    const r = parseRule({ match: { merchant_contains: "whole foods" }, action: { category: pets.key } }, await listCategories());
    assert.match(r.name, /Pets$/, "the rule name uses the custom label");
    await insertRule(r);
    assert.ok((await applyRulesToAll()) > 0);
    const n = Number((await T`select count(*) as n from agent_transactions where category = ${pets.key}`)[0].n);
    assert.ok(n > 0);
    assert.equal(n, Number((await T`select count(*) as n from fin_transactions where merchant = 'Whole Foods'`)[0].n));
    const cats = await listCategories();
    assert.throws(() => parseRule({ match: { provider_category: pets.key }, action: { category: "TRAVEL" } }, cats), /provider/i, "provider_category stays built-in only");
  });
});

describe("deleteCategory", () => {
  async function fixture() {
    const doomed = await createCategory({ label: "Doomed" });
    const [t1, t2] = (await T`select id from fin_transactions where merchant = 'Whole Foods' order by id limit 2`).map((r) => String(r.id));
    await W`update fin_transactions set category_user = ${doomed.key} where id = ${t1}`;
    await W`update fin_transactions set category_user = 'MEDICAL' where id = ${t2}`;
    const cats = await listCategories();
    await insertRule(parseRule({ name: "only-category", match: { merchant_contains: "whole foods" }, action: { category: doomed.key } }, cats));
    await insertRule(parseRule({ name: "category-and-transfer", match: { merchant_contains: "starbucks" }, action: { category: doomed.key, is_transfer: false } }, cats));
    await insertRule(parseRule({ name: "unrelated", match: { merchant_contains: "amazon" }, action: { category: "TRAVEL" } }, cats));
    await applyRulesToAll();
    return { doomed, t1, t2 };
  }
  const ruleActions = async () => Object.fromEntries((await listRules()).map((r) => [r.name, r.action]));

  test("with reassignTo: manual choices and rules move to the new category", async () => {
    const { doomed, t1, t2 } = await fixture();
    assert.ok(Number((await T`select count(*) as n from fin_transactions where category_rule = ${doomed.key}`)[0].n) > 0);
    const res = await deleteCategory(doomed.key, { reassignTo: "ENTERTAINMENT" });
    assert.deepEqual(res, { transactions: 1, rules: 2 });
    assert.equal((await T`select category_user from fin_transactions where id = ${t1}`)[0].category_user, "ENTERTAINMENT");
    assert.equal((await T`select category_user from fin_transactions where id = ${t2}`)[0].category_user, "MEDICAL", "other manual choices untouched");
    assert.deepEqual(await ruleActions(), {
      "only-category": { category: "ENTERTAINMENT" }, "category-and-transfer": { category: "ENTERTAINMENT", is_transfer: false }, unrelated: { category: "TRAVEL" },
    });
    assert.equal(Number((await T`select count(*) as n from fin_transactions where category_rule = ${doomed.key}`)[0].n), 0, "rules were re-applied");
    assert.ok(Number((await T`select count(*) as n from fin_transactions where category_rule = 'ENTERTAINMENT'`)[0].n) > 0);
    assert.ok(!(await listCategories()).some((c) => c.key === doomed.key));
  });

  test("without reassignTo: manual choices are cleared, category-only rules are deleted, mixed rules keep their other action", async () => {
    const { doomed, t1, t2 } = await fixture();
    const res = await deleteCategory(doomed.key);
    assert.deepEqual(res, { transactions: 1, rules: 2 });
    assert.equal((await T`select category_user from fin_transactions where id = ${t1}`)[0].category_user, null);
    assert.equal((await T`select category_user from fin_transactions where id = ${t2}`)[0].category_user, "MEDICAL");
    assert.deepEqual(await ruleActions(), { "category-and-transfer": { is_transfer: false }, unrelated: { category: "TRAVEL" } });
    assert.equal(Number((await T`select count(*) as n from fin_transactions where category_rule = ${doomed.key}`)[0].n), 0);
    assert.equal(Number((await T`select count(*) as n from agent_transactions where category = ${doomed.key}`)[0].n), 0);
  });

  test("reassignTo must exist and differ from the key", async () => {
    const c = await createCategory({ label: "Solo" });
    await assert.rejects(() => deleteCategory(c.key, { reassignTo: c.key }), /different category/);
    await assert.rejects(() => deleteCategory(c.key, { reassignTo: "NOPE" }), /does not exist/);
    assert.ok((await listCategories()).some((x) => x.key === c.key));
  });

  test("a reassignTo that vanishes between validation and the batch fails the whole batch", async () => {
    const { doomed, t1 } = await fixture();
    const target = await createCategory({ label: "Target" });
    const snapshot = async () => JSON.stringify({
      cats: await T`select key, label, kind, slot, position from fin_categories order by key`,
      users: await T`select id, category_user from fin_transactions where category_user is not null order by id`,
      rules: await T`select id, action from fin_rules order by id`,
      tx: await T`select id, category_rule from fin_transactions order by id`,
    });
    const { stmts } = deleteCategoryStatements(doomed.key, target.key); // built while the target still exists
    await W`delete from fin_categories where key = ${target.key}`; // ...then it vanishes
    const before = await snapshot();
    await assert.rejects(() => batch(stmts), /CHECK constraint failed/i);
    assert.equal(await snapshot(), before, "nothing moved, nothing deleted");
    assert.equal((await T`select category_user from fin_transactions where id = ${t1}`)[0].category_user, doomed.key);
  });

  test("a user category named 'K1 guard' does not interfere with the vanished-target CHECK guard", async () => {
    const k1Guard = await createCategory({ label: "K1 guard" });
    assert.equal(k1Guard.key, "K1_GUARD");
    const { doomed, t1 } = await fixture();
    const target = await createCategory({ label: "Target" });
    const snapshot = async () => JSON.stringify({
      cats: await T`select key, label, kind, slot, position from fin_categories order by key`,
      users: await T`select id, category_user from fin_transactions where category_user is not null order by id`,
      rules: await T`select id, action from fin_rules order by id`,
      tx: await T`select id, category_rule from fin_transactions order by id`,
    });
    const { stmts } = deleteCategoryStatements(doomed.key, target.key);
    await W`delete from fin_categories where key = ${target.key}`;
    const before = await snapshot();
    await assert.rejects(() => batch(stmts), /CHECK constraint failed/i);
    assert.equal(await snapshot(), before, "nothing moved, nothing deleted");
    assert.equal((await T`select category_user from fin_transactions where id = ${t1}`)[0].category_user, doomed.key);
  });

  test("rules are re-applied inside the same batch: a failing recompute rolls the whole delete back", async () => {
    const { doomed, t1 } = await fixture();
    const before = JSON.stringify({ cats: await T`select key from fin_categories order by key`, rules: await T`select id, action from fin_rules order by id`, tx: await T`select id, category_rule from fin_transactions order by id` });
    await W`create trigger k1_force_recompute_failure before update of category_rule on fin_transactions begin select raise(abort, 'forced recompute failure'); end`;
    try {
      await assert.rejects(() => deleteCategory(doomed.key, { reassignTo: "TRAVEL" }), /forced recompute failure/);
      await assert.rejects(() => deleteCategory(doomed.key), /forced recompute failure/);
    } finally { await W`drop trigger k1_force_recompute_failure`; }
    assert.equal(JSON.stringify({ cats: await T`select key from fin_categories order by key`, rules: await T`select id, action from fin_rules order by id`, tx: await T`select id, category_rule from fin_transactions order by id` }), before);
    assert.equal((await T`select category_user from fin_transactions where id = ${t1}`)[0].category_user, doomed.key);
  });

  test("the in-statement recompute (applyRulesAllSql) matches applyRulesToAll, and no row keeps the deleted key", async () => {
    const { doomed } = await fixture();
    await insertRule(parseRule({ name: "amt", match: { merchant_contains: "amazon", amount_min: -50.005, amount_max: -10 }, action: { category: "ENTERTAINMENT" }, priority: 5 }, await listCategories()));
    await insertRule(parseRule({ name: "xfer", match: { merchant_contains: "payment thank you" }, action: { is_transfer: true } }, await listCategories()));
    const snap = async () => JSON.stringify(await T`select id, category_rule, is_transfer_rule from fin_transactions order by id`);
    await applyRulesToAll();
    const viaJs = await snap();
    await W`update fin_transactions set category_rule = null, is_transfer_rule = null`;
    await batch([applyRulesAllSql()]);
    assert.equal(await snap(), viaJs);
    await deleteCategory(doomed.key, { reassignTo: "ENTERTAINMENT" });
    assert.equal(Number((await T`select count(*) as n from fin_transactions where category_rule = ${doomed.key} or category_user = ${doomed.key}`)[0].n), 0);
  });

  test("a failure in the middle of the batch leaves categories, transactions and rules unchanged", async () => {
    const { doomed, t1 } = await fixture();
    const snapshot = async () => JSON.stringify({
      cats: await T`select key, label, kind, slot, position from fin_categories order by key`,
      users: await T`select id, category_user from fin_transactions where category_user is not null order by id`,
      rules: await T`select id, action from fin_rules order by id`,
      tx: await T`select count(*) as n from fin_transactions where category_rule = ${doomed.key}`,
    });
    const before = await snapshot();
    await W`create trigger k1_force_failure before delete on fin_categories begin select raise(abort, 'forced failure'); end`;
    try {
      await assert.rejects(() => deleteCategory(doomed.key, { reassignTo: "TRAVEL" }), /forced failure/);
      await assert.rejects(() => deleteCategory(doomed.key), /forced failure/);
    } finally { await W`drop trigger k1_force_failure`; }
    assert.equal(await snapshot(), before);
    assert.equal((await T`select category_user from fin_transactions where id = ${t1}`)[0].category_user, doomed.key);
  });
});

describe("agent surface", () => {
  test("query_sql can read agent_categories but not fin_categories", async () => {
    assert.ok((AGENT_VIEWS as readonly string[]).includes("agent_categories"));
    const c = await createCategory({ label: "Visible" });
    const { rows } = await readonlyQuery("select key, label, kind, builtin from agent_categories order by key");
    assert.equal(rows.length, 18);
    assert.deepEqual(rows.find((r) => r.key === c.key), { key: c.key, label: "Visible", kind: "spend", builtin: 0 });
    assert.deepEqual(Object.keys(rows[0]), ["key", "label", "kind", "builtin"]);
    await assert.rejects(() => readonlyQuery("select * from fin_categories"), /Object not allowed/);
    await assert.rejects(() => readonlyQuery("select * from agent_categories a join fin_categories f on f.key = a.key"), /Object not allowed/);
    await assert.rejects(() => readonlyQuery("delete from fin_categories"), /Only SELECT|Keyword not allowed/);
    await assert.rejects(() => readonlyQuery("select slot from agent_categories"), /no such column/);
  });
});
