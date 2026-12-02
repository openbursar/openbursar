import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { categoryLookup, type Category } from "../../lib/categories";
import { CategoryChip, Money } from "../../src/ui/ui";
import { buildFilterPills, netCountLabel, showingRange } from "../../src/web/pages/transactions";

describe("CategoryChip with custom lookup", () => {
  const customCategories: Category[] = [
    { key: "COFFEE_SHOPS", label: "Coffee shops", kind: "spend", slot: 1, builtin: false, position: 10 },
    { key: "SIDE_HUSTLE", label: "Side hustle", kind: "income", slot: null, builtin: false, position: 20 },
    { key: "UNCATEGORIZED", label: "Uncategorized", kind: "spend", slot: 0, builtin: true, position: 30 },
  ];
  const lookup = categoryLookup(customCategories);

  test("renders custom category label and colour slot", () => {
    const html = String(CategoryChip({ category: "COFFEE_SHOPS", lookup }));
    assert.ok(html.includes("Coffee shops"));
    assert.ok(html.includes("--c:var(--chart-1)"));
    assert.ok(html.includes('class="dot"'));
    assert.ok(!html.includes("dot-none"));
  });

  test("renders hollow .dot-none for custom income category with null slot", () => {
    const html = String(CategoryChip({ category: "SIDE_HUSTLE", lookup }));
    assert.ok(html.includes("Side hustle"));
    assert.ok(html.includes('class="dot dot-none"'));
  });

  test("renders Needs a category for null and UNCATEGORIZED even with custom lookup", () => {
    for (const cat of [null, "UNCATEGORIZED"]) {
      const html = String(CategoryChip({ category: cat, lookup }));
      assert.ok(html.includes("chip-uncat"));
      assert.ok(html.includes("Needs a category"));
    }
  });
});

describe("showingRange", () => {
  test("formats first full page and large totals with commas", () => {
    assert.equal(showingRange(1, 50, 50, 1284), "Showing 1 to 50 of 1,284");
  });

  test("formats partial last page", () => {
    assert.equal(showingRange(2, 50, 23, 73), "Showing 51 to 73 of 73");
  });

  test("formats empty results", () => {
    assert.equal(showingRange(1, 50, 0, 0), "Showing 0 to 0 of 0");
  });
});

describe("buildFilterPills", () => {
  test("builds removable pills that clear only their own query params and reset page", () => {
    const sp = {
      q: "coffee",
      range: "30d",
      account: "acc_1",
      category: "COFFEE_SHOPS",
      dir: "out",
      sort: "amount_desc",
      page: "3",
    };
    const pills = buildFilterPills(sp, {
      range: "30d",
      accountLabel: (id) => (id === "acc_1" ? "Checking 1234" : id),
      categoryLabel: (k) => (k === "COFFEE_SHOPS" ? "Coffee shops" : k),
    });

    assert.equal(pills.length, 5);
    assert.deepEqual(
      pills.map((p) => [p.key, p.label]),
      [
        ["q", "“coffee”"],
        ["range", "Last 30 days"],
        ["account", "Checking 1234"],
        ["category", "Coffee shops"],
        ["dir", "Money out"],
      ],
    );

    const qPill = pills.find((p) => p.key === "q")!;
    const qUrl = new URL(qPill.href, "http://localhost");
    assert.equal(qUrl.searchParams.get("q"), null);
    assert.equal(qUrl.searchParams.get("page"), null);
    assert.equal(qUrl.searchParams.get("range"), "30d");
    assert.equal(qUrl.searchParams.get("account"), "acc_1");
    assert.equal(qUrl.searchParams.get("sort"), "amount_desc");

    const catPill = pills.find((p) => p.key === "category")!;
    const catUrl = new URL(catPill.href, "http://localhost");
    assert.equal(catUrl.searchParams.get("category"), null);
    assert.equal(catUrl.searchParams.get("q"), "coffee");
  });

  test("clears from and to when removing a custom date range", () => {
    const sp = { from: "2026-11-01", to: "2026-11-15", dir: "in" };
    const pills = buildFilterPills(sp, { range: "custom" });
    const rangePill = pills.find((p) => p.key === "range")!;
    assert.equal(rangePill.href, "/transactions?dir=in");
  });

  test("returns /transactions with no query string when removing the last filter", () => {
    const pills = buildFilterPills({ q: "tea" }, { range: "all" });
    assert.equal(pills.length, 1);
    assert.equal(pills[0]!.href, "/transactions");
  });

  test("does not emit pills for tab state while keeping filter pills", () => {
    assert.deepEqual(buildFilterPills({ tab: "review" }, { range: "all" }), []);
    assert.deepEqual(buildFilterPills({ tab: "uncategorized", category: "UNCATEGORIZED" }, { range: "all" }), []);
    const pills = buildFilterPills(
      { tab: "review", q: "coffee", account: "acc_1", dir: "out" },
      { range: "all", accountLabel: () => "Checking" },
    );
    assert.deepEqual(
      pills.map((p) => [p.key, p.label]),
      [
        ["q", "“coffee”"],
        ["account", "Checking"],
        ["dir", "Money out"],
      ],
    );
  });
});

describe("netCountLabel", () => {
  test("formats plural, singular, and comma-separated counts", () => {
    assert.equal(netCountLabel(738), "Net of 738 transactions");
    assert.equal(netCountLabel(1), "Net of 1 transaction");
    assert.equal(netCountLabel(1284), "Net of 1,284 transactions");
  });
});

describe("Money transfer sign", () => {
  test("renders positive transfers with + and neutral xfer class", () => {
    const html = String(Money({ value: 1500, currency: "USD", kind: "transfer" }));
    assert.ok(html.includes("+"));
    assert.ok(html.includes("tx-amt xfer"));
    assert.ok(!html.includes("tx-amt in"));
  });

  test("renders negative transfers with minus sign and xfer class", () => {
    const html = String(Money({ value: -1500, currency: "USD", kind: "transfer" }));
    assert.ok(html.includes("−"));
    assert.ok(html.includes("tx-amt xfer"));
  });
});
