import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { buildSite } from "../../scripts/build-site.mjs";
import { checkSiteLinks } from "../../scripts/site/check-links.mjs";
import { parseFrontMatter, renderGuideArticle, rewriteHref, slugify } from "../../scripts/site/markdown.mjs";

describe("parseFrontMatter", () => {
  it("parses strings, booleans, inline comments, and defaults picker to true", () => {
    const raw = [
      "---",
      'slug: "cloudflare"',
      'title: "Set up OpenBursar #1"',
      "time_checked: false  # estimate; time it later",
      "picker: true # visible in picker",
      "---",
      "",
      "# Set up OpenBursar #1",
    ].join("\n");

    const { meta, body } = parseFrontMatter(raw);
    assert.deepEqual(meta, {
      slug: "cloudflare",
      title: "Set up OpenBursar #1",
      time_checked: false,
      picker: true,
    });
    assert.match(body, /# Set up OpenBursar #1/);
  });

  it("parses picker: false and returns null meta when front matter is absent", () => {
    const withFalse = parseFrontMatter("---\nslug: \"security\"\ntitle: \"Security model\"\npicker: false\n---\n\nBody");
    assert.equal(withFalse.meta?.picker, false);

    const without = parseFrontMatter("# Just a heading\n\nSome text.");
    assert.equal(without.meta, null);
  });
});

describe("renderGuideArticle & markdown helpers", () => {
  it("generates GitHub-compatible deduplicated heading IDs", () => {
    assert.equal(slugify("1. Deploy & Claim"), "1-deploy--claim");
    const html = renderGuideArticle({
      meta: { slug: "test", title: "Test Guide" },
      body: "# Test Guide\n\nIntro lede.\n\n## Cost\n\nA\n\n## Cost\n\nB\n",
    });
    assert.match(html, /<h2 id="cost">Cost<\/h2>/);
    assert.match(html, /<h2 id="cost-1">Cost<\/h2>/);
    // Duplicate leading H1 dropped
    assert.equal((html.match(/<h1/g) || []).length, 1);
    assert.match(html, /<p class="g-lede">Intro lede\.<\/p>/);
    // No .g-meta when time/cost/needs/outcome are absent
    assert.doesNotMatch(html, /g-meta/);
  });

  it("renders tables, fenced code, ordered/unordered lists, callouts, and escapes XSS", () => {
    const body = [
      "Lede <script>alert(1)</script>.",
      "",
      "## Steps",
      "",
      "1. First step with `<code>`",
      "   - Nested bullet",
      "2. Second step",
      "",
      "> **What you should see now:** a working page.",
      "",
      "> **Before you connect:** read this warning.",
      "",
      "> **Note:** general info.",
      "",
      "| Col A | Col B |",
      "|---|---|",
      "| 1 | 2 |",
      "",
      "```sh",
      "echo '<hello>'",
      "```",
    ].join("\n");

    const html = renderGuideArticle({
      meta: { slug: "x", title: "X", time: "5 min", cost: "Free" },
      body,
    });

    assert.doesNotMatch(html, /<script>/);
    assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.match(html, /<ul class="g-meta">/);
    assert.match(html, /<ol class="g-olist">/);
    assert.match(html, /<ul>\s*<li>Nested bullet<\/li>\s*<\/ul>/);
    assert.match(html, /<div class="g-check">/);
    assert.match(html, /<div class="g-warn">/);
    assert.match(html, /<div class="g-note">/);
    assert.match(html, /<div class="g-tablewrap"><table class="g-table">/);
    assert.match(html, /<pre class="g-code"><code>echo '&lt;hello&gt;'<\/code><\/pre>/);
  });

  it("rewrites relative markdown, README, and sample links", () => {
    const slugs = new Map([
      ["plaid.md", "plaid"],
      ["setup.md", "cloudflare"],
    ]);
    assert.equal(rewriteHref("plaid.md#production", slugs), "/guides/plaid/#production");
    assert.equal(rewriteHref("./setup.md", slugs), "/guides/cloudflare/");
    assert.equal(rewriteHref("../README.md", slugs), "https://github.com/openbursar/openbursar#readme");
    assert.equal(rewriteHref("security.md", slugs), "https://github.com/openbursar/openbursar/blob/main/docs/security.md");
    assert.equal(rewriteHref("samples/bank.csv", slugs), "https://github.com/openbursar/openbursar/blob/main/docs/samples/bank.csv");
  });

  it("replaces raw .md filename link labels with the guide title while preserving custom labels", () => {
    const guideMeta = new Map([
      ["plaid.md", { slug: "plaid", title: "Connect Plaid" }],
    ]);
    const html = renderGuideArticle({
      meta: { slug: "test", title: "Test Guide" },
      body: "See [plaid.md](plaid.md) or [custom label](plaid.md).",
      guideSlugs: guideMeta,
    });
    assert.match(html, /<a href="\/guides\/plaid\/">Connect Plaid<\/a>/);
    assert.match(html, /<a href="\/guides\/plaid\/">custom label<\/a>/);
    assert.doesNotMatch(html, />plaid\.md</);
  });
});

describe("checkSiteLinks", () => {
  it("reports broken links, broken anchors, and guide links missing trailing slash", () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), "ob-links-"));
    try {
      mkdirSync(path.join(tmp, "guides"), { recursive: true });
      writeFileSync(path.join(tmp, "guides/index.html"), "<h1>Guides</h1>");
      writeFileSync(path.join(tmp, "index.html"), '<a href="/missing">x</a><a href="#nope">y</a><a href="#ok">z</a><a href="/guides">g</a><h2 id="ok">Ok</h2>');
      const problems = checkSiteLinks(tmp);
      assert.equal(problems.length, 3);
      assert.match(problems[0], /broken link "\/missing"/);
      assert.match(problems[1], /broken anchor "#nope"/);
      assert.match(problems[2], /missing trailing slash/);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("buildSite end-to-end", () => {
  it("builds all 9 guides, /guides picker, _headers, fonts, and passes link checking", () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), "ob-site-"));
    try {
      const root = path.resolve(import.meta.dirname, "../..");
      const { guides, linkProblems } = buildSite({ root, outDir: tmp });
      assert.deepEqual(guides.sort(), [
        "assistant",
        "cloudflare",
        "csv",
        "docker",
        "local-mcp",
        "plaid",
        "security",
        "simplefin",
        "snaptrade",
      ]);
      assert.deepEqual(linkProblems, []);
      assert.equal(existsSync(path.join(tmp, "_headers")), true);
      assert.equal(existsSync(path.join(tmp, "index.html")), true);
      assert.equal(existsSync(path.join(tmp, "guides/index.html")), true);
      assert.equal(existsSync(path.join(tmp, "guides/security/index.html")), true);
      assert.equal(existsSync(path.join(tmp, "assets/site.css")), true);
      assert.equal(existsSync(path.join(tmp, "assets/mockups.css")), true);
      assert.equal(existsSync(path.join(tmp, "assets/charts.js")), true);
      assert.equal(existsSync(path.join(tmp, "assets/fx.js")), true);
      assert.equal(existsSync(path.join(tmp, "assets/guides.js")), true);
      assert.equal(existsSync(path.join(tmp, "fonts/fraunces-roman-5.3.0.woff2")), true);
      assert.equal(existsSync(path.join(tmp, "favicon.svg")), true);
      assert.equal(existsSync(path.join(tmp, "favicon.ico")), true);

      const indexHtml = readFileSync(path.join(tmp, "index.html"), "utf8");
      assert.match(indexHtml, /<link rel="canonical" href="https:\/\/openbursar\.app\/">/);
      assert.match(indexHtml, /<link rel="icon" href="\/favicon\.svg" type="image\/svg\+xml">/);
      assert.match(indexHtml, /<link rel="icon" href="\/favicon\.ico" sizes="any">/);
      assert.match(indexHtml, /<meta property="og:site_name" content="OpenBursar">/);
      assert.match(indexHtml, /<meta property="og:type" content="website">/);
      assert.match(indexHtml, /<meta property="og:title" content="[^"]+">/);
      assert.match(indexHtml, /<meta property="og:description" content="[^"]+">/);
      assert.match(indexHtml, /<meta property="og:url" content="https:\/\/openbursar\.app\/">/);
      assert.match(indexHtml, /<meta name="twitter:card" content="summary">/);
      assert.doesNotMatch(indexHtml, /<a>Recurring<\/a>/);
      assert.match(indexHtml, /<div class="lp">/);
      assert.match(indexHtml, /Let the AI <em>you already use<\/em> <span class="h1-tail">read your finances\.<\/span>/);
      assert.match(indexHtml, /id="ways"/);
      assert.match(indexHtml, /Cloudflare/);
      assert.match(indexHtml, /Docker/);
      assert.match(indexHtml, /id="sources"/);
      assert.match(indexHtml, /Plaid's free Trial plan/);
      assert.match(indexHtml, /id="practice"/);
      assert.match(indexHtml, /id="dashboard"/);
      assert.match(indexHtml, /Overview/);
      assert.match(indexHtml, /Transactions/);
      assert.match(indexHtml, /Investments/);
      assert.match(indexHtml, /Spending/);
      assert.match(indexHtml, /id="trust"/);
      assert.match(indexHtml, /Read the security model/);
      assert.match(indexHtml, /id="compare"/);
      assert.match(indexHtml, /<a href="\/#compare">Compare<\/a>/);
      assert.match(indexHtml, /<b>Monarch<\/b><span>Core plan<\/span>[\s\S]*?Official connector to your own assistant, read-only or read and write/);
      assert.match(indexHtml, /<b>YNAB<\/b><span>Subscription<\/span>[\s\S]*?Official connector to your own assistant, read-only or read and write/);
      assert.match(indexHtml, /Open source: your own categories, rules, saved queries and plugins/);
      assert.match(indexHtml, /Add your own categories, rules, saved queries and plugins\./);
      assert.match(indexHtml, /checked on 2 December 2026/);
      assert.match(indexHtml, /CSV or demo data/);
      assert.match(indexHtml, /\$15 a year/);
      assert.match(indexHtml, /Cloudflare's optional Workers Paid plan is \$5 a month/);
      assert.match(indexHtml, /MIT license/);
      assert.doesNotMatch(indexHtml, /MIT licence/);

      assert.doesNotMatch(indexHtml, /Not stated on its site/);
      assert.doesNotMatch(indexHtml, /Set it up with your AI/);
      assert.doesNotMatch(indexHtml, /Reserved: hosted option/);
      assert.doesNotMatch(indexHtml, /Terminal installer/);
      assert.doesNotMatch(indexHtml, /fonts\.googleapis\.com/);
      assert.doesNotMatch(indexHtml, /Monarch Core|YNAB \$109/);
      assert.match(indexHtml, /<script src="\/assets\/charts\.js" defer><\/script>[\s\S]*<script src="\/assets\/fx\.js" defer><\/script>/);

      const fxJs = readFileSync(path.join(tmp, "assets/fx.js"), "utf8");
      assert.match(fxJs, /prefers-reduced-motion:\s*reduce/);
      assert.doesNotMatch(fxJs, /\[data-clone\]/);

      const siteCss = readFileSync(path.join(tmp, "assets/site.css"), "utf8");
      assert.match(siteCss, /\.hx-browser\s+\.chart-end[^}]*\{[^}]*display:\s*none/);
      assert.match(siteCss, /overflow-wrap:\s*anywhere/);

      const securityBuiltHtml = readFileSync(path.join(tmp, "guides/security/index.html"), "utf8");
      assert.match(securityBuiltHtml, /<meta name="description" content="[^"]+">/);
      assert.match(securityBuiltHtml, /<link rel="canonical" href="https:\/\/openbursar\.app\/guides\/security\/">/);
      assert.match(securityBuiltHtml, /<meta property="og:url" content="https:\/\/openbursar\.app\/guides\/security\/">/);

      const pickerHtml = readFileSync(path.join(tmp, "guides/index.html"), "utf8");
      assert.doesNotMatch(pickerHtml, /\/assets\/fx\.js/);
      assert.match(pickerHtml, /"cloudflare":/);
      assert.match(pickerHtml, /About 10 minutes/);
      assert.doesNotMatch(pickerHtml, /data-host="agent"/);

      const pickerDataMatch = pickerHtml.match(/<script id="guide-picker-data" type="application\/json">([\s\S]*?)<\/script>/);
      assert.ok(pickerDataMatch, "expected #guide-picker-data script");
      const pickerData = JSON.parse(pickerDataMatch[1].replace(/\\u003c/g, "<"));
      assert.equal("security" in pickerData, false);

      const sidebarMatch = pickerHtml.match(/<aside class="dg-side"[\s\S]*?<\/aside>/);
      assert.ok(sidebarMatch, "expected .dg-side sidebar");
      assert.doesNotMatch(sidebarMatch[0], /\/guides\/security/);

      // Footer link order and attributes
      const footerNavMatch = indexHtml.match(/<nav aria-label="Footer">([\s\S]*?)<\/nav>/);
      assert.ok(footerNavMatch, "expected footer nav");
      assert.match(
        footerNavMatch[1],
        /<a href="\/guides\/">Guides<\/a>\s*<a href="\/guides\/security\/">Security model<\/a>\s*<a href="https:\/\/github\.com\/openbursar\/openbursar\/discussions" target="_blank" rel="noopener noreferrer">Feedback<\/a>\s*<a href="https:\/\/github\.com\/openbursar\/openbursar" target="_blank" rel="noopener noreferrer">GitHub<\/a>\s*<a href="https:\/\/github\.com\/openbursar\/openbursar\/blob\/main\/LICENSE" target="_blank" rel="noopener noreferrer">MIT license<\/a>/
      );

      // Landing closing line
      assert.match(
        indexHtml,
        /Questions or ideas\?\s*<a class="s-ilink" href="https:\/\/github\.com\/openbursar\/openbursar\/discussions" target="_blank" rel="noopener noreferrer">Join the discussion on GitHub\.<\/a>/
      );

      // Picker closing block: only Ask a question, no bug link
      assert.match(pickerHtml, /Stuck, or found a mistake\?/);
      assert.match(pickerHtml, /href="https:\/\/github\.com\/openbursar\/openbursar\/discussions\/new\?category=q-a" target="_blank" rel="noopener noreferrer">Ask a question<\/a>/);
      assert.doesNotMatch(pickerHtml, /Report a problem with this guide/);

      // Regular guide closing block: both links
      const cloudflareHtml = readFileSync(path.join(tmp, "guides/cloudflare/index.html"), "utf8");
      assert.match(cloudflareHtml, /Stuck, or found a mistake\?/);
      assert.match(cloudflareHtml, /href="https:\/\/github\.com\/openbursar\/openbursar\/discussions\/new\?category=q-a" target="_blank" rel="noopener noreferrer">Ask a question<\/a>/);
      assert.match(cloudflareHtml, /href="https:\/\/github\.com\/openbursar\/openbursar\/issues\/new\?template=bug\.yml" target="_blank" rel="noopener noreferrer">Report a problem with this guide<\/a>/);
      assert.doesNotMatch(cloudflareHtml, /private report form/);

      // Security model closing block: includes private report form link
      const securityHtml = readFileSync(path.join(tmp, "guides/security/index.html"), "utf8");
      assert.match(securityHtml, /To report a vulnerability, use the <a class="s-ilink" href="https:\/\/github\.com\/openbursar\/openbursar\/security\/advisories\/new" target="_blank" rel="noopener noreferrer">private report form<\/a>, not a public post\./);
      assert.match(securityHtml, /Ask a question<\/a>/);
      assert.match(securityHtml, /Report a problem with this guide<\/a>/);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("renders picker: false docs at /guides/<slug> while excluding them from the picker and sidebar", () => {
    const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "ob-picker-false-"));
    try {
      const root = path.resolve(import.meta.dirname, "../..");
      const docsDir = path.join(tmpRoot, "docs");
      const outDir = path.join(tmpRoot, "dist-site");
      mkdirSync(docsDir, { recursive: true });
      writeFileSync(
        path.join(docsDir, "setup.md"),
        '---\nslug: "cloudflare"\ntitle: "Cloudflare"\ntime: "About 10 minutes"\n---\n\nSee [security.md](security.md).\n'
      );
      writeFileSync(
        path.join(docsDir, "docker.md"),
        '---\nslug: "docker"\ntitle: "Docker"\ntime: "15 min"\n---\n\nDocker guide.\n'
      );
      writeFileSync(
        path.join(docsDir, "security.md"),
        '---\nslug: "security"\ntitle: "Security model"\npicker: false\n---\n\n# Security model\n\nOverview.\n'
      );

      const { guides, linkProblems } = buildSite({ root, docsDir, outDir });
      assert.deepEqual(guides.sort(), ["cloudflare", "docker", "security"]);
      assert.deepEqual(linkProblems, []);

      const securityHtml = readFileSync(path.join(outDir, "guides/security/index.html"), "utf8");
      assert.match(securityHtml, /<h1>Security model<\/h1>/);

      const cloudflareHtml = readFileSync(path.join(outDir, "guides/cloudflare/index.html"), "utf8");
      assert.match(cloudflareHtml, /href="\/guides\/security\/"/);

      const pickerHtml = readFileSync(path.join(outDir, "guides/index.html"), "utf8");
      assert.doesNotMatch(pickerHtml, /"security":/);
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("uses meta.description for meta/og description without rendering an outcome box", () => {
    const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "ob-meta-desc-"));
    try {
      const root = path.resolve(import.meta.dirname, "../..");
      const docsDir = path.join(tmpRoot, "docs");
      const outDir = path.join(tmpRoot, "dist-site");
      mkdirSync(docsDir, { recursive: true });
      writeFileSync(
        path.join(docsDir, "custom.md"),
        '---\nslug: "custom"\ntitle: "Custom Guide"\ndescription: "Custom summary for search and social."\n---\n\n# Custom Guide\n\nBody text.\n'
      );

      const { guides, linkProblems } = buildSite({ root, docsDir, outDir });
      assert.deepEqual(guides, ["custom"]);
      assert.deepEqual(
        linkProblems.filter((p) => p.includes("/guides/custom")),
        []
      );

      const customHtml = readFileSync(path.join(outDir, "guides/custom/index.html"), "utf8");
      assert.match(customHtml, /<meta name="description" content="Custom summary for search and social\.">/);
      assert.match(customHtml, /<meta property="og:description" content="Custom summary for search and social\.">/);
      assert.doesNotMatch(customHtml, /You&#39;ll finish with|You'll finish with/);
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
