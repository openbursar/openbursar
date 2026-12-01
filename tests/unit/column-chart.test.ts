import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { ColumnChart } from "../../src/ui/column-chart";

describe("ColumnChart", () => {
  test("renders grouped bars, legend, axes, aria summary and accessible table", () => {
    const html = String(
      ColumnChart({
        label: "Cash flow",
        currency: "USD",
        groups: [
          { label: "Oct", income: 6200, spending: 4100 },
          { label: "Nov", income: 6400, spending: 3900 },
        ],
      }),
    );
    assert.ok(html.includes('<div class="chart" role="img" aria-label="Cash flow: 2 periods, total income $12,600, total spending $8,000">'));
    assert.ok(!html.includes('<figure class="col-chart" style="--chart-h:180px" role="img"'));
    assert.ok(html.includes("col-key-in"));
    assert.ok(html.includes("col-key-out"));
    assert.ok(html.includes("col-bar-in"));
    assert.ok(html.includes("col-bar-out"));
    assert.ok(html.includes("Oct"));
    assert.ok(html.includes("Nov"));
    assert.ok(html.includes('class="sr-only"'));
    assert.ok(html.includes("$6,200"));
    assert.ok(html.includes("$4,100"));
  });

  test("handles empty groups without NaN", () => {
    const html = String(ColumnChart({ label: "Cash flow", groups: [] }));
    assert.ok(html.includes('aria-label="Cash flow"'));
    assert.ok(!html.includes("NaN"));
  });
});
