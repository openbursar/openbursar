/**
 * Static site generator for openbursar.app (Site PR 1: guides, picker, assets, link check).
 * Run via `node scripts/build-site.mjs` or `npm run build:site`.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkSiteLinks } from "./site/check-links.mjs";
import { escapeHtml, parseFrontMatter, renderGuideArticle } from "./site/markdown.mjs";
import { encodeLosslessWebp, readPngDimensions } from "./site/webp.mjs";
import { DISCUSSIONS_URL, FEEDBACK_URLS, REPO_URL } from "../src/ui/links.mjs";

const HOSTED_SLUGS = new Set(["railway", "pikapods"]);
const DEFAULT_RAILWAY_COST = "Hobby plan is $5 a month (always-on; includes $5 usage credit)";
const DEFAULT_PIKAPODS_COST = "About $2.00 to $2.35 a month (always-on; $5 free welcome credit)";

/** Extract monthly dollar amount(s) before "a month" / "/month" / "/mo" and return annual cost string. */
function formatAnnualCostFromMonthly(costStr) {
  if (!costStr) return "";
  const monthlyMatch = /((?:(?!\.\s)[^;()])+?)\s*(?:a\s+month|\/month|\/mo)\b/i.exec(String(costStr));
  const slice = monthlyMatch ? monthlyMatch[1] : String(costStr);
  const amounts = [...slice.matchAll(/\$\s*(\d+(?:\.\d+)?)/g)].map((m) => Number(m[1]));
  if (!amounts.length) return "";
  const annuals = amounts.map((n) => `$${Math.round(n * 12)}`);
  return annuals.length >= 2 ? `${annuals[0]} to ${annuals[1]}` : annuals[0];
}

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
    items: [{ slug: "start", href: "/guides/", title: "Choose your path", time: "" }],
  },
  {
    label: "Hosting",
    items: [
      { slug: "cloudflare", label: "Cloudflare" },
      { slug: "railway", label: "Railway" },
      { slug: "pikapods", label: "PikaPods" },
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
  railway: "Railway runs the Docker image on your own Railway account",
  pikapods: "PikaPods runs the Docker image as an always-on pod",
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
  ["railway", "Hosting"],
  ["pikapods", "Hosting"],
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
  const tokens = idx === -1 ? css : css.slice(0, idx).trimEnd();
  return tokens
    .replace(':root, [data-theme="light"]', ':root, [data-theme="light"], [data-ob="light"]')
    .replace('[data-theme="dark"]', '[data-theme="dark"], [data-ob="dark"]');
}

const ICON_SYMBOLS = {
  alert: '<path d="M12 4l9 16H3z"/><path d="M12 10v4M12 17h.01"/>',
  bank: '<path d="M3 10l9-6 9 6"/><path d="M5 10v8M9.7 10v8M14.3 10v8M19 10v8"/><path d="M3 20h18"/>',
  bolt: '<path d="M13 3L5 14h6l-1 7 8-11h-6z"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  "chev-down": '<path d="M6 9l6 6 6-6"/>',
  "chev-left": '<path d="M15 6l-6 6 6 6"/>',
  "chev-right": '<path d="M9 6l6 6-6 6"/>',
  database: '<ellipse cx="12" cy="6" rx="7" ry="3"/><path d="M5 6v12c0 1.700 3.100 3 7 3s7-1.300 7-3V6"/><path d="M5 12c0 1.700 3.100 3 7 3s7-1.300 7-3"/>',
  filter: '<path d="M4 5h16l-6 8v5l-4 2v-7z"/>',
  home: '<path d="M3 11l9-7 9 7"/><path d="M5 10v10h14V10"/><path d="M10 20v-6h4v6"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="M11 12l9-9M16 7l3 3"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13"/><path d="M3.5 6h.01M3.5 12h.01M3.5 18h.01"/>',
  lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  more: '<path d="M5 12h.01M12 12h.01M19 12h.01"/>',
  pie: '<path d="M12 3a9 9 0 1 0 9 9h-9z"/><path d="M15 3.5A9 9 0 0 1 20.5 9H15z"/>',
  plug: '<path d="M9 3v5M15 3v5"/><path d="M6 8h12v3a6 6 0 0 1-12 0z"/><path d="M12 17v4"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>',
  trending: '<path d="M3 17l6-6 4 4 8-8"/><path d="M15 7h6v6"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
};

function renderIconSprite() {
  const defs = Object.entries(ICON_SYMBOLS)
    .map(([id, body]) => `<symbol id="i-${id}" viewBox="0 0 24 24">${body}</symbol>`)
    .join("");
  return `<svg width="0" height="0" style="position:absolute;width:0;height:0;overflow:hidden" aria-hidden="true"><defs>${defs}</defs></svg>`;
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
      <a class="s-btn s-btn-primary s-btn-sm" href="/guides/cloudflare/">Deploy on Cloudflare</a>
    </div>
    <div class="site-dbl" aria-hidden="true"></div>
    <nav class="site-links" aria-label="Primary">
      <a href="/"${active === "home" ? ' class="is-on" aria-current="page"' : ""}>Overview</a>
      <a href="/#ways">Ways to run it</a>
      <a href="/#sources">Data sources</a>
      <a href="/#compare">Compare</a>
      <a href="${escapeHtml(securityHref)}"${active === "security" ? ' class="is-on" aria-current="page"' : ""}>Security</a>
      <a href="/guides/"${active === "guides" ? ' class="is-on" aria-current="page"' : ""}>Guides</a>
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
        <a href="/guides/">Guides</a>
        <a href="${escapeHtml(securityHref)}">Security model</a>
        <a href="${DISCUSSIONS_URL}" target="_blank" rel="noopener noreferrer">Feedback</a>
        <a href="${REPO_URL}" target="_blank" rel="noopener noreferrer">GitHub</a>
        <a href="${REPO_URL}/blob/main/LICENSE" target="_blank" rel="noopener noreferrer">MIT license</a>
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
      const href = item.href || `/guides/${item.slug}/`;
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

const SITE_ORIGIN = "https://openbursar.app";
const OG_IMAGE_URL = `${SITE_ORIGIN}/og.png`;
const OG_IMAGE_ALT =
  "OpenBursar. Let the AI you already use read your finances. Read-only for your AI, on your own account, MIT license.";

function wrapPage({
  title,
  description,
  canonicalPath = "/",
  bodyHtml,
  activeNav,
  securityHref,
  wrapperClass = "dg",
  extraHead = "",
  extraBodyStart = "",
  extraScripts = "",
}) {
  const fullTitle = `${title} — OpenBursar`;
  const desc = description || "Open-source personal finance dashboard and read-only MCP server.";
  const canonicalUrl = canonicalPath ? `${SITE_ORIGIN}${canonicalPath}` : "";
  const canonicalLink = canonicalUrl ? `\n  <link rel="canonical" href="${escapeHtml(canonicalUrl)}">` : "";
  const ogUrlMeta = canonicalUrl ? `\n  <meta property="og:url" content="${escapeHtml(canonicalUrl)}">` : "";
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(fullTitle)}</title>
  <meta name="description" content="${escapeHtml(desc)}">${canonicalLink}
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="icon" href="/favicon.ico" sizes="any">
  <meta property="og:site_name" content="OpenBursar">
  <meta property="og:type" content="website">
  <meta property="og:title" content="${escapeHtml(fullTitle)}">
  <meta property="og:description" content="${escapeHtml(desc)}">${ogUrlMeta}
  <meta property="og:image" content="${escapeHtml(OG_IMAGE_URL)}">
  <meta property="og:image:width" content="1200">
  <meta property="og:image:height" content="630">
  <meta property="og:image:alt" content="${escapeHtml(OG_IMAGE_ALT)}">
  <meta name="twitter:card" content="summary_large_image">
  <meta name="twitter:image" content="${escapeHtml(OG_IMAGE_URL)}">
  <meta name="twitter:image:alt" content="${escapeHtml(OG_IMAGE_ALT)}">
  <link rel="preload" href="/fonts/fraunces-roman-5.3.0.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="preload" href="/fonts/source-sans-3-5.3.1.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="stylesheet" href="/assets/site.css">${extraHead ? `\n  ${extraHead}` : ""}
</head>
<body>${extraBodyStart ? `\n  ${extraBodyStart}` : ""}
  <div class="${wrapperClass}">
    ${renderNav({ active: activeNav, securityHref })}
    ${bodyHtml}
    ${renderFooter({ securityHref })}
  </div>
  ${extraScripts}
</body>
</html>
`;
}

function renderNotFoundPage({ securityHref }) {
  const bodyHtml = `<main class="s-wrap nf-main">
  <div class="nf">
    <span class="s-lab">404 · Page not found</span>
    <h1>This page is not here.</h1>
    <p class="nf-sub">The link may be out of date, or the address may have a typo.</p>
    <div class="nf-cta">
      <a class="s-btn s-btn-primary" href="/">Back to overview</a>
      <a class="s-btn s-btn-line" href="/guides/">Browse guides</a>
    </div>
  </div>
</main>`;
  return wrapPage({
    title: "Page not found",
    description: "That page is not on openbursar.app.",
    canonicalPath: null,
    extraHead: '<meta name="robots" content="noindex">',
    activeNav: "",
    securityHref,
    wrapperClass: "dg is-nf",
    bodyHtml,
  });
}

function renderGuideFeedback({ isPicker = false, isSecurity = false } = {}) {
  const securityLine = isSecurity
    ? `\n  <p>To report a vulnerability, use the <a class="s-ilink" href="${FEEDBACK_URLS.security}" target="_blank" rel="noopener noreferrer">private report form</a>, not a public post.</p>`
    : "";
  const bugLink = isPicker
    ? ""
    : ` <span aria-hidden="true">&middot;</span> <a class="s-link" href="${FEEDBACK_URLS.bug}" target="_blank" rel="noopener noreferrer">Report a problem with this guide</a>`;

  return `<section class="g-feedback" aria-label="Feedback">
  <span class="s-lab">Stuck, or found a mistake?</span>
  <p>Ask in the Q&amp;A and someone who runs OpenBursar will answer. If the guide itself is wrong or out of date, report it and we will fix the page.</p>${securityLine}
  <div class="g-feedback-links">
    <a class="s-link" href="${FEEDBACK_URLS.qa}" target="_blank" rel="noopener noreferrer">Ask a question</a>${bugLink}
  </div>
</section>`;
}

function renderPickerHostOptions(includeHosted) {
  if (!includeHosted) {
    return `<div class="opts">
      <button type="button" class="opt" data-host="cloudflare" aria-pressed="true"><em>Recommended</em><b>Cloudflare</b><span>Your own copy of the code, built by Cloudflare. Free plan works.</span></button>
      <button type="button" class="opt" data-host="docker" aria-pressed="false"><b>Docker, on this machine</b><span>Private to your computer or home network.</span></button>
      <button type="button" class="opt" data-host="dockerpublic" aria-pressed="false"><b>Docker, reachable publicly</b><span>Your server and your own domain. Works with hosted chat assistants.</span></button>
    </div>`;
  }
  return `<div class="opts is-hosted">
      <button type="button" class="opt" data-host="cloudflare" aria-pressed="true"><em>Recommended</em><b>Cloudflare</b><span>Your own copy of the code, built by Cloudflare. Free plan works.</span></button>
      <button type="button" class="opt" data-host="railway" aria-pressed="false"><b>Railway</b><span>Railway runs the Docker image on your account. Hobby plan is $5 a month.</span></button>
      <button type="button" class="opt" data-host="pikapods" aria-pressed="false"><b>PikaPods</b><span>Always-on managed pod on your account. About $2.00 to $2.35 a month.</span></button>
      <button type="button" class="opt" data-host="docker" aria-pressed="false"><b>Docker on this machine</b><span>Private to your computer or home network.</span></button>
      <button type="button" class="opt" data-host="dockerpublic" aria-pressed="false"><b>Docker, public address</b><span>Your server and your own domain. Works with hosted chat assistants.</span></button>
    </div>`;
}

function renderPickerPage({ guidesBySlug, securityHref, includeHosted = false }) {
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
      return `<li><a class="path-link" href="/guides/${escapeHtml(slug)}/"><span><b>${escapeHtml(d.title)}</b><span>${escapeHtml(d.subtitle)}</span></span><small>${mins ? `${mins} min` : ""}</small></a></li>`;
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
    ${renderPickerHostOptions(includeHosted)}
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
    ${renderGuideFeedback({ isPicker: true })}
  </div>
</main>`;

  const dataScript = `<script id="guide-picker-data" type="application/json">${JSON.stringify(pickerData).replace(/</g, "\\u003c")}</script>\n  <script src="/assets/guides.js" defer></script>`;

  return wrapPage({
    title: "Choose your path",
    description: "Answer two questions to get the short list of OpenBursar setup guides for your setup.",
    canonicalPath: "/guides/",
    bodyHtml: layoutHtml,
    activeNav: "guides",
    securityHref,
    extraScripts: dataScript,
  });
}

const SCREEN_ALTS = {
  overview: "OpenBursar Overview page with demo data: net worth $177,257 and a one-year chart.",
  transactions:
    "OpenBursar Transactions page with demo data: searchable ledger across accounts with categories and review indicators.",
  investments:
    "OpenBursar Investments page with demo data: $119,761 portfolio with time-weighted return compared against the S&P 500.",
  spending: "OpenBursar Spending page with demo data: $5,437 spent over 30 days by category and daily average.",
};

function renderScreenPicture(name) {
  return `<picture class="st-pic">
  <source media="(max-width: 720px) and (prefers-color-scheme: dark)" type="image/webp" srcset="/assets/screens/${name}-phone-dark.webp">
  <source media="(max-width: 720px) and (prefers-color-scheme: dark)" srcset="/assets/screens/${name}-phone-dark.png">
  <source media="(max-width: 720px)" type="image/webp" srcset="/assets/screens/${name}-phone-light.webp">
  <source media="(max-width: 720px)" srcset="/assets/screens/${name}-phone-light.png">
  <source media="(prefers-color-scheme: dark)" type="image/webp" srcset="/assets/screens/${name}-desktop-dark.webp">
  <source media="(prefers-color-scheme: dark)" srcset="/assets/screens/${name}-desktop-dark.png">
  <source type="image/webp" srcset="/assets/screens/${name}-desktop-light.webp">
  <img src="/assets/screens/${name}-desktop-light.png" width="900" height="690" alt="${escapeHtml(SCREEN_ALTS[name])}" loading="lazy" decoding="async">
</picture>`;
}

function renderOtherWays({ guidesBySlug, includeHosted, hostedDisclosure }) {
  if (!includeHosted) {
    return `<div class="ways is-one">
      <div class="way">
        <div>
          <h3>Docker</h3>
          <p class="for">For people who already run a home server or a NAS and want the data on their own disk.</p>
          <a class="s-link" href="/guides/docker/">Docker guide<svg class="icon"><use href="#i-chev-right"/></svg></a>
        </div>
        <dl>
          <div><dt>Setup</dt><dd>2 minutes on localhost. 15 with Tailscale. 30 or more to make it public.</dd></div>
          <div><dt>Cost</dt><dd>Free, plus your hardware. A public address needs a domain.</dd></div>
          <div><dt>Assistants</dt><dd>Agents on your own devices that can reach the site. Hosted chat assistants only with a public address.</dd></div>
          <div><dt>Updates</dt><dd>Pull the new image and restart</dd></div>
        </dl>
      </div>
    </div>`;
  }

  const railwayTime = guidesBySlug.get("railway")?.meta.time || "About 5 minutes";
  const railwayCost = guidesBySlug.get("railway")?.meta.cost || DEFAULT_RAILWAY_COST;
  const pikapodsTime = guidesBySlug.get("pikapods")?.meta.time || "About 5 minutes";
  const pikapodsCost = guidesBySlug.get("pikapods")?.meta.cost || DEFAULT_PIKAPODS_COST;

  const columns = [
    {
      name: "Railway",
      slug: "railway",
      forLine: "For people who want the Docker version without running a server. Railway runs it on your account with them.",
      linkLabel: "Railway guide",
      rows: [
        ["Setup", railwayTime],
        ["Cost", railwayCost],
        ["Your data", "On Railway's servers, in your account"],
        ["Updates", "Click Redeploy, or turn on Railway's Image Auto Updates"],
        ["Assistants", "Any MCP client"],
      ],
    },
    {
      name: "PikaPods",
      slug: "pikapods",
      forLine: "For people who want the Docker version without running a server. PikaPods runs it on your account with them.",
      linkLabel: "PikaPods guide",
      rows: [
        ["Setup", pikapodsTime],
        ["Cost", pikapodsCost],
        ["Your data", "On PikaPods' servers, in your account"],
        ["Updates", "Automatic updates by PikaPods on stable releases"],
        ["Assistants", "Any MCP client"],
      ],
    },
    {
      name: "Docker",
      slug: "docker",
      forLine: "For people who already run a home server or a NAS and want the data on their own disk.",
      linkLabel: "Docker guide",
      rows: [
        ["Setup", "2 minutes on localhost. 15 with Tailscale. 30 or more to make it public."],
        ["Cost", "Free, plus your hardware. A public address needs a domain."],
        ["Your data", "On your own disk"],
        ["Updates", "Pull the new image and restart"],
        ["Assistants", "Agents on your own devices that can reach the site. Hosted chat assistants only with a public address."],
      ],
    },
  ];

  const colsHtml = columns
    .map((col) => {
      const dlRows = col.rows
        .map(([dt, dd]) => `<div><dt>${escapeHtml(dt)}</dt><dd>${escapeHtml(dd)}</dd></div>`)
        .join("");
      return `<div class="way">
        <h3>${escapeHtml(col.name)}</h3>
        <p class="for">${escapeHtml(col.forLine)}</p>
        <a class="s-link" href="/guides/${col.slug}/">${escapeHtml(col.linkLabel)}<svg class="icon"><use href="#i-chev-right"/></svg></a>
        <dl>${dlRows}</dl>
      </div>`;
    })
    .join("\n      ");

  const disclosureHtml = hostedDisclosure
    ? `\n    <p class="cmp-note">${escapeHtml(hostedDisclosure)}</p>`
    : "";

  return `<div class="ways is-3">
      ${colsHtml}
    </div>${disclosureHtml}`;
}

function renderLandingPage({ root, securityHref, guidesBySlug, includeHosted = false, hostedDisclosure = "" }) {
  const rd = (rel) => readFileSync(path.join(root, rel), "utf8");

  const waysSubline = includeHosted
    ? "It is the short path, and the one the guides lead with. You can also have a host run the Docker image for you, or keep everything on your own hardware."
    : "It is the short path, and the one the guides lead with. If you would rather keep everything on your own hardware, that works too.";
  const compareYourData = includeHosted
    ? "Your own Cloudflare account, a host you choose, or your machine"
    : "Your own Cloudflare account, or your machine";
  const compareDataLives = includeHosted
    ? "It lives in your own Cloudflare account, with a host you choose, or on your machine."
    : "It lives in your own Cloudflare account or on your machine.";
  const compareCost = includeHosted ? "$0 to $15 on Cloudflare or Docker" : "$0 to $15";
  let compareHostedNote = "";
  if (includeHosted) {
    const railwayAnnual = formatAnnualCostFromMonthly(
      guidesBySlug.get("railway")?.meta.cost || DEFAULT_RAILWAY_COST
    );
    const pikapodsAnnual = formatAnnualCostFromMonthly(
      guidesBySlug.get("pikapods")?.meta.cost || DEFAULT_PIKAPODS_COST
    );
    compareHostedNote = ` On Railway or PikaPods you also pay the host, about ${railwayAnnual} or ${pikapodsAnnual} a year.`;
  }

  const askHtml = rd("site/ask.html");
  const compareHtml = rd("site/compare.html")
    .replaceAll("{{compareYourData}}", escapeHtml(compareYourData))
    .replaceAll("{{compareDataLives}}", escapeHtml(compareDataLives))
    .replaceAll("{{compareCost}}", escapeHtml(compareCost))
    .replaceAll("{{compareHostedNote}}", escapeHtml(compareHostedNote));
  const screensHtml = rd("site/screens.html").replace(/<!--\s*screen:(\w+)\s*-->/g, (_, k) =>
    renderScreenPicture(k)
  );
  const overviewDesktopPic = `<picture>
  <source media="(max-width: 720px)" srcset="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7">
  <source media="(prefers-color-scheme: dark)" type="image/webp" srcset="/assets/screens/overview-hero-desktop-dark.webp">
  <source media="(prefers-color-scheme: dark)" srcset="/assets/screens/overview-hero-desktop-dark.png">
  <source type="image/webp" srcset="/assets/screens/overview-hero-desktop-light.webp">
  <img src="/assets/screens/overview-hero-desktop-light.png" width="1180" height="830" alt="${escapeHtml(SCREEN_ALTS.overview)}" loading="eager" decoding="async">
</picture>`;
  const overviewPhonePic = `<picture>
  <source media="(prefers-color-scheme: dark)" type="image/webp" srcset="/assets/screens/overview-phone-light.webp">
  <source media="(prefers-color-scheme: dark)" srcset="/assets/screens/overview-phone-light.png">
  <source type="image/webp" srcset="/assets/screens/overview-phone-dark.webp">
  <img src="/assets/screens/overview-phone-dark.png" width="390" height="690" alt="" loading="eager" decoding="async">
</picture>`;

  const landingHtml = rd("site/landing.html")
    .replace("<!-- overview -->", overviewDesktopPic)
    .replace("<!-- overview-phone -->", overviewPhonePic)
    .replace("<!-- ask -->", askHtml)
    .replace("<!-- screens -->", screensHtml)
    .replace("<!-- compare -->", compareHtml)
    .replace("{{waysSubline}}", escapeHtml(waysSubline))
    .replace("{{otherWays}}", renderOtherWays({ guidesBySlug, includeHosted, hostedDisclosure }))
    .replaceAll("{{securityHref}}", escapeHtml(securityHref))
    .replaceAll("{{discussionsHref}}", escapeHtml(DISCUSSIONS_URL));

  return wrapPage({
    title: "Personal finance for your AI assistant",
    description: "Open-source personal finance dashboard and read-only MCP server you run on your own Cloudflare account or in Docker.",
    canonicalPath: "/",
    bodyHtml: `<main>${landingHtml}</main>`,
    activeNav: "home",
    securityHref,
    wrapperClass: "lp",
    extraBodyStart: renderIconSprite(),
    extraScripts: '<script src="/assets/fx.js" defer></script>',
  });
}

/**
 * Build the static site into `outDir`.
 * Returns `{ guides: string[], linkProblems: string[], warnings: string[] }`.
 */
export function buildSite({
  root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."),
  docsDir = path.join(root, "docs"),
  outDir = path.join(root, "dist-site"),
  includeHosted = process.env.OB_HOSTED_INSTALLS === "1",
  hostedDisclosure = process.env.OB_HOSTED_DISCLOSURE || "",
  now = new Date(),
} = {}) {
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(path.join(outDir, "assets"), { recursive: true });
  mkdirSync(path.join(outDir, "fonts"), { recursive: true });
  mkdirSync(path.join(outDir, "guides"), { recursive: true });

  // 1. _headers
  writeFileSync(path.join(outDir, "_headers"), HEADERS_FILE, "utf8");

  // 2. Self-hosted fonts & favicons
  const fontsSrcDir = path.join(root, "public/fonts");
  if (existsSync(fontsSrcDir)) {
    for (const file of readdirSync(fontsSrcDir)) {
      if (file.endsWith(".woff2")) {
        copyFileSync(path.join(fontsSrcDir, file), path.join(outDir, "fonts", file));
      }
    }
  }
  for (const icon of ["favicon.svg", "favicon.ico"]) {
    const srcIcon = path.join(root, "public", icon);
    if (existsSync(srcIcon)) copyFileSync(srcIcon, path.join(outDir, icon));
  }
  const srcOgImage = path.join(root, "site/og.png");
  if (existsSync(srcOgImage)) copyFileSync(srcOgImage, path.join(outDir, "og.png"));

  // 3. CSS & JS assets
  const tokensCss = extractTokensCss(root);
  const siteCss = readFileSync(path.join(root, "site/site.css"), "utf8");
  writeFileSync(path.join(outDir, "assets/site.css"), `${tokensCss}\n\n${siteCss}`, "utf8");
  copyFileSync(path.join(root, "site/guides.js"), path.join(outDir, "assets/guides.js"));
  copyFileSync(path.join(root, "site/fx.js"), path.join(outDir, "assets/fx.js"));
  const screensSrcDir = path.join(root, "site/screens");
  if (existsSync(screensSrcDir)) {
    const screensOutDir = path.join(outDir, "assets/screens");
    mkdirSync(screensOutDir, { recursive: true });
    for (const file of readdirSync(screensSrcDir)) {
      if (file.endsWith(".png") || file.endsWith(".webp")) {
        copyFileSync(path.join(screensSrcDir, file), path.join(screensOutDir, file));
      }
    }
  }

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
    if (!includeHosted && HOSTED_SLUGS.has(meta.slug)) continue;
    docs.push({ file, meta, body });
    guideSlugs.set(file, { slug: meta.slug, title: meta.title });
    guidesBySlug.set(meta.slug, { file, meta, body });
  }

  const securityHref = guideSlugs.has("security.md")
    ? `/guides/${guideSlugs.get("security.md").slug}/`
    : `${REPO_URL}/blob/main/docs/security.md`;

  // 5. Render each guide page (and copy/convert guide figures)
  const absDocsDir = path.resolve(docsDir);
  const guidesAssetsOutDir = path.join(outDir, "assets/guides");
  const resolvedAssets = new Map();
  const shotErrors = [];
  const warnings = [];

  const resolveGuideAsset = ({ src }) => {
    const raw = (src || "").trim();
    if (!raw || /^(?:https?:|data:|\/\/)/i.test(raw) || path.isAbsolute(raw)) {
      return { error: `invalid guide image path "${src}"` };
    }
    const cleanRel = raw.replace(/^\.\//, "");
    const absSrc = path.resolve(absDocsDir, cleanRel);
    const relFromDocs = path.relative(absDocsDir, absSrc);
    if (relFromDocs.startsWith("..") || path.isAbsolute(relFromDocs)) {
      return { error: `image path "${src}" escapes docs directory` };
    }
    if (resolvedAssets.has(absSrc)) {
      return resolvedAssets.get(absSrc);
    }
    if (!existsSync(absSrc)) {
      return { error: `missing image file "${src}"` };
    }

    let dims;
    try {
      dims = readPngDimensions(readFileSync(absSrc));
    } catch (err) {
      return { error: `invalid PNG "${src}": ${err.message}` };
    }

    const relPosix = relFromDocs.split(path.sep).join("/");
    const assetRel = relPosix.replace(/^screenshots\/guides\//, "");
    const destPng = path.join(guidesAssetsOutDir, assetRel);
    mkdirSync(path.dirname(destPng), { recursive: true });
    copyFileSync(absSrc, destPng);

    const webpRel = assetRel.replace(/\.png$/i, ".webp");
    const destWebp = path.join(guidesAssetsOutDir, webpRel);
    const adjacentWebp = absSrc.replace(/\.png$/i, ".webp");
    let hasWebp = false;
    if (adjacentWebp !== absSrc && existsSync(adjacentWebp)) {
      copyFileSync(adjacentWebp, destWebp);
      hasWebp = true;
    } else {
      hasWebp = encodeLosslessWebp(absSrc, destWebp);
    }

    const result = {
      pngHref: `/assets/guides/${assetRel}`,
      webpHref: hasWebp ? `/assets/guides/${webpRel}` : "",
      href: `/assets/guides/${assetRel}`,
      cssWidth: Math.round(dims.width / 2),
      cssHeight: Math.round(dims.height / 2),
    };
    resolvedAssets.set(absSrc, result);
    return result;
  };

  const generatedGuides = [];
  for (const { file, meta, body } of docs) {
    const kicker = meta.picker === false ? "Reference" : GROUP_KICKERS.get(meta.slug) || "Guide";
    const articleHtml = renderGuideArticle({
      meta,
      body,
      kicker,
      guideSlugs,
      setupStepTitles,
      guideFile: file,
      now,
      resolveShot: resolveGuideAsset,
      resolveImage: resolveGuideAsset,
      onShotWarning: (w) => warnings.push(w),
      onShotError: (e) => shotErrors.push(e),
    });
    const layoutHtml = `<main class="s-wrap dg-layout">
  ${renderSidebar({ activeSlug: meta.slug, guidesBySlug })}
  <div class="dg-main">
    ${articleHtml}
    ${renderGuideFeedback({ isSecurity: meta.slug === "security" })}
  </div>
</main>`;
    const description =
      meta.description ||
      meta.outcome ||
      (meta.slug === "security"
        ? "How OpenBursar protects your financial data, credentials, and read-only AI access."
        : `Setup and usage guide for ${meta.title} in OpenBursar.`);
    const pageHtml = wrapPage({
      title: meta.title,
      description,
      canonicalPath: `/guides/${meta.slug}/`,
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

  if (shotErrors.length) {
    throw new Error(`build:site: ${shotErrors.length} guide figure error(s):\n${shotErrors.join("\n")}`);
  }

  // 6. Render /guides/index.html (picker)
  writeFileSync(
    path.join(outDir, "guides/index.html"),
    renderPickerPage({ guidesBySlug, securityHref, includeHosted }),
    "utf8"
  );

  // 7. Render /index.html (static landing page)
  writeFileSync(
    path.join(outDir, "index.html"),
    renderLandingPage({ root, securityHref, guidesBySlug, includeHosted, hostedDisclosure }),
    "utf8"
  );

  // 8. Render /404.html (disables Cloudflare Pages SPA fallback)
  writeFileSync(
    path.join(outDir, "404.html"),
    renderNotFoundPage({ securityHref }),
    "utf8"
  );

  // 9. Check internal links & anchors
  const linkProblems = checkSiteLinks(outDir);

  return { guides: generatedGuides, linkProblems, warnings };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const { guides, linkProblems, warnings } = buildSite();
  for (const w of warnings) console.warn(`build:site warning: ${w}`);
  if (linkProblems.length) {
    for (const p of linkProblems) console.error(p);
    console.error(`build:site: ${linkProblems.length} broken link(s)`);
    process.exit(1);
  }
  console.log(`build:site: ok (${guides.length} guides + /guides + / -> dist-site/)`);
}
