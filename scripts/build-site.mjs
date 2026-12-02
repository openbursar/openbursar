/**
 * Static site generator for openbursar.app (Site PR 1: guides, picker, assets, link check).
 * Run via `node scripts/build-site.mjs` or `npm run build:site`.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkSiteLinks } from "./site/check-links.mjs";
import { escapeHtml, parseFrontMatter, renderGuideArticle } from "./site/markdown.mjs";

const REPO_URL = "https://github.com/openbursar/openbursar";

const HEADERS_FILE = `/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  X-Frame-Options: DENY
  Content-Security-Policy: frame-ancestors 'none'

/fonts/*
  Cache-Control: public, max-age=31536000, immutable
`;

const SIDEBAR_GROUPS = [
  {
    label: "Start",
    items: [{ slug: "start", href: "/guides", title: "Choose your path", time: "" }],
  },
  {
    label: "Hosting",
    items: [
      { slug: "cloudflare", label: "Cloudflare" },
      { slug: "docker", label: "Docker" },
    ],
  },
  {
    label: "Data sources",
    items: [
      { slug: "plaid", label: "Plaid" },
      { slug: "simplefin", label: "SimpleFIN" },
      { slug: "snaptrade", label: "SnapTrade" },
      { slug: "csv", label: "CSV import" },
    ],
  },
  {
    label: "Then",
    items: [
      { slug: "assistant", label: "Connect your AI assistant" },
      { slug: "local-mcp", label: "Local MCP (stdio)" },
    ],
  },
];

const PICKER_SUBTITLES = {
  cloudflare: "Your own copy of the code, built by Cloudflare",
  docker: "Run it on your own machine or server",
  plaid: "Keys, a test bank now, real accounts on the free Trial plan",
  simplefin: "Banks and cards via SimpleFIN Bridge",
  snaptrade: "Brokerage holdings and activity",
  csv: "Bring in an export from a bank or another app",
  assistant: "Add your site as a connector and approve it",
  "local-mcp": "Connect a terminal or desktop agent on the same machine",
};

const GROUP_KICKERS = new Map([
  ["cloudflare", "Hosting"],
  ["docker", "Hosting"],
  ["plaid", "Data sources"],
  ["simplefin", "Data sources"],
  ["snaptrade", "Data sources"],
  ["csv", "Data sources"],
  ["assistant", "Connecting your AI"],
  ["local-mcp", "Connecting your AI"],
]);

/** Extract setup step titles from `src/ui/setup-steps.ts` without a TS compiler. */
function loadSetupStepTitles(root) {
  const file = path.join(root, "src/ui/setup-steps.ts");
  if (!existsSync(file)) return null;
  const src = readFileSync(file, "utf8");
  const titles = {};
  const re = /^\s*([a-z0-9_]+)\s*:\s*"([^"]+)"/gm;
  let m;
  while ((m = re.exec(src)) !== null) {
    titles[m[1]] = m[2];
  }
  return titles;
}

/** Extract @font-face and Regalia light/dark token blocks from `src/client/globals.css`. */
function extractTokensCss(root) {
  const globalsPath = path.join(root, "src/client/globals.css");
  const css = readFileSync(globalsPath, "utf8");
  const marker = "/* ---------- base ---------- */";
  const idx = css.indexOf(marker);
  return idx === -1 ? css : css.slice(0, idx).trimEnd();
}

function parseFirstMinutes(timeStr) {
  if (!timeStr) return 0;
  const m = /\d+/.exec(String(timeStr));
  return m ? Number(m[0]) : 0;
}

function renderNav({ active, securityHref }) {
  return `<header class="site-nav">
  <div class="s-wrap">
    <div class="site-top">
      <a class="site-brand" href="/"><i>B</i><span>OpenBursar</span></a>
      <a class="s-btn s-btn-primary s-btn-sm" href="/guides/cloudflare">Deploy on Cloudflare</a>
    </div>
    <div class="site-dbl" aria-hidden="true"></div>
    <nav class="site-links" aria-label="Primary">
      <a href="/"${active === "home" ? ' class="is-on" aria-current="page"' : ""}>Overview</a>
      <a href="/guides"${active === "guides" ? ' class="is-on" aria-current="page"' : ""}>Guides</a>
      <a href="${escapeHtml(securityHref)}"${active === "security" ? ' class="is-on" aria-current="page"' : ""}>Security</a>
      <a class="sp" href="${REPO_URL}" target="_blank" rel="noopener noreferrer">GitHub</a>
    </nav>
  </div>
</header>`;
}

function renderFooter({ securityHref }) {
  return `<footer class="site-foot">
  <div class="s-wrap">
    <div class="site-dbl" aria-hidden="true"></div>
    <div class="site-foot-in">
      <a class="site-brand" href="/"><i>B</i><span>OpenBursar</span></a>
      <nav aria-label="Footer">
        <a href="/guides">Guides</a>
        <a href="${escapeHtml(securityHref)}">Security model</a>
        <a href="${REPO_URL}" target="_blank" rel="noopener noreferrer">GitHub</a>
        <a href="${REPO_URL}/blob/main/LICENSE" target="_blank" rel="noopener noreferrer">MIT licence</a>
      </nav>
      <span>Open-source personal finance</span>
    </div>
  </div>
</footer>`;
}

function renderSidebar({ activeSlug, guidesBySlug }) {
  const parts = [];
  for (const group of SIDEBAR_GROUPS) {
    const visibleItems = group.items.filter((item) => {
      if (item.slug === "start") return true;
      const g = guidesBySlug.get(item.slug);
      return g && g.meta.picker !== false;
    });
    if (!visibleItems.length) continue;

    parts.push(`<div class="lbl">${escapeHtml(group.label)}</div>`);
    for (const item of visibleItems) {
      const href = item.href || `/guides/${item.slug}`;
      const isCurrent = item.slug === activeSlug;
      const g = guidesBySlug.get(item.slug);
      const label = item.label || item.title || g?.meta.title || item.slug;
      const mins = g ? parseFirstMinutes(g.meta.time) : 0;
      const timeBadge = mins ? `<small>${mins} min</small>` : "";
      parts.push(
        `<a href="${escapeHtml(href)}"${isCurrent ? ' aria-current="page"' : ""}><span>${escapeHtml(label)}</span>${timeBadge}</a>`
      );
    }
  }
  return `<aside class="dg-side" aria-label="Guides navigation">\n${parts.join("\n")}\n</aside>`;
}

function wrapPage({ title, description, bodyHtml, activeNav, securityHref, extraScripts = "" }) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)} — OpenBursar</title>
  ${description ? `<meta name="description" content="${escapeHtml(description)}">` : ""}
  <link rel="preload" href="/fonts/fraunces-roman-5.3.0.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="preload" href="/fonts/source-sans-3-5.3.1.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="stylesheet" href="/assets/site.css">
</head>
<body>
  <div class="dg">
    ${renderNav({ active: activeNav, securityHref })}
    ${bodyHtml}
    ${renderFooter({ securityHref })}
  </div>
  ${extraScripts}
</body>
</html>
`;
}

function renderPickerPage({ guidesBySlug, securityHref }) {
  const pickerData = {};
  for (const [slug, g] of guidesBySlug.entries()) {
    if (g.meta.picker === false) continue;
    pickerData[slug] = {
      title: g.meta.title,
      subtitle: PICKER_SUBTITLES[slug] || g.meta.outcome || "",
      time: g.meta.time || "",
    };
  }

  // Static default path (Cloudflare + Demo data -> cloudflare + assistant)
  const defaultSlugs = ["cloudflare", "assistant"].filter((s) => guidesBySlug.has(s));
  const defaultMins = defaultSlugs.reduce((sum, s) => sum + parseFirstMinutes(guidesBySlug.get(s)?.meta.time), 0);
  const defaultItemsHtml = defaultSlugs
    .map((slug) => {
      const d = pickerData[slug] || { title: slug, subtitle: "", time: "" };
      const mins = parseFirstMinutes(d.time);
      return `<li><a class="path-link" href="/guides/${escapeHtml(slug)}"><span><b>${escapeHtml(d.title)}</b><span>${escapeHtml(d.subtitle)}</span></span><small>${mins ? `${mins} min` : ""}</small></a></li>`;
    })
    .join("\n          ");

  const mainHtml = `<article class="guide" data-g="start">
  <header>
    <div class="g-kicker">Start here</div>
    <h1>Choose your path</h1>
    <p class="g-lede">Answer two questions and you get the short list of guides for your setup, in order. You only read the steps that apply to you.</p>
  </header>
  <div class="picker">
    <h2>1. Where will it run?</h2>
    <div class="opts">
      <button type="button" class="opt" data-host="cloudflare" aria-pressed="true"><em>Recommended</em><b>Cloudflare</b><span>Your own copy of the code, built by Cloudflare. Free plan works.</span></button>
      <button type="button" class="opt" data-host="docker" aria-pressed="false"><b>Docker, on this machine</b><span>Private to your computer or home network.</span></button>
      <button type="button" class="opt" data-host="dockerpublic" aria-pressed="false"><b>Docker, reachable publicly</b><span>Your server and your own domain. Works with hosted chat assistants.</span></button>
    </div>
    <h2 class="q">2. Where will your data come from?</h2>
    <div class="opts">
      <button type="button" class="opt" data-data="plaid" aria-pressed="false"><em>Default</em><b>Plaid</b><span>Banks, cards and brokerages. Real accounts on Plaid's free Trial plan; approval is usually quick.</span></button>
      <button type="button" class="opt" data-data="simplefin" aria-pressed="false"><b>SimpleFIN + SnapTrade</b><span>No approval. $15/year for banks; brokerages free.</span></button>
      <button type="button" class="opt" data-data="csv" aria-pressed="false"><b>CSV files</b><span>Exports from a bank or another app.</span></button>
      <button type="button" class="opt" data-data="demo" aria-pressed="true"><b>Demo data first</b><span>Look around before connecting anything.</span></button>
    </div>
    <div class="path">
      <div class="path-head"><b>Your path</b><span>${defaultSlugs.length} guides &middot; about ${defaultMins} minutes</span></div>
      <ol>
          ${defaultItemsHtml}
      </ol>
      <p class="path-note">Demo data needs no guide: choose it at the data source step of the setup screen and a fictional household with 13 months of history loads in one click.</p>
    </div>
  </div>
  <section class="g-errors" style="margin-top:32px">
    <h2>Not sure?</h2>
    <dl>
      <div><dt>I want the least work</dt><dd>Cloudflare with demo data. You will have a working dashboard and an AI assistant connected in about 13 minutes, and can add real accounts afterwards.</dd></div>
      <div><dt>I want real accounts today</dt><dd>SimpleFIN + SnapTrade works straight away. Plaid gives longer history and categories. <a class="s-ilink" href="https://plaid.com/docs/account/billing/#trial-plans" target="_blank" rel="noopener noreferrer">Apply for Plaid's free Trial plan</a>. Approval is usually quick. The Trial plan covers the US and Canada, with up to 10 bank connections.</dd></div>
      <div><dt>I want nothing in the cloud</dt><dd>Docker on your own machine. Agents that run on that machine can still connect; hosted chat assistants need a public address.</dd></div>
    </dl>
  </section>
</article>`;

  const layoutHtml = `<main class="s-wrap dg-layout">
  ${renderSidebar({ activeSlug: "start", guidesBySlug })}
  <div class="dg-main">
    ${mainHtml}
  </div>
</main>`;

  const dataScript = `<script id="guide-picker-data" type="application/json">${JSON.stringify(pickerData).replace(/</g, "\\u003c")}</script>\n  <script src="/assets/guides.js" defer></script>`;

  return wrapPage({
    title: "Choose your path",
    description: "Answer two questions to get the short list of OpenBursar setup guides for your setup.",
    bodyHtml: layoutHtml,
    activeNav: "guides",
    securityHref,
    extraScripts: dataScript,
  });
}

function renderLandingStub({ securityHref }) {
  const mainHtml = `<main class="s-wrap lp-stub">
  <div class="g-kicker">OpenBursar</div>
  <h1>Let the AI you already use read your finances.</h1>
  <p class="lede">OpenBursar is an open-source personal finance dashboard and read-only MCP server you run on your own Cloudflare account or in Docker.</p>
  <div class="lp-cta">
    <a class="s-btn s-btn-primary" href="/guides">Choose your path</a>
    <a class="s-btn s-btn-line" href="/guides/cloudflare">Deploy on Cloudflare</a>
  </div>
</main>`;

  return wrapPage({
    title: "Personal finance for your AI assistant",
    description: "Open-source personal finance dashboard and read-only MCP server.",
    bodyHtml: mainHtml,
    activeNav: "home",
    securityHref,
  });
}

/**
 * Build the static site into `outDir`.
 * Returns `{ guides: string[], linkProblems: string[] }`.
 */
export function buildSite({
  root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."),
  docsDir = path.join(root, "docs"),
  outDir = path.join(root, "dist-site"),
} = {}) {
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(path.join(outDir, "assets"), { recursive: true });
  mkdirSync(path.join(outDir, "fonts"), { recursive: true });
  mkdirSync(path.join(outDir, "guides"), { recursive: true });

  // 1. _headers
  writeFileSync(path.join(outDir, "_headers"), HEADERS_FILE, "utf8");

  // 2. Self-hosted fonts
  const fontsSrcDir = path.join(root, "public/fonts");
  if (existsSync(fontsSrcDir)) {
    for (const file of readdirSync(fontsSrcDir)) {
      if (file.endsWith(".woff2")) {
        copyFileSync(path.join(fontsSrcDir, file), path.join(outDir, "fonts", file));
      }
    }
  }

  // 3. CSS & JS assets
  const tokensCss = extractTokensCss(root);
  const siteCss = readFileSync(path.join(root, "site/site.css"), "utf8");
  writeFileSync(path.join(outDir, "assets/site.css"), `${tokensCss}\n\n${siteCss}`, "utf8");
  copyFileSync(path.join(root, "site/guides.js"), path.join(outDir, "assets/guides.js"));

  // 4. Load docs with front matter
  const setupStepTitles = loadSetupStepTitles(root);
  const docs = [];
  const guideSlugs = new Map();
  const guidesBySlug = new Map();

  for (const file of readdirSync(docsDir).sort()) {
    if (!file.endsWith(".md")) continue;
    const raw = readFileSync(path.join(docsDir, file), "utf8");
    const { meta, body } = parseFrontMatter(raw);
    if (!meta || !meta.slug) continue;
    docs.push({ file, meta, body });
    guideSlugs.set(file, meta.slug);
    guidesBySlug.set(meta.slug, { file, meta, body });
  }

  const securityHref = guideSlugs.has("security.md")
    ? `/guides/${guideSlugs.get("security.md")}`
    : `${REPO_URL}/blob/main/docs/security.md`;

  // 5. Render each guide page
  const generatedGuides = [];
  for (const { meta, body } of docs) {
    const kicker = meta.picker === false ? "Reference" : GROUP_KICKERS.get(meta.slug) || "Guide";
    const articleHtml = renderGuideArticle({ meta, body, kicker, guideSlugs, setupStepTitles });
    const layoutHtml = `<main class="s-wrap dg-layout">
  ${renderSidebar({ activeSlug: meta.slug, guidesBySlug })}
  <div class="dg-main">
    ${articleHtml}
  </div>
</main>`;
    const pageHtml = wrapPage({
      title: meta.title,
      description: meta.outcome || "",
      bodyHtml: layoutHtml,
      activeNav: meta.slug === "security" ? "security" : "guides",
      securityHref,
      extraScripts: '<script src="/assets/guides.js" defer></script>',
    });

    const slugDir = path.join(outDir, "guides", meta.slug);
    mkdirSync(slugDir, { recursive: true });
    writeFileSync(path.join(slugDir, "index.html"), pageHtml, "utf8");
    generatedGuides.push(meta.slug);
  }

  // 6. Render /guides/index.html (picker)
  writeFileSync(path.join(outDir, "guides/index.html"), renderPickerPage({ guidesBySlug, securityHref }), "utf8");

  // 7. Render /index.html (minimal landing stub)
  writeFileSync(path.join(outDir, "index.html"), renderLandingStub({ securityHref }), "utf8");

  // 8. Check internal links & anchors
  const linkProblems = checkSiteLinks(outDir);

  return { guides: generatedGuides, linkProblems };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const { guides, linkProblems } = buildSite();
  if (linkProblems.length) {
    for (const p of linkProblems) console.error(p);
    console.error(`build:site: ${linkProblems.length} broken link(s)`);
    process.exit(1);
  }
  console.log(`build:site: ok (${guides.length} guides + /guides + / -> dist-site/)`);
}
