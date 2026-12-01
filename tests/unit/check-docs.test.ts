import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkLinks, checkLabels, checkSourceDocRefs, checkAll } from "../../scripts/check-docs.mjs";

let root: string;
function put(rel: string, content: string) {
  const full = path.join(root, rel);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, content);
}

before(() => {
  root = mkdtempSync(path.join(tmpdir(), "check-docs-"));
});
after(() => rmSync(root, { recursive: true, force: true }));

describe("check-docs links", () => {
  test("a missing relative file fails; an existing one passes", () => {
    put("docs/other.md", "# Other\n");
    put("docs/a.md", "[ok](other.md)\n\n[bad](nope.md)\n");
    const problems: string[] = checkLinks(root, ["docs/a.md"]);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /^docs\/a\.md:3: .*nope\.md/);
  });

  test("a wrong anchor fails; a right anchor passes (backticks, punctuation, duplicate headings)", () => {
    put("docs/t.md", "# Intro\n\n## The `foo()` call: what's new?\n\n## Setup\n\n## Setup\n");
    put(
      "docs/b.md",
      [
        "[a](t.md#the-foo-call-whats-new)",
        "[b](t.md#setup)",
        "[c](t.md#setup-1)",
        "[d](t.md#intro)",
        "[e](t.md#missing)",
        "[f](t.md#setup-2)",
        "[g](#local)",
        "[h](#nowhere)",
        "",
        "## Local",
      ].join("\n"),
    );
    const problems: string[] = checkLinks(root, ["docs/b.md"]);
    assert.deepEqual(
      problems.map((p) => p.split(": ")[0]),
      ["docs/b.md:5", "docs/b.md:6", "docs/b.md:8"],
    );
  });

  test("links in fenced code and in front matter are ignored", () => {
    put("docs/c.md", "---\nnote: [x](front-matter-missing.md)\n---\n# C\n\n```md\n[y](fenced-missing.md)\n```\n\n~~~\n[z](tilde-missing.md)\n~~~\n\n[real](real-missing.md)\n");
    const problems: string[] = checkLinks(root, ["docs/c.md"]);
    assert.equal(problems.length, 1);
    assert.match(problems[0], /^docs\/c\.md:14: .*real-missing\.md/);
  });

  test("http and mailto links are skipped; src references to docs/*.md are checked", () => {
    put("docs/d.md", "[w](https://example.com/nope.md#x) [m](mailto:a@b.c)\n");
    assert.deepEqual(checkLinks(root, ["docs/d.md"]), []);
    put("src/x.ts", 'const ok = "https://github.com/o/r/blob/main/docs/t.md#setup";\nconst bad = "docs/t.md#gone";\nconst gone = "docs/missing.md";\n');
    const problems: string[] = checkSourceDocRefs(root, ["src/x.ts"]);
    assert.deepEqual(
      problems.map((p) => p.split(": ")[0]),
      ["src/x.ts:2", "src/x.ts:3"],
    );
  });
});

describe("check-docs labels", () => {
  const files = ["src/ui.tsx"];
  test("a label missing from src fails and names the doc line quoting it; a present label passes", () => {
    put("src/ui.tsx", "export const A = () => <b>Present label</b>;\n");
    put("docs/ui-labels.txt", "# comment\n\nPresent label\nGone label\n");
    put("README.md", "# R\n\nClick **Gone label** now.\n");
    put("docs/guide.md", "Intro\nPress Gone label, then Present label.\n");
    const problems: string[] = checkLabels(root, { sourceFiles: files, docFiles: ["README.md", "docs/guide.md"] });
    assert.equal(problems.length, 1);
    assert.match(problems[0], /Gone label/);
    assert.match(problems[0], /README\.md:3/);
    assert.match(problems[0], /docs\/guide\.md:2/);
    assert.doesNotMatch(problems[0], /Present label/);
  });

  test("{} wildcard matches `Connect ${name}`", () => {
    put("src/ui.tsx", "const t = `Connect ${name}`;\n");
    put("docs/ui-labels.txt", "Connect {}\n");
    assert.deepEqual(checkLabels(root, { sourceFiles: files, docFiles: [] }), []);
    put("docs/ui-labels.txt", "Disconnect {}\n");
    assert.equal(checkLabels(root, { sourceFiles: files, docFiles: [] }).length, 1);
  });

  test("an HTML entity in JSX (You&rsquo;ll) matches You’ll in the label file", () => {
    put("src/ui.tsx", "export const A = () => <p>You&rsquo;ll see &ldquo;Done&rdquo;&hellip; R&amp;D</p>;\n");
    put("docs/ui-labels.txt", "You’ll see “Done”… R&D\n");
    assert.deepEqual(checkLabels(root, { sourceFiles: files, docFiles: [] }), []);
  });
});

describe("check-docs on the real repository", () => {
  test("the real repository passes", () => {
    const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
    assert.deepEqual(checkAll(repo), []);
  });
});
