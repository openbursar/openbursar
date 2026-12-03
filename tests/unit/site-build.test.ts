import assert from "node:assert/strict";
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { deflateSync } from "node:zlib";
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

  it("omits single-line and multi-line HTML comments while preserving comments inside fenced code blocks", () => {
    const body = [
      "<!-- single-line leading comment -->",
      "",
      "First paragraph.",
      "<!-- comment immediately after paragraph -->",
      "",
      "<!--",
      "  multi-line comment",
      "  TODO(don): remove before launch",
      "-->",
      "",
      "Second paragraph.",
      "",
      "```html",
      "<!-- kept inside code fence -->",
      "```",
    ].join("\n");

    const html = renderGuideArticle({
      meta: { slug: "comments", title: "Comments" },
      body,
    });

    assert.doesNotMatch(html, /single-line leading comment/);
    assert.doesNotMatch(html, /comment immediately after paragraph/);
    assert.doesNotMatch(html, /multi-line comment/);
    assert.doesNotMatch(html, /TODO\(don\)/);
    assert.match(html, /<p class="g-lede">First paragraph\.<\/p>/);
    assert.match(html, /<p>Second paragraph\.<\/p>/);
    assert.match(html, /<pre class="g-code"><code>&lt;!-- kept inside code fence --&gt;<\/code><\/pre>/);
  });

  it("turns external image links into Statement primary buttons, preserves local figure links, and rejects hotlinked images", () => {
    const body = [
      "## 1. Deploy",
      "",
      "1. Click **Deploy to Cloudflare**:",
      "",
      "   [![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/openbursar/openbursar/tree/release)",
      "2. Or open [the README](../README.md), or click [![Deploy on Railway](https://railway.com/button.svg)](https://railway.com/deploy/openbursar) inline.",
      "",
      "[![Bad href](https://example.com/button.svg)](javascript:void0)",
      "",
      '[![Claim screen](screenshots/guides/cf-03.png "Open the dashboard")](./plaid.md)',
    ].join("\n");

    const html = renderGuideArticle({
      meta: { slug: "cloudflare", title: "Deploy on Cloudflare" },
      body,
      guideSlugs: new Map([["plaid.md", { slug: "plaid", title: "Connect Plaid" }]]),
    });

    // Standalone external image link inside step renders our Statement primary button (no external <img>)
    assert.match(
      html,
      /<li><p>Click <strong>Deploy to Cloudflare<\/strong>:<\/p>\n<p class="g-cta"><a class="s-btn s-btn-primary" href="https:\/\/deploy\.workers\.cloudflare\.com\/\?url=https:\/\/github\.com\/openbursar\/openbursar\/tree\/release" target="_blank" rel="noopener noreferrer">Deploy to Cloudflare<\/a><\/p><\/li>/
    );
    // Inline external image link also renders a Statement primary button without hotlinking the badge image
    assert.match(
      html,
      /or click <a class="s-btn s-btn-primary g-cta-inline" href="https:\/\/railway\.com\/deploy\/openbursar" target="_blank" rel="noopener noreferrer">Deploy on Railway<\/a> inline\./
    );
    assert.doesNotMatch(html, /deploy\.workers\.cloudflare\.com\/button/);
    assert.doesNotMatch(html, /railway\.com\/button\.svg/);
    assert.doesNotMatch(html, /\[!<a /);
    // Unsafe href scheme is sanitized
    assert.doesNotMatch(html, /javascript:/i);
    assert.match(html, /<p class="g-cta"><a class="s-btn s-btn-primary" href="#">Bad href<\/a><\/p>/);
    // Local image inside a link keeps the .g-fig figure treatment
    assert.match(
      html,
      /<figure class="g-fig"><div class="g-fig-src">OpenBursar<\/div><a class="g-fig-view" href="\/guides\/plaid\/"><picture><img src="screenshots\/guides\/cf-03\.png" alt="Claim screen" loading="lazy" decoding="async"><\/picture><\/a><figcaption class="g-fig-cap">Open the dashboard<\/figcaption><\/figure>/
    );

    // Empty alt text on external image link fails the build
    assert.throws(
      () =>
        renderGuideArticle({
          meta: { slug: "empty-alt", title: "Empty Alt" },
          body: "[![](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/openbursar/openbursar/tree/release)",
        }),
      /requires non-empty alt text/
    );

    // Non-link external image URLs (figure, .g-shot, inline, angle-bracket, http://, //) fail the build
    assert.throws(
      () =>
        renderGuideArticle({
          meta: { slug: "ext-fig", title: "Ext Fig" },
          body: '![Hotlink](https://example.com/pic.png "Caption")',
        }),
      /external image URLs are not allowed/
    );
    assert.throws(
      () =>
        renderGuideArticle({
          meta: { slug: "ext-shot", title: "Ext Shot" },
          body: '![Hotlink](http://example.com/pic.png "Caption")\n<!-- shot source="Cloudflare" checked="2026-12-02" -->',
        }),
      /external image URLs are not allowed/
    );
    assert.throws(
      () =>
        renderGuideArticle({
          meta: { slug: "ext-inline", title: "Ext Inline" },
          body: "See ![Hotlink](//example.com/pic.png) here.",
        }),
      /external image URLs are not allowed/
    );
    assert.throws(
      () =>
        renderGuideArticle({
          meta: { slug: "ext-angle-inline", title: "Ext Angle Inline" },
          body: "See ![Hotlink](<https://example.com/pic.png>) here.",
        }),
      /external image URLs are not allowed/
    );
    assert.throws(
      () =>
        renderGuideArticle({
          meta: { slug: "inline-empty-alt", title: "Inline Empty Alt" },
          body: "Click [![](<https://deploy.workers.cloudflare.com/button>)](<https://example.com/go>) now.",
        }),
      /requires non-empty alt text/
    );
    assert.throws(
      () =>
        renderGuideArticle({
          meta: { slug: "unsafe-fig", title: "Unsafe Fig" },
          body: "![Bad](<javascript:alert(1)>)",
        }),
      /unsafe image URL scheme/
    );

    // Angle-bracket external image link inline renders as Statement primary button without corrupting URLs
    const angleHtml = renderGuideArticle({
      meta: { slug: "angle-cta", title: "Angle CTA" },
      body: "Click [![Deploy](<https://deploy.workers.cloudflare.com/button>)](<https://example.com/go>) now.",
    });
    assert.match(
      angleHtml,
      /Click <a class="s-btn s-btn-primary g-cta-inline" href="https:\/\/example\.com\/go" target="_blank" rel="noopener noreferrer">Deploy<\/a> now\./
    );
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
      assert.equal(existsSync(path.join(tmp, "404.html")), true);
      assert.equal(existsSync(path.join(tmp, "guides/index.html")), true);
      assert.equal(existsSync(path.join(tmp, "guides/security/index.html")), true);
      assert.equal(existsSync(path.join(tmp, "assets/site.css")), true);
      assert.equal(existsSync(path.join(tmp, "assets/mockups.css")), false);
      assert.equal(existsSync(path.join(tmp, "assets/charts.js")), false);
      assert.equal(existsSync(path.join(tmp, "assets/fx.js")), true);
      assert.equal(existsSync(path.join(tmp, "assets/guides.js")), true);
      const expectedScreens = [
        "overview-hero-desktop-light",
        "overview-hero-desktop-dark",
      ];
      for (const screen of ["overview", "transactions", "investments", "spending"]) {
        for (const device of ["desktop", "phone"]) {
          for (const theme of ["light", "dark"]) {
            expectedScreens.push(`${screen}-${device}-${theme}`);
          }
        }
      }
      assert.equal(expectedScreens.length, 18);
      for (const base of expectedScreens) {
        assert.equal(existsSync(path.join(tmp, `assets/screens/${base}.png`)), true, `missing assets/screens/${base}.png`);
        const webpPath = path.join(tmp, `assets/screens/${base}.webp`);
        assert.equal(existsSync(webpPath), true, `missing assets/screens/${base}.webp`);
        const webpBuf = readFileSync(webpPath);
        assert.equal(webpBuf.subarray(0, 4).toString("ascii"), "RIFF", `${base}.webp: missing RIFF header`);
        assert.equal(webpBuf.subarray(8, 16).toString("ascii"), "WEBPVP8L", `${base}.webp: expected lossless VP8L`);
      }

      const heroPng = readFileSync(path.join(tmp, "assets/screens/overview-hero-desktop-light.png"));
      assert.equal(heroPng.readUInt32BE(16), 2400, "overview-hero-desktop-light.png width");
      assert.equal(heroPng.readUInt32BE(20), 1688, "overview-hero-desktop-light.png height");

      const dashPng = readFileSync(path.join(tmp, "assets/screens/overview-desktop-light.png"));
      assert.equal(dashPng.readUInt32BE(16), 2400, "overview-desktop-light.png width");
      assert.equal(dashPng.readUInt32BE(20), 1840, "overview-desktop-light.png height");
      assert.equal(existsSync(path.join(tmp, "fonts/fraunces-roman-5.3.0.woff2")), true);
      assert.equal(existsSync(path.join(tmp, "favicon.svg")), true);
      assert.equal(existsSync(path.join(tmp, "favicon.ico")), true);
      assert.equal(existsSync(path.join(tmp, "og.png")), true);
      assert.deepEqual(readFileSync(path.join(tmp, "og.png")), readFileSync(path.join(root, "site/og.png")));

      const indexHtml = readFileSync(path.join(tmp, "index.html"), "utf8");
      assert.match(indexHtml, /<link rel="canonical" href="https:\/\/openbursar\.app\/">/);
      assert.match(indexHtml, /<link rel="icon" href="\/favicon\.svg" type="image\/svg\+xml">/);
      assert.match(indexHtml, /<link rel="icon" href="\/favicon\.ico" sizes="any">/);
      assert.match(indexHtml, /<meta property="og:site_name" content="OpenBursar">/);
      assert.match(indexHtml, /<meta property="og:type" content="website">/);
      assert.match(indexHtml, /<meta property="og:title" content="[^"]+">/);
      assert.match(indexHtml, /<meta property="og:description" content="[^"]+">/);
      assert.match(indexHtml, /<meta property="og:url" content="https:\/\/openbursar\.app\/">/);
      assert.match(indexHtml, /<meta name="twitter:card" content="summary_large_image">/);

      const expectedOgUrl = "https://openbursar.app/og.png";
      const expectedOgAlt =
        "OpenBursar. Let the AI you already use read your finances. Read-only for your AI, on your own account, MIT license.";
      for (const rel of ["index.html", "guides/index.html", "guides/cloudflare/index.html", "guides/security/index.html"]) {
        const html = readFileSync(path.join(tmp, rel), "utf8");
        assert.ok(html.includes(`<meta property="og:image" content="${expectedOgUrl}">`), `${rel}: og:image`);
        assert.ok(html.includes('<meta property="og:image:width" content="1200">'), `${rel}: og:image:width`);
        assert.ok(html.includes('<meta property="og:image:height" content="630">'), `${rel}: og:image:height`);
        assert.ok(html.includes(`<meta property="og:image:alt" content="${expectedOgAlt}">`), `${rel}: og:image:alt`);
        assert.ok(html.includes('<meta name="twitter:card" content="summary_large_image">'), `${rel}: twitter:card`);
        assert.ok(html.includes(`<meta name="twitter:image" content="${expectedOgUrl}">`), `${rel}: twitter:image`);
        assert.ok(html.includes(`<meta name="twitter:image:alt" content="${expectedOgAlt}">`), `${rel}: twitter:image:alt`);
      }

      const notFoundHtml = readFileSync(path.join(tmp, "404.html"), "utf8");
      assert.ok(notFoundHtml.includes("<title>Page not found — OpenBursar</title>"), "404.html: title");
      assert.ok(notFoundHtml.includes('<meta name="robots" content="noindex">'), "404.html: noindex");
      assert.ok(notFoundHtml.includes('<header class="site-nav">'), "404.html: site-nav");
      assert.ok(notFoundHtml.includes('<footer class="site-foot">'), "404.html: site-foot");
      assert.ok(notFoundHtml.includes('href="/"'), "404.html: home link");
      assert.ok(notFoundHtml.includes('href="/guides/"'), "404.html: guides link");
      assert.ok(notFoundHtml.includes(`<meta property="og:image" content="${expectedOgUrl}">`), "404.html: og:image");
      assert.equal(notFoundHtml.includes('<link rel="canonical"'), false, "404.html: no canonical");
      assert.equal(notFoundHtml.includes("og:url"), false, "404.html: no og:url");
      assert.equal(notFoundHtml.includes('aria-current="page"'), false, "404.html: no aria-current");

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
      assert.match(indexHtml, /<picture/);
      assert.match(
        indexHtml,
        /<source media="\(max-width: 720px\)" srcset="data:image\/gif;base64,R0lGODlhAQABAIAAAAAAAP\/\/\/yH5BAEAAAAALAAAAAABAAEAAAIBRAA7">/
      );
      assert.match(indexHtml, /type="image\/webp" srcset="\/assets\/screens\/overview-hero-desktop-dark\.webp"/);
      assert.match(indexHtml, /\/assets\/screens\/overview-hero-desktop-dark\.png/);
      assert.match(indexHtml, /type="image\/webp" srcset="\/assets\/screens\/overview-hero-desktop-light\.webp"/);
      assert.match(indexHtml, /\/assets\/screens\/overview-hero-desktop-light\.png/);
      for (const screen of ["overview", "transactions", "investments", "spending"]) {
        for (const device of ["desktop", "phone"]) {
          for (const theme of ["light", "dark"]) {
            assert.match(indexHtml, new RegExp(`/assets/screens/${screen}-${device}-${theme}\\.webp`));
            assert.match(indexHtml, new RegExp(`/assets/screens/${screen}-${device}-${theme}\\.png`));
          }
        }
      }
      assert.match(indexHtml, /<img src="\/assets\/screens\/overview-hero-desktop-light\.png" width="1200" height="844" alt="OpenBursar Overview page with demo data:[^"]+"/);
      assert.match(indexHtml, /<img src="\/assets\/screens\/overview-phone-dark\.png" width="390" height="690" alt=""/);
      assert.match(indexHtml, /<img src="\/assets\/screens\/overview-desktop-light\.png" width="1200" height="920" alt="OpenBursar Overview page with demo data:[^"]+"/);
      assert.match(indexHtml, /<img src="\/assets\/screens\/transactions-desktop-light\.png" width="1200" height="920" alt="OpenBursar Transactions page with demo data:[^"]+"/);
      assert.match(indexHtml, /<img src="\/assets\/screens\/investments-desktop-light\.png" width="1200" height="920" alt="OpenBursar Investments page with demo data:[^"]+"/);
      assert.match(indexHtml, /<img src="\/assets\/screens\/spending-desktop-light\.png" width="1200" height="920" alt="OpenBursar Spending page with demo data:[^"]+"/);
      assert.match(indexHtml, /Demo data/);
      assert.match(indexHtml, /<script src="\/assets\/fx\.js" defer><\/script>/);
      assert.doesNotMatch(indexHtml, /Design mockup/);
      assert.doesNotMatch(indexHtml, /mockups\.css/);
      assert.doesNotMatch(indexHtml, /charts\.js/);

      const fxJs = readFileSync(path.join(tmp, "assets/fx.js"), "utf8");
      assert.match(fxJs, /prefers-reduced-motion:\s*reduce/);
      assert.doesNotMatch(fxJs, /\[data-clone\]/);

      const siteCss = readFileSync(path.join(tmp, "assets/site.css"), "utf8");
      assert.match(siteCss, /overflow-wrap:\s*anywhere/);
      assert.match(
        siteCss,
        /@container dg \(max-width: 720px\)[\s\S]*\.dg \.opts \.opt\s*\{\s*padding:\s*12px 11px 14px;/
      );

      const securityBuiltHtml = readFileSync(path.join(tmp, "guides/security/index.html"), "utf8");
      assert.match(securityBuiltHtml, /<meta name="description" content="[^"]+">/);
      assert.match(securityBuiltHtml, /<link rel="canonical" href="https:\/\/openbursar\.app\/guides\/security\/">/);
      assert.match(securityBuiltHtml, /<meta property="og:url" content="https:\/\/openbursar\.app\/guides\/security\/">/);

      const pickerHtml = readFileSync(path.join(tmp, "guides/index.html"), "utf8");
      assert.doesNotMatch(pickerHtml, /\/assets\/fx\.js/);
      assert.match(pickerHtml, /"cloudflare":/);
      assert.match(pickerHtml, /About 10 minutes/);
      assert.match(pickerHtml, /\$15 a year for banks; brokerages free\./);
      assert.doesNotMatch(pickerHtml, /\$15\/year/);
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

  it("hides railway when includeHosted is false even if railway.md exists", () => {
    const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "ob-hosted-off-"));
    try {
      const root = path.resolve(import.meta.dirname, "../..");
      const liveDocsDir = path.join(root, "docs");
      const docsDir = path.join(tmpRoot, "docs");
      const outDir = path.join(tmpRoot, "dist-site");
      mkdirSync(docsDir, { recursive: true });
      for (const file of readdirSync(liveDocsDir)) {
        if (file.endsWith(".md")) {
          copyFileSync(path.join(liveDocsDir, file), path.join(docsDir, file));
        }
      }
      if (existsSync(path.join(liveDocsDir, "screenshots"))) {
        cpSync(path.join(liveDocsDir, "screenshots"), path.join(docsDir, "screenshots"), { recursive: true });
      }
      writeFileSync(
        path.join(docsDir, "railway.md"),
        '---\nslug: "railway"\ntitle: "Deploy on Railway"\ntime: "About 5 minutes"\ncost: "Hobby plan is $5 a month"\npicker: true\n---\n\n# Deploy on Railway\n\nBody.\n'
      );
      writeFileSync(
        path.join(docsDir, "pikapods.md"),
        '---\nslug: "pikapods"\ntitle: "Deploy on PikaPods"\ntime: "About 5 minutes"\ncost: "$5 a month"\npicker: true\n---\n\n# Deploy on PikaPods\n\nBody.\n'
      );

      const { guides, linkProblems } = buildSite({ root, docsDir, outDir, includeHosted: false });
      assert.equal(guides.includes("railway"), false);
      assert.equal(guides.includes("pikapods"), false);
      assert.equal(existsSync(path.join(outDir, "guides/railway/index.html")), false);
      assert.equal(existsSync(path.join(outDir, "guides/pikapods/index.html")), false);
      assert.deepEqual(linkProblems, []);

      const indexHtml = readFileSync(path.join(outDir, "index.html"), "utf8");
      assert.match(indexHtml, /<div class="ways is-one">/);
      assert.doesNotMatch(indexHtml, /ways is-3/);
      assert.match(indexHtml, /Your own Cloudflare account, or your machine/);
      assert.match(indexHtml, /It lives in your own Cloudflare account or on your machine\./);
      assert.doesNotMatch(indexHtml, /\{\{compareDataLives\}\}/);
      assert.match(indexHtml, /<td class="n">\$0 to \$15<\/td>/);
      assert.match(indexHtml, /<dt>Cost a year<\/dt><dd>\$0 to \$15<\/dd>/);
      assert.doesNotMatch(indexHtml, /\$0 to \$15 on Cloudflare or Docker/);
      assert.doesNotMatch(indexHtml, /Railway charges about/);
      assert.doesNotMatch(indexHtml, /railway|pikapods/i);

      const pickerHtml = readFileSync(path.join(outDir, "guides/index.html"), "utf8");
      const hostMatches = [...pickerHtml.matchAll(/data-host="([^"]+)"/g)].map((m) => m[1]);
      assert.deepEqual(hostMatches, ["cloudflare", "docker", "dockerpublic"]);
      assert.doesNotMatch(pickerHtml, /opts is-hosted/);
      assert.doesNotMatch(pickerHtml, /railway|pikapods/i);

      const pickerDataMatch = pickerHtml.match(/<script id="guide-picker-data" type="application\/json">([\s\S]*?)<\/script>/);
      assert.ok(pickerDataMatch);
      const pickerData = JSON.parse(pickerDataMatch[1].replace(/\\u003c/g, "<"));
      assert.equal("railway" in pickerData, false);
      assert.equal("pikapods" in pickerData, false);
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("renders railway on landing, picker, sidebar, and guides when includeHosted is true", () => {
    const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "ob-hosted-on-"));
    try {
      const root = path.resolve(import.meta.dirname, "../..");
      const liveDocsDir = path.join(root, "docs");
      const docsDir = path.join(tmpRoot, "docs");
      const outDirNoDisc = path.join(tmpRoot, "dist-no-disc");
      const outDirWithDisc = path.join(tmpRoot, "dist-with-disc");
      mkdirSync(docsDir, { recursive: true });
      for (const file of readdirSync(liveDocsDir)) {
        if (file.endsWith(".md")) {
          copyFileSync(path.join(liveDocsDir, file), path.join(docsDir, file));
        }
      }
      if (existsSync(path.join(liveDocsDir, "screenshots"))) {
        cpSync(path.join(liveDocsDir, "screenshots"), path.join(docsDir, "screenshots"), { recursive: true });
      }
      writeFileSync(
        path.join(docsDir, "railway.md"),
        '---\nslug: "railway"\ntitle: "Deploy on Railway"\ntime: "About 5 minutes"\ncost: "Hobby plan is $5 a month (always-on; includes $5 usage credit)"\npicker: true\n---\n\n# Deploy on Railway\n\nBody.\n'
      );
      writeFileSync(
        path.join(docsDir, "pikapods.md"),
        '---\nslug: "pikapods"\ntitle: "Deploy on PikaPods"\ntime: "About 5 minutes"\ncost: "$5 a month"\npicker: true\n---\n\n# Deploy on PikaPods\n\nBody.\n'
      );

      const { guides, linkProblems } = buildSite({
        root,
        docsDir,
        outDir: outDirNoDisc,
        includeHosted: true,
        hostedDisclosure: "",
      });
      assert.equal(guides.includes("railway"), true);
      assert.equal(guides.includes("pikapods"), false);
      assert.deepEqual(linkProblems, []);
      assert.equal(existsSync(path.join(outDirNoDisc, "guides/railway/index.html")), true);
      assert.equal(existsSync(path.join(outDirNoDisc, "guides/pikapods/index.html")), false);

      const indexHtml = readFileSync(path.join(outDirNoDisc, "index.html"), "utf8");
      assert.match(indexHtml, /You can also have Railway run the Docker image for you, or keep everything on your own hardware\./);
      assert.match(indexHtml, /It lives in your own Cloudflare account, with a host you choose, or on your machine\./);
      assert.match(indexHtml, /<div class="ways">/);
      assert.doesNotMatch(indexHtml, /ways is-3/);
      assert.doesNotMatch(indexHtml, /ways is-one/);
      assert.doesNotMatch(indexHtml, /pikapods/i);
      assert.doesNotMatch(indexHtml, /\{\{/);

      const waysSection = indexHtml.match(/<div class="ways">([\s\S]*?)<\/div>\s*<\/div>\s*<\/div><\/section>/);
      assert.ok(waysSection, "expected .ways section");
      const wayHeadings = [...waysSection[1].matchAll(/<h3>([^<]+)<\/h3>/g)].map((m) => m[1]);
      assert.deepEqual(wayHeadings, ["Railway", "Docker"]);
      assert.equal((waysSection[1].match(/<dt>Your data<\/dt>/g) || []).length, 2);
      assert.match(waysSection[1], /On Railway&#39;s servers, in your account|On Railway's servers, in your account/);
      assert.match(waysSection[1], /Click Redeploy, or turn on Railway&#39;s Image Auto Updates|Click Redeploy, or turn on Railway's Image Auto Updates/);
      assert.match(waysSection[1], /On your own disk/);
      assert.doesNotMatch(waysSection[1], /OpenBursar receives a share/);

      assert.match(indexHtml, /<td class="n">\$0 to \$15 on Cloudflare or Docker<\/td>/);
      assert.match(indexHtml, /<dt>Cost a year<\/dt><dd>\$0 to \$15 on Cloudflare or Docker<\/dd>/);
      assert.match(
        indexHtml,
        /Cloudflare&#39;s optional Workers Paid plan is \$5 a month\. Railway charges about \$60 a year\.|Cloudflare's optional Workers Paid plan is \$5 a month\. Railway charges about \$60 a year\./
      );

      assert.equal(
        (indexHtml.match(/Your own Cloudflare account, a host you choose, or your machine/g) || []).length,
        2
      );

      const siteCss = readFileSync(path.join(outDirNoDisc, "assets/site.css"), "utf8");
      assert.match(siteCss, /\.opts\.is-hosted\s*\{\s*grid-template-columns:\s*repeat\(4,\s*minmax\(0,\s*1fr\)\);/);
      assert.match(
        siteCss,
        /@container dg \(max-width: 720px\)[\s\S]*\.opts\.is-hosted\s*\{\s*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\);/
      );
      assert.match(
        siteCss,
        /@container dg \(max-width: 720px\)[\s\S]*\.dg \.opts \.opt\s*\{\s*padding:\s*12px 11px 14px;/
      );
      assert.doesNotMatch(siteCss, /\.ways\.is-3/);

      const pickerHtml = readFileSync(path.join(outDirNoDisc, "guides/index.html"), "utf8");
      assert.match(pickerHtml, /<div class="opts is-hosted">/);
      const hostMatches = [...pickerHtml.matchAll(/data-host="([^"]+)"/g)].map((m) => m[1]);
      assert.deepEqual(hostMatches, ["cloudflare", "railway", "docker", "dockerpublic"]);
      assert.doesNotMatch(pickerHtml, /pikapods/i);

      const pickerDataMatch = pickerHtml.match(/<script id="guide-picker-data" type="application\/json">([\s\S]*?)<\/script>/);
      assert.ok(pickerDataMatch);
      const pickerData = JSON.parse(pickerDataMatch[1].replace(/\\u003c/g, "<"));
      assert.equal(pickerData.railway.time, "About 5 minutes");
      assert.equal("pikapods" in pickerData, false);

      const sidebarMatch = pickerHtml.match(/<aside class="dg-side"[\s\S]*?<\/aside>/);
      assert.ok(sidebarMatch);
      const hostingSlice = sidebarMatch[0].match(/<div class="lbl">Hosting<\/div>([\s\S]*?)<div class="lbl">Data sources<\/div>/);
      assert.ok(hostingSlice);
      const hostingLabels = [...hostingSlice[1].matchAll(/<span>([^<]+)<\/span>/g)].map((m) => m[1]);
      assert.deepEqual(hostingLabels, ["Cloudflare", "Railway", "Docker"]);

      const guidesJs = readFileSync(path.join(outDirNoDisc, "assets/guides.js"), "utf8");
      assert.match(guidesJs, /host === "cloudflare" \|\| host === "railway"/);
      assert.doesNotMatch(guidesJs, /pikapods/i);

      buildSite({
        root,
        docsDir,
        outDir: outDirWithDisc,
        includeHosted: true,
        hostedDisclosure: "OpenBursar receives a share of what you pay Railway.",
      });
      const indexWithDisc = readFileSync(path.join(outDirWithDisc, "index.html"), "utf8");
      assert.match(
        indexWithDisc,
        /<div class="ways">[\s\S]*?<\/div>\s*<p class="cmp-note">OpenBursar receives a share of what you pay Railway\.<\/p>/
      );

      // Verify compare footnote derives annual host costs from guide front matter
      const outDirCustomCost = path.join(tmpRoot, "dist-custom-cost");
      writeFileSync(
        path.join(docsDir, "railway.md"),
        '---\nslug: "railway"\ntitle: "Deploy on Railway"\ntime: "About 5 minutes"\ncost: "Pro plan is $10 a month"\npicker: true\n---\n\n# Deploy on Railway\n\nBody.\n'
      );
      buildSite({ root, docsDir, outDir: outDirCustomCost, includeHosted: true });
      const indexCustomCost = readFileSync(path.join(outDirCustomCost, "index.html"), "utf8");
      assert.match(
        indexCustomCost,
        /Railway charges about \$120 a year\./
      );
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function makeMinimalPng(width: number, height: number): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const rowSize = 1 + width * 4;
  const raw = Buffer.alloc(rowSize * height);
  const idat = deflateSync(raw);
  return Buffer.concat([sig, makePngChunk("IHDR", ihdr), makePngChunk("IDAT", idat), makePngChunk("IEND", Buffer.alloc(0))]);
}

describe("third-party guide figures (.g-shot)", () => {
  it("renders .g-shot figures, lossless VP8L WebP, marks, width cap, and once-per-guide note", () => {
    const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "ob-shots-"));
    const root = path.resolve(import.meta.dirname, "../..");
    const docsDir = path.join(tmpRoot, "docs");
    const outDir = path.join(tmpRoot, "dist");
    try {
      mkdirSync(path.join(docsDir, "screenshots/guides"), { recursive: true });
      writeFileSync(path.join(docsDir, "screenshots/guides/cf-01-setup.png"), makeMinimalPng(800, 600));
      writeFileSync(path.join(docsDir, "screenshots/guides/cf-02-deploy.png"), makeMinimalPng(1200, 840));

      writeFileSync(
        path.join(docsDir, "cloudflare.md"),
        [
          "---",
          'slug: "cloudflare"',
          'title: "Deploy on Cloudflare"',
          'time: "About 5 minutes"',
          "picker: true",
          "---",
          "",
          "# Deploy on Cloudflare",
          "",
          "Lede paragraph.",
          "",
          "## Steps",
          "",
          "1. Open the setup panel.",
          "",
          '   ![Setup form with Project name openbursar.](screenshots/guides/cf-01-setup.png "Check the project name.")',
          '   <!-- shot source="Cloudflare dashboard" checked="2026-12-02" -->',
          "",
          "2. Fill in the passphrase.",
          "",
          '   ![Deploy form with OWNER_PASSPHRASE empty.](screenshots/guides/cf-02-deploy.png "Leave everything as it is and type a passphrase in OWNER_PASSPHRASE.")',
          "",
          '   <!-- shot source="Cloudflare dashboard" checked="2026-12-02" marks="1@4,72 2@4,90 box@3,70,94,8" -->',
          "",
        ].join("\n")
      );

      writeFileSync(
        path.join(docsDir, "docker.md"),
        [
          "---",
          'slug: "docker"',
          'title: "Run with Docker"',
          'time: "About 2 minutes"',
          "picker: true",
          "---",
          "",
          "# Run with Docker",
          "",
          "Lede without shots.",
          "",
          "## Steps",
          "",
          "1. Run docker compose up.",
        ].join("\n")
      );

      const { linkProblems, warnings } = buildSite({
        root,
        docsDir,
        outDir,
        now: new Date("2026-12-02T12:00:00Z"),
      });
      assert.deepEqual(linkProblems, []);
      assert.deepEqual(warnings, []);

      const cfHtml = readFileSync(path.join(outDir, "guides/cloudflare/index.html"), "utf8");
      const dockerHtml = readFileSync(path.join(outDir, "guides/docker/index.html"), "utf8");

      const noteText =
        "Screens from other services change. If yours looks different, go by the field names in the steps.";
      assert.equal(cfHtml.split(noteText).length - 1, 1);
      assert.match(cfHtml, /<\/header>\s*<div class="g-note"><p>Screens from other services change\./);
      assert.doesNotMatch(dockerHtml, /Screens from other services change/);

      // Width caps: 800px -> --shot-w:400px; 1200px -> --shot-w:560px
      assert.match(cfHtml, /<figure class="g-shot" style="--shot-w:400px">/);
      assert.match(cfHtml, /<figure class="g-shot" style="--shot-w:560px">/);

      // Exact .g-shot structure and marks as siblings of .g-shot-view
      assert.match(cfHtml, /<div class="g-shot-src">Cloudflare dashboard<\/div>/);
      assert.match(
        cfHtml,
        /<div class="g-shot-frame"><a class="g-shot-view" href="\/assets\/guides\/cf-02-deploy\.png" target="_blank" rel="noopener noreferrer" aria-label="Open the full-size image"><picture><source type="image\/webp" srcset="\/assets\/guides\/cf-02-deploy\.webp"><img src="\/assets\/guides\/cf-02-deploy\.png" width="600" height="420" alt="Deploy form with OWNER_PASSPHRASE empty\." loading="lazy" decoding="async"><\/picture><\/a><span class="g-shot-mark" style="left:4%;top:72%" aria-hidden="true">1<\/span><span class="g-shot-mark" style="left:4%;top:90%" aria-hidden="true">2<\/span><span class="g-shot-box" style="left:3%;top:70%;width:94%;height:8%" aria-hidden="true"><\/span><\/div>/
      );
      assert.match(
        cfHtml,
        /<figcaption class="g-shot-cap"><span class="g-shot-text">Leave everything as it is and type a passphrase in OWNER_PASSPHRASE\.<\/span><span class="g-shot-date">Checked 2 Dec 2026<\/span><\/figcaption>/
      );

      // Lossless VP8L WebP magic bytes
      for (const name of ["cf-01-setup", "cf-02-deploy"]) {
        assert.equal(existsSync(path.join(outDir, `assets/guides/${name}.png`)), true);
        const webpPath = path.join(outDir, `assets/guides/${name}.webp`);
        assert.equal(existsSync(webpPath), true);
        const buf = readFileSync(webpPath);
        assert.equal(buf.subarray(0, 4).toString("ascii"), "RIFF");
        assert.equal(buf.subarray(8, 16).toString("ascii"), "WEBPVP8L");
      }

      // Plain image without <!-- shot --> renders as .g-fig with OpenBursar label, full-size link, and no stray '!'
      const plainHtml = renderGuideArticle({
        meta: { slug: "plain", title: "Plain" },
        body: '![Product screen](screenshots/overview.png "Overview")',
      });
      assert.match(
        plainHtml,
        /<figure class="g-fig"><div class="g-fig-src">OpenBursar<\/div><a class="g-fig-view" href="screenshots\/overview\.png" target="_blank" rel="noopener noreferrer" aria-label="Open the full-size image"><picture><img src="screenshots\/overview\.png" alt="Product screen" loading="lazy" decoding="async"><\/picture><\/a><figcaption class="g-fig-cap">Overview<\/figcaption><\/figure>/
      );
      assert.doesNotMatch(plainHtml, /!<a /);
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("renders OpenBursar product figures (.g-fig) with --fig-w, source label, full-size link, WebP picture, and CSS rules", () => {
    const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "ob-fig-css-"));
    const root = path.resolve(import.meta.dirname, "../..");
    const docsDir = path.join(tmpRoot, "docs");
    const outDir = path.join(tmpRoot, "dist");
    try {
      mkdirSync(path.join(docsDir, "screenshots/guides"), { recursive: true });
      writeFileSync(path.join(docsDir, "screenshots/guides/cf-03-claim.png"), makeMinimalPng(960, 948));
      writeFileSync(path.join(docsDir, "screenshots/guides/cf-05-checklist.png"), makeMinimalPng(1440, 1704));
      writeFileSync(
        path.join(docsDir, "docker.md"),
        '---\nslug: "docker"\ntitle: "Run with Docker"\ntime: "About 5 minutes"\ncost: "$0"\npicker: true\n---\n\n# Run with Docker\n\nBody.\n'
      );
      writeFileSync(
        path.join(docsDir, "cloudflare.md"),
        [
          "---",
          'slug: "cloudflare"',
          'title: "Deploy on Cloudflare"',
          'time: "About 10 minutes"',
          'cost: "$0"',
          "picker: true",
          "---",
          "",
          "# Deploy on Cloudflare",
          "",
          "## 2. Claim the site",
          "",
          '![Claim screen](screenshots/guides/cf-03-claim.png "Enter your setup code.")',
          "",
          '![Setup checklist](screenshots/guides/cf-05-checklist.png "Steps 1 to 4 are done.")',
          "",
        ].join("\n")
      );

      const res = buildSite({ root, docsDir, outDir });
      assert.deepEqual(res.warnings, []);
      assert.deepEqual(checkSiteLinks(outDir), []);

      const cfHtml = readFileSync(path.join(outDir, "guides/cloudflare/index.html"), "utf8");
      // Product figures do NOT trigger the third-party disclaimer note or Checked date
      assert.doesNotMatch(cfHtml, /Screens from other services change\./);
      assert.doesNotMatch(cfHtml, /g-shot-date/);
      // --fig-w carries CSS width (file width / 2); CSS caps at 560px
      assert.match(
        cfHtml,
        /<figure class="g-fig" style="--fig-w:480px"><div class="g-fig-src">OpenBursar<\/div><a class="g-fig-view" href="\/assets\/guides\/cf-03-claim\.png" target="_blank" rel="noopener noreferrer" aria-label="Open the full-size image"><picture><source type="image\/webp" srcset="\/assets\/guides\/cf-03-claim\.webp"><img src="\/assets\/guides\/cf-03-claim\.png" width="480" height="474" alt="Claim screen" loading="lazy" decoding="async"><\/picture><\/a><figcaption class="g-fig-cap">Enter your setup code\.<\/figcaption><\/figure>/
      );
      assert.match(
        cfHtml,
        /<figure class="g-fig" style="--fig-w:720px"><div class="g-fig-src">OpenBursar<\/div><a class="g-fig-view" href="\/assets\/guides\/cf-05-checklist\.png" target="_blank" rel="noopener noreferrer" aria-label="Open the full-size image"><picture><source type="image\/webp" srcset="\/assets\/guides\/cf-05-checklist\.webp"><img src="\/assets\/guides\/cf-05-checklist\.png" width="720" height="852" alt="Setup checklist" loading="lazy" decoding="async"><\/picture><\/a><figcaption class="g-fig-cap">Steps 1 to 4 are done\.<\/figcaption><\/figure>/
      );

      const siteCss = readFileSync(path.join(outDir, "assets/site.css"), "utf8");
      assert.match(siteCss, /\.g-fig\s*\{\s*margin:\s*20px 0 30px;\s*width:\s*min\(var\(--fig-w, 560px\), 560px, 100%\);/);
      assert.match(siteCss, /\.g-shot\s*\{\s*margin:\s*20px 0 24px;\s*width:\s*min\(var\(--shot-w, 560px\), 560px, 100%\);/);
      assert.match(siteCss, /\.g-fig-src\s*\{[^}]*text-transform:\s*uppercase;/);
      assert.match(
        siteCss,
        /\.g-fig-view\s*\{[^}]*border:\s*1px solid var\(--rs\);\s*box-shadow:\s*6px 6px 0 var\(--hair-2\);/
      );
      assert.match(
        siteCss,
        /\.g-fig-cap\s*\{\s*margin-top:\s*18px;\s*font:\s*italic 400 14\.5px\/1\.4 var\(--serif\);\s*color:\s*var\(--text-2\);/
      );
      assert.match(siteCss, /\.dg:not\(\[data-ob="light"\]\) \.g-fig-view img\s*\{\s*filter:\s*brightness\(\.9\);/);
      assert.match(siteCss, /\.dg\[data-ob="dark"\] \.g-fig-view img\s*\{\s*filter:\s*brightness\(\.9\);/);
      assert.match(
        siteCss,
        /@container dg \(max-width: 720px\)[\s\S]*\.g-fig\s*\{\s*width:\s*100%;\s*padding-right:\s*4px;\s*\}[\s\S]*box-shadow:\s*4px 4px 0 var\(--hair-2\);/
      );
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("fails build on missing alt, source, checked, >4 marks, >1 box, or missing image file", () => {
    const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "ob-shot-err-"));
    const root = path.resolve(import.meta.dirname, "../..");
    const docsDir = path.join(tmpRoot, "docs");
    const outDir = path.join(tmpRoot, "dist");
    try {
      mkdirSync(path.join(docsDir, "screenshots/guides"), { recursive: true });
      writeFileSync(path.join(docsDir, "screenshots/guides/ok.png"), makeMinimalPng(800, 600));

      const cases = [
        {
          name: "missing alt",
          md: '![](screenshots/guides/ok.png "Cap.")\n<!-- shot source="S" checked="2026-12-02" -->',
          expect: /missing alt text/,
        },
        {
          name: "missing source",
          md: '![Alt](screenshots/guides/ok.png "Cap.")\n<!-- shot checked="2026-12-02" -->',
          expect: /missing source/,
        },
        {
          name: "invalid checked",
          md: '![Alt](screenshots/guides/ok.png "Cap.")\n<!-- shot source="S" checked="2026-02-30" -->',
          expect: /invalid checked date/,
        },
        {
          name: ">4 marks",
          md: '![Alt](screenshots/guides/ok.png "Cap.")\n<!-- shot source="S" checked="2026-12-02" marks="1@1,1 2@2,2 3@3,3 4@4,4 1@5,5" -->',
          expect: /at most 4 number marks/,
        },
        {
          name: ">1 box",
          md: '![Alt](screenshots/guides/ok.png "Cap.")\n<!-- shot source="S" checked="2026-12-02" marks="box@1,1,2,2 box@3,3,4,4" -->',
          expect: /at most 1 outline box/,
        },
        {
          name: "missing image",
          md: '![Alt](screenshots/guides/missing.png "Cap.")\n<!-- shot source="S" checked="2026-12-02" -->',
          expect: /missing image file/,
        },
      ];

      for (const c of cases) {
        writeFileSync(
          path.join(docsDir, "cloudflare.md"),
          `---\nslug: "cloudflare"\ntitle: "CF"\n---\n\n${c.md}\n`
        );
        assert.throws(() => buildSite({ root, docsDir, outDir }), c.expect, c.name);
      }
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("supports density and the automatic wide variant, and rejects bad density", () => {
    const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "ob-shot-density-"));
    const root = path.resolve(import.meta.dirname, "../..");
    const docsDir = path.join(tmpRoot, "docs");
    const outDir = path.join(tmpRoot, "dist");
    const shot = (file: string, extra = "") =>
      `![Alt text](screenshots/guides/${file} "Cap.")\n<!-- shot source="S" checked="2026-12-02"${extra} -->`;
    const write = (md: string) =>
      writeFileSync(path.join(docsDir, "cloudflare.md"), `---\nslug: "cloudflare"\ntitle: "CF"\n---\n\n${md}\n`);
    try {
      mkdirSync(path.join(docsDir, "screenshots/guides"), { recursive: true });
      const g = path.join(docsDir, "screenshots/guides");
      writeFileSync(path.join(g, "tall.png"), makeMinimalPng(1449, 1200));
      writeFileSync(path.join(g, "strip.png"), makeMinimalPng(1449, 600));
      writeFileSync(path.join(g, "strip2x.png"), makeMinimalPng(2000, 500));
      writeFileSync(path.join(g, "small.png"), makeMinimalPng(400, 200));
      const now = new Date("2026-12-02T12:00:00Z");

      write(
        [
          shot("tall.png", ' density="1"'),
          shot("strip.png", ' density="1"'),
          shot("strip2x.png"),
          shot("strip2x.png", ' density="2"'),
        ].join("\n\n")
      );
      buildSite({ root, docsDir, outDir, now });
      const html = readFileSync(path.join(outDir, "guides/cloudflare/index.html"), "utf8");
      // 1x tall: not wide, capped at 560
      assert.match(html, /<figure class="g-shot" style="--shot-w:560px">[^]*?width="1449" height="1200"/);
      // 1x strip: wide, capped at 720
      assert.match(html, /<figure class="g-shot is-wide" style="--shot-w:720px">[^]*?width="1449" height="600"/);
      // default density 2: 2000x500 -> 1000x250 css, wide, 720 cap; explicit "2" is identical
      assert.equal((html.match(/<figure class="g-shot is-wide" style="--shot-w:720px">[^]*?width="1000" height="250"/g) ?? []).length, 2);

      // 2x default rendering unchanged when attribute absent
      write(shot("tall.png"));
      buildSite({ root, docsDir, outDir, now });
      const def = readFileSync(path.join(outDir, "guides/cloudflare/index.html"), "utf8");
      assert.match(def, /<figure class="g-shot" style="--shot-w:560px">[^]*?width="725" height="600"/);

      for (const [md, expect] of [
        [shot("tall.png", ' density="3"'), /invalid density "3"/],
        [shot("tall.png", ' density=""'), /invalid density ""/],
        [shot("tall.png", ' density="1.5"'), /invalid density "1\.5"/],
        [shot("small.png", ' density="1"'), /at least 480px wide/],
      ] as const) {
        write(md);
        assert.throws(() => buildSite({ root, docsDir, outDir, now }), expect, md);
      }

      const css = readFileSync(path.join(root, "site/site.css"), "utf8");
      assert.match(css, /\.g-shot\.is-wide\s*\{\s*width:\s*min\(var\(--shot-w, 720px\), 720px, 100%\);/);
      assert.match(css, /\.g-shot, \.g-shot\.is-wide\s*\{\s*width:\s*100%;/);
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("emits staleness warning when checked date is >180 days old and none at <=180 days", () => {
    const tmpRoot = mkdtempSync(path.join(os.tmpdir(), "ob-shot-stale-"));
    const root = path.resolve(import.meta.dirname, "../..");
    const docsDir = path.join(tmpRoot, "docs");
    const outDir = path.join(tmpRoot, "dist");
    try {
      mkdirSync(path.join(docsDir, "screenshots/guides"), { recursive: true });
      writeFileSync(path.join(docsDir, "screenshots/guides/cf-01.png"), makeMinimalPng(800, 600));
      writeFileSync(
        path.join(docsDir, "cloudflare.md"),
        [
          "---",
          'slug: "cloudflare"',
          'title: "CF"',
          "---",
          "",
          '![Alt](screenshots/guides/cf-01.png "Caption.")',
          '<!-- shot source="Cloudflare dashboard" checked="2026-06-01" -->',
        ].join("\n")
      );

      // 2026-06-01 + 180 days = 2026-11-28 (no warning)
      const fresh = buildSite({
        root,
        docsDir,
        outDir,
        now: new Date("2026-11-28T00:00:00Z"),
      });
      assert.deepEqual(fresh.warnings, []);

      // 2026-06-01 + 181 days = 2026-11-29 (warning, build succeeds)
      const stale = buildSite({
        root,
        docsDir,
        outDir,
        now: new Date("2026-11-29T00:00:00Z"),
      });
      assert.equal(stale.warnings.length, 1);
      assert.match(stale.warnings[0], /cloudflare\.md \(screenshots\/guides\/cf-01\.png\): checked date 2026-06-01 is more than 180 days old/);
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("checkSiteLinks catches broken and external <img src> targets", () => {
    const tmp = mkdtempSync(path.join(os.tmpdir(), "ob-img-links-"));
    try {
      writeFileSync(
        path.join(tmp, "index.html"),
        '<img src="/assets/guides/missing.png" alt="x"><img src="https://deploy.workers.cloudflare.com/button" alt="y">'
      );
      const problems = checkSiteLinks(tmp);
      assert.equal(problems.length, 2);
      assert.match(problems[0], /broken image "\/assets\/guides\/missing\.png"/);
      assert.match(problems[1], /external image "https:\/\/deploy\.workers\.cloudflare\.com\/button" is not allowed/);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
