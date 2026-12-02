import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { AddRuleForm } from "../../src/islands/rules-forms";

const root = path.resolve(import.meta.dirname, "../..");
const WRITE_FNS = ["createCategory", "updateCategory", "reorderCategories", "deleteCategory"] as const;

function walk(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...walk(full));
    else if (/\.(ts|tsx)$/.test(entry.name)) files.push(full);
  }
  return files;
}

describe("category write routes security", () => {
  test("category write functions are only imported/called in src/web/actions.ts", () => {
    const srcDir = path.join(root, "src");
    const actionsPath = path.join(srcDir, "web", "actions.ts");
    for (const file of walk(srcDir)) {
      const content = readFileSync(file, "utf8");
      if (file === actionsPath) {
        for (const fn of WRITE_FNS) {
          assert.ok(content.includes(fn), `expected ${fn} in src/web/actions.ts`);
        }
        continue;
      }
      for (const fn of WRITE_FNS) {
        const re = new RegExp(`\\b${fn}\\b`);
        assert.ok(!re.test(content), `unexpected reference to ${fn} in ${path.relative(root, file)}`);
      }
    }
  });

  test("src/web/app.tsx mounts /actions behind needOwner and CSRF Origin check", () => {
    const appSource = readFileSync(path.join(root, "src", "web", "app.tsx"), "utf8");
    assert.match(appSource, /web\.use\("\/actions\/\*",\s*needOwner\)/);
    assert.match(appSource, /web\.route\("\/actions",\s*actions\)/);
    assert.match(appSource, /UNSAFE\.has\(c\.req\.method\)/);

    const actionsSource = readFileSync(path.join(root, "src", "web", "actions.ts"), "utf8");
    assert.match(actionsSource, /actions\.post\("\/categories",/);
    assert.match(actionsSource, /actions\.post\("\/categories\/:key\/update",/);
  });
});

describe("AddRuleForm dynamic categories", () => {
  test("renders custom categories passed via props and excludes UNCATEGORIZED", () => {
    const html = String(
      AddRuleForm({
        categories: [
          { key: "FOOD_AND_DRINK", label: "Food & drink", kind: "spend" },
          { key: "COFFEE_SHOPS", label: "Coffee shops", kind: "spend" },
          { key: "UNCATEGORIZED", label: "Uncategorized", kind: "spend" },
        ],
      }),
    );
    assert.ok(html.includes('<option value="COFFEE_SHOPS">Coffee shops</option>'));
    assert.ok(html.includes('<option value="FOOD_AND_DRINK">Food &amp; drink</option>'));
    assert.ok(!html.includes('value="UNCATEGORIZED"'));
  });

  test("falls back to built-in CATEGORIES when categories prop is omitted", () => {
    const html = String(AddRuleForm({}));
    assert.ok(html.includes('<option value="FOOD_AND_DRINK">Food &amp; drink</option>'));
    assert.ok(!html.includes("UNCATEGORIZED"));
  });
});
