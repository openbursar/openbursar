import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { Category } from "../../lib/categories";
import { buildCategoryMenuItems, isReviewableUnreviewed } from "../../src/islands/transaction-ledger";
import { buildFilterPills, txQueryHref } from "../../src/web/pages/transactions";

const ROOT = path.resolve(import.meta.dirname, "../..");

function walkTs(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) out.push(...walkTs(full));
    else if (/\.(ts|tsx)$/.test(name)) out.push(full);
  }
  return out;
}

describe("transaction write route security", () => {
  const WRITE_FNS = ["setTransactionCategories", "setTransactionsReviewed", "setMerchantCategory"] as const;

  test("transaction and merchant write helpers are only referenced in src/web/actions.ts (and their defining lib files)", () => {
    const files = [...walkTs(path.join(ROOT, "src")), ...walkTs(path.join(ROOT, "lib"))];
    const allowed = new Set([
      path.join(ROOT, "lib/transactions.ts"),
      path.join(ROOT, "lib/rules.ts"),
      path.join(ROOT, "src/web/actions.ts"),
    ]);
    for (const file of files) {
      if (allowed.has(file)) continue;
      const src = readFileSync(file, "utf8");
      for (const fn of WRITE_FNS) {
        assert.equal(
          src.includes(fn),
          false,
          `${path.relative(ROOT, file)} must not reference ${fn}`,
        );
      }
    }
  });

  test("src/web/actions.ts defines the owner-only routes and src/web/app.tsx guards /actions/* with needOwner + CSRF", () => {
    const actionsSrc = readFileSync(path.join(ROOT, "src/web/actions.ts"), "utf8");
    assert.match(actionsSrc, /actions\.post\(["']\/transactions\/category["']/);
    assert.match(actionsSrc, /actions\.post\(["']\/transactions\/reviewed["']/);
    assert.match(actionsSrc, /actions\.post\(["']\/merchant-category["']/);

    const appSrc = readFileSync(path.join(ROOT, "src/web/app.tsx"), "utf8");
    assert.match(appSrc, /web\.use\(["']\/actions\/\*["'],\s*needOwner\)/);
    assert.match(appSrc, /web\.route\(["']\/actions["'],\s*actions\)/);
    assert.match(appSrc, /origin !== new URL\(c\.req\.url\)\.origin && origin !== requestOrigin\(c\.req\.raw\)/);
  });
});

describe("Statement F helpers", () => {
  test("buildFilterPills omits tab state pills and preserves tab when removing a filter", () => {
    assert.deepEqual(buildFilterPills({ tab: "review" }, { range: "all" }), []);
    const reviewPills = buildFilterPills({ tab: "review", q: "coffee", page: "2" }, { range: "all" });
    assert.deepEqual(
      reviewPills.map((p) => [p.key, p.label]),
      [["q", "“coffee”"]],
    );
    assert.equal(reviewPills[0]!.href, "/transactions?tab=review");

    const uncatPills = buildFilterPills(
      { tab: "uncategorized", category: "UNCATEGORIZED" },
      { range: "all", categoryLabel: () => "Uncategorized" },
    );
    assert.deepEqual(uncatPills, []);
    assert.equal(txQueryHref({ tab: "review", page: "3" }, { tab: undefined, page: undefined }), "/transactions");
  });

  test("isReviewableUnreviewed matches TO_REVIEW semantics", () => {
    assert.equal(isReviewableUnreviewed({ reviewedAt: null, pending: false, isTransfer: false }), true);
    assert.equal(isReviewableUnreviewed({ reviewedAt: "2026-12-01T00:00:00Z", pending: false, isTransfer: false }), false);
    assert.equal(isReviewableUnreviewed({ reviewedAt: null, pending: true, isTransfer: false }), false);
    assert.equal(isReviewableUnreviewed({ reviewedAt: null, pending: false, isTransfer: true }), false);
  });

  test("buildCategoryMenuItems groups by kind, assigns 1-9 shortcuts, and filters cleanly", () => {
    const cats: Category[] = [
      { key: "FOOD_AND_DRINK", label: "Food & drink", kind: "spend", slot: 1, builtin: true, position: 1 },
      { key: "SHOPPING", label: "Shopping", kind: "spend", slot: 2, builtin: true, position: 2 },
      { key: "UNCATEGORIZED", label: "Uncategorized", kind: "spend", slot: 0, builtin: true, position: 3 },
      { key: "INCOME", label: "Income", kind: "income", slot: null, builtin: true, position: 4 },
      { key: "TRANSFER_OUT", label: "Transfer out", kind: "transfer", slot: null, builtin: true, position: 5 },
    ];
    const all = buildCategoryMenuItems(cats, "", { moneyIn: false });
    assert.deepEqual(
      all.map((i) => [i.key, i.shortcut]),
      [
        ["FOOD_AND_DRINK", "1"],
        ["SHOPPING", "2"],
        ["INCOME", "3"],
        ["TRANSFER_OUT", "4"],
        [null, null],
      ],
    );
    const moneyIn = buildCategoryMenuItems(cats, "", { moneyIn: true });
    assert.deepEqual(
      moneyIn.map((i) => [i.key, i.shortcut]),
      [
        ["INCOME", "1"],
        ["FOOD_AND_DRINK", "2"],
        ["SHOPPING", "3"],
        ["TRANSFER_OUT", "4"],
        [null, null],
      ],
    );
    const filtered = buildCategoryMenuItems(cats, "shop");
    assert.deepEqual(filtered.map((i) => i.key), ["SHOPPING"]);
  });
});
