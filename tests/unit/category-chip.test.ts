import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { CategoryChip } from "../../src/ui/ui";

describe("CategoryChip", () => {
  test("renders Needs a category with chip-uncat for null and UNCATEGORIZED", () => {
    for (const cat of [null, "UNCATEGORIZED"]) {
      const html = String(CategoryChip({ category: cat }));
      assert.ok(html.includes("chip-uncat"));
      assert.ok(html.includes("Needs a category"));
    }
  });

  test("renders normal .dot mark for a known category", () => {
    const html = String(CategoryChip({ category: "FOOD_AND_DRINK" }));
    assert.ok(html.includes('class="dot"'));
    assert.ok(!html.includes("dot-none"));
    assert.ok(!html.includes("chip-uncat"));
  });

  test("renders .dot-none for INCOME", () => {
    const html = String(CategoryChip({ category: "INCOME" }));
    assert.ok(html.includes('class="dot dot-none"'));
    assert.ok(!html.includes("chip-uncat"));
  });
});
