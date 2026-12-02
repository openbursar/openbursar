/**
 * Front-matter parser and Markdown-to-Guidekit HTML renderer for openbursar.app.
 * Zero external dependencies (Node 22 built-ins / pure ESM).
 */

/** Escape HTML special characters to prevent XSS. */
export function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Strip inline `# comment` outside single/double quotes and parse a YAML scalar
 * (booleans `true`/`false` or quoted/unquoted strings).
 */
function parseYamlValue(raw) {
  let inSingle = false;
  let inDouble = false;
  let end = raw.length;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
    } else if (ch === '"' && !inSingle && raw[i - 1] !== "\\") {
      inDouble = !inDouble;
    } else if (ch === "#" && !inSingle && !inDouble && (i === 0 || /\s/.test(raw[i - 1]))) {
      end = i;
      break;
    }
  }
  const trimmed = raw.slice(0, end).trim();
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    const inner = trimmed.slice(1, -1);
    return trimmed[0] === '"' ? inner.replace(/\\"/g, '"').replace(/\\\\/g, "\\") : inner;
  }
  return trimmed;
}

/**
 * Parse YAML front matter (`---` ... `---`) at the top of a Markdown file.
 * Returns `{ meta, body }` where `meta` is `null` if no front matter is present.
 */
export function parseFrontMatter(text) {
  const normalized = text.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  if (lines[0]?.trim() !== "---") {
    return { meta: null, body: normalized };
  }
  let end = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === "---") {
      end = i;
      break;
    }
  }
  if (end === -1) {
    return { meta: null, body: normalized };
  }
  const meta = {};
  for (let i = 1; i < end; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith("#")) continue;
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    const key = line.slice(0, colon).trim();
    const val = parseYamlValue(line.slice(colon + 1));
    meta[key] = val;
  }
  if (meta.picker === undefined) meta.picker = true;
  const body = lines.slice(end + 1).join("\n");
  return { meta, body };
}

/** GitHub-compatible heading slug (matches scripts/check-docs.mjs). */
export function slugify(heading) {
  let s = heading
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/[`*~]/g, "")
    .trim()
    .toLowerCase();
  s = s.replace(/[^\p{L}\p{N} _-]/gu, "");
  return s.replace(/ /g, "-");
}

function resolveGuideEntry(guideSlugs, baseName) {
  const entry = guideSlugs.get(baseName);
  if (!entry) return null;
  if (typeof entry === "string") return { slug: entry, title: undefined };
  return entry;
}

function resolveGuideTarget(rawHref, guideSlugs) {
  const href = rawHref.trim();
  if (/^(https?:|mailto:|#)/i.test(href) || /^\/(?!\/)/.test(href)) {
    return null;
  }
  const hashIdx = href.indexOf("#");
  const filePart = hashIdx === -1 ? href : href.slice(0, hashIdx);
  const cleanFile = filePart.replace(/^\.\//, "");
  if (cleanFile === "../README.md" || cleanFile === "README.md" || !cleanFile.endsWith(".md")) {
    return null;
  }
  const baseName = cleanFile.replace(/^docs\//, "");
  return resolveGuideEntry(guideSlugs, baseName);
}

/**
 * Rewrite a Markdown link target for the static site.
 * - `../README.md` -> `https://github.com/openbursar/openbursar#readme` (or `#hash`)
 * - `./foo.md#bar` or `foo.md#bar` -> `/guides/<slug>/#bar` if `foo.md` has a slug,
 *   else `https://github.com/openbursar/openbursar/blob/main/docs/foo.md#bar`
 */
export function rewriteHref(rawHref, guideSlugs = new Map()) {
  const href = rawHref.trim();
  if (/^(https?:|mailto:|#)/i.test(href) || /^\/(?!\/)/.test(href)) {
    return href;
  }
  const hashIdx = href.indexOf("#");
  const filePart = hashIdx === -1 ? href : href.slice(0, hashIdx);
  const hash = hashIdx === -1 ? "" : href.slice(hashIdx);
  const cleanFile = filePart.replace(/^\.\//, "");

  if (cleanFile === "../README.md" || cleanFile === "README.md") {
    return `https://github.com/openbursar/openbursar${hash || "#readme"}`;
  }
  if (cleanFile.endsWith(".md")) {
    const baseName = cleanFile.replace(/^docs\//, "");
    const entry = resolveGuideEntry(guideSlugs, baseName);
    if (entry?.slug) {
      return `/guides/${entry.slug}/${hash}`;
    }
    return `https://github.com/openbursar/openbursar/blob/main/docs/${baseName}${hash}`;
  }
  if (cleanFile.startsWith("../")) {
    return `https://github.com/openbursar/openbursar/blob/main/${cleanFile.replace(/^\.\.\//, "")}${hash}`;
  }
  return `https://github.com/openbursar/openbursar/blob/main/docs/${cleanFile}${hash}`;
}

/** Render inline Markdown (code, autolinks, links, bold, italic) with XSS escaping. */
export function renderInline(text, guideSlugs = new Map()) {
  const tokens = [];
  const stash = (html) => {
    const id = `\u0000${tokens.length}\u0000`;
    tokens.push(html);
    return id;
  };

  // 1. Inline code spans (backticks)
  let s = text.replace(/`([^`]+)`/g, (_, code) => stash(`<code>${escapeHtml(code)}</code>`));

  // 2. Autolinks <https://...> or <http://...>
  s = s.replace(/<(https?:\/\/[^>\s]+)>/g, (_, url) => {
    const safeUrl = escapeHtml(url);
    return stash(`<a href="${safeUrl}">${safeUrl}</a>`);
  });

  // 3. Markdown links [text](url)
  s = s.replace(/\[([^\]]+)\]\(\s*(<[^>]*>|[^)\s]+)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g, (_, label, rawUrl) => {
    const url = rawUrl.startsWith("<") && rawUrl.endsWith(">") ? rawUrl.slice(1, -1) : rawUrl;
    const rewritten = rewriteHref(url, guideSlugs);
    let effectiveLabel = label;
    if (/^[\w./-]+\.md$/i.test(label.trim())) {
      const targetEntry = resolveGuideTarget(url, guideSlugs);
      if (targetEntry?.title) {
        effectiveLabel = targetEntry.title;
      }
    }
    const renderedLabel = renderInlineFormatting(effectiveLabel);
    return stash(`<a href="${escapeHtml(rewritten)}">${renderedLabel}</a>`);
  });

  // 4. Escape remaining HTML and apply bold/italic
  s = renderInlineFormatting(s);

  // 5. Restore stashed tokens
  return s.replace(/\u0000(\d+)\u0000/g, (_, idx) => tokens[Number(idx)]);
}

function renderInlineFormatting(text) {
  let s = escapeHtml(text);
  // Bold (**...**)
  s = s.replace(/\*\*([^*]+?)\*\*/g, "<strong>$1</strong>");
  // Italic (*...*)
  s = s.replace(/(^|[^*])\*([^*\n]+?)\*(?!\*)/g, "$1<em>$2</em>");
  return s;
}

function isTableSeparator(line) {
  const trimmed = line.trim();
  if (!trimmed.includes("|")) return false;
  const cells = splitTableRow(trimmed);
  return cells.length > 0 && cells.every((c) => /^:?-{3,}:?$/.test(c.trim()));
}

function splitTableRow(line) {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|")) trimmed = trimmed.slice(0, -1);
  return trimmed.split("|").map((c) => c.trim());
}

const ORDERED_RE = /^(\s*)(\d+)\.\s+(.*)$/;
const UNORDERED_RE = /^(\s*)[-*]\s+(.*)$/;
const HEADING_RE = /^(#{1,6})\s+(.*?)\s*#*\s*$/;
const FENCE_RE = /^(\s*)(`{3,}|~{3,})(.*)$/;

/** Parse Markdown lines into block AST nodes. */
function parseBlocks(lines) {
  const blocks = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Blank line
    if (line.trim() === "") {
      i++;
      continue;
    }

    // Fenced code block
    const fenceMatch = FENCE_RE.exec(line);
    if (fenceMatch) {
      const fence = fenceMatch[2];
      const codeLines = [];
      i++;
      while (i < lines.length) {
        const cur = lines[i];
        if (cur.trim().startsWith(fence) && cur.trim() === fence[0].repeat(cur.trim().length) && cur.trim().length >= fence.length) {
          i++;
          break;
        }
        codeLines.push(cur);
        i++;
      }
      blocks.push({ type: "code", text: codeLines.join("\n") });
      continue;
    }

    // HTML comment (single-line or multi-line)
    if (/^\s*<!--/.test(line)) {
      if (line.includes("-->")) {
        i++;
        continue;
      }
      i++;
      while (i < lines.length && !lines[i].includes("-->")) {
        i++;
      }
      if (i < lines.length) i++;
      continue;
    }

    // Heading
    const headingMatch = HEADING_RE.exec(line);
    if (headingMatch) {
      blocks.push({ type: "heading", level: headingMatch[1].length, text: headingMatch[2] });
      i++;
      continue;
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const quoteLines = [];
      while (i < lines.length && (/^\s*>\s?/.test(lines[i]) || (lines[i].trim() !== "" && quoteLines.length > 0 && !/^(#{1,6}\s|```|~~~|\s*[-*]\s|\s*\d+\.\s)/.test(lines[i])))) {
        quoteLines.push(lines[i].replace(/^\s*>\s?/, ""));
        i++;
      }
      blocks.push({ type: "blockquote", lines: quoteLines });
      continue;
    }

    // Table
    if (line.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = splitTableRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes("|") && lines[i].trim() !== "") {
        rows.push(splitTableRow(lines[i]));
        i++;
      }
      blocks.push({ type: "table", headers, rows });
      continue;
    }

    // Ordered or Unordered list
    if (ORDERED_RE.test(line) || UNORDERED_RE.test(line)) {
      const { node, nextIndex } = parseList(lines, i);
      blocks.push(node);
      i = nextIndex;
      continue;
    }

    // Paragraph
    const paraLines = [];
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !/^\s*<!--/.test(lines[i]) &&
      !HEADING_RE.test(lines[i]) &&
      !FENCE_RE.test(lines[i]) &&
      !/^\s*>\s?/.test(lines[i]) &&
      !ORDERED_RE.test(lines[i]) &&
      !UNORDERED_RE.test(lines[i]) &&
      !(lines[i].includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
    ) {
      paraLines.push(lines[i].trim());
      i++;
    }
    if (paraLines.length) {
      blocks.push({ type: "paragraph", text: paraLines.join(" ") });
    }
  }

  return blocks;
}

function parseList(lines, startIndex) {
  const firstLine = lines[startIndex];
  const firstOrdered = ORDERED_RE.exec(firstLine);
  const firstUnordered = UNORDERED_RE.exec(firstLine);
  const ordered = Boolean(firstOrdered);
  const baseIndent = (firstOrdered ? firstOrdered[1] : firstUnordered[1]).length;
  const items = [];
  let i = startIndex;

  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === "") {
      // Check if next non-blank line continues this list at baseIndent or deeper
      let j = i + 1;
      while (j < lines.length && lines[j].trim() === "") j++;
      if (j >= lines.length) {
        i = j;
        break;
      }
      const next = lines[j];
      const nextOrd = ORDERED_RE.exec(next);
      const nextUnord = UNORDERED_RE.exec(next);
      const nextIndent = next.search(/\S/);
      if (
        (ordered && nextOrd && nextOrd[1].length === baseIndent) ||
        (!ordered && nextUnord && nextUnord[1].length === baseIndent) ||
        nextIndent > baseIndent
      ) {
        i++;
        continue;
      }
      break;
    }

    const ord = ORDERED_RE.exec(line);
    const unord = UNORDERED_RE.exec(line);
    const isSameLevelItem =
      (ordered && ord && ord[1].length === baseIndent) ||
      (!ordered && unord && unord[1].length === baseIndent);

    if (!isSameLevelItem) {
      break;
    }

    const itemLines = [(ord ? ord[3] : unord[2]).trim()];
    i++;

    // Gather continuation lines, nested lists, and indented code blocks for this item
    while (i < lines.length) {
      const cur = lines[i];
      if (cur.trim() === "") {
        let j = i + 1;
        while (j < lines.length && lines[j].trim() === "") j++;
        if (j < lines.length && lines[j].search(/\S/) > baseIndent) {
          itemLines.push("");
          i++;
          continue;
        }
        break;
      }
      const curIndent = cur.search(/\S/);
      const curOrd = ORDERED_RE.exec(cur);
      const curUnord = UNORDERED_RE.exec(cur);
      if (curIndent <= baseIndent) {
        if ((curOrd && curOrd[1].length <= baseIndent) || (curUnord && curUnord[1].length <= baseIndent)) {
          break;
        }
        if (HEADING_RE.test(cur) || FENCE_RE.test(cur) || /^\s*>\s?/.test(cur)) {
          break;
        }
        // Lazy continuation of a wrapped line
        itemLines.push(cur.trim());
        i++;
        continue;
      }
      // Strip up to baseIndent + 3 spaces for nested blocks
      const stripCount = Math.min(curIndent, baseIndent + (ordered ? 3 : 2));
      itemLines.push(cur.slice(stripCount));
      i++;
    }

    items.push(parseBlocks(itemLines));
  }

  return { node: { type: "list", ordered, items }, nextIndex: i };
}

function renderBlock(block, guideSlugs, headingCounts, topLevel = false) {
  switch (block.type) {
    case "heading": {
      const base = slugify(block.text);
      const count = headingCounts.get(base) ?? 0;
      headingCounts.set(base, count + 1);
      const id = count === 0 ? base : `${base}-${count}`;
      const tag = `h${Math.min(Math.max(block.level, 2), 4)}`;
      return `<${tag} id="${escapeHtml(id)}">${renderInline(block.text, guideSlugs)}</${tag}>`;
    }
    case "paragraph":
      return `<p>${renderInline(block.text, guideSlugs)}</p>`;
    case "code":
      return `<pre class="g-code"><code>${escapeHtml(block.text)}</code></pre>`;
    case "table": {
      const thead = `<thead><tr>${block.headers.map((h) => `<th>${renderInline(h, guideSlugs)}</th>`).join("")}</tr></thead>`;
      const tbody = `<tbody>${block.rows
        .map((row) => `<tr>${row.map((cell) => `<td>${renderInline(cell, guideSlugs)}</td>`).join("")}</tr>`)
        .join("")}</tbody>`;
      return `<div class="g-tablewrap"><table class="g-table">${thead}${tbody}</table></div>`;
    }
    case "blockquote": {
      const rawFirst = block.lines.find((l) => l.trim() !== "")?.trim() ?? "";
      let cls = "g-note";
      if (/^\*\*What you should see/i.test(rawFirst)) {
        cls = "g-check";
      } else if (/^\*\*(?:Warning|Before you connect|Important)/i.test(rawFirst)) {
        cls = "g-warn";
      }
      const innerBlocks = parseBlocks(block.lines);
      const innerHtml = innerBlocks.map((b) => renderBlock(b, guideSlugs, headingCounts, false)).join("\n");
      return `<div class="${cls}">${innerHtml}</div>`;
    }
    case "list": {
      const tag = block.ordered ? "ol" : "ul";
      const cls = topLevel ? (block.ordered ? ' class="g-olist"' : ' class="g-list"') : "";
      const itemsHtml = block.items
        .map((itemBlocks) => {
          // If a single paragraph, render inline without extra <p> wrapper for clean list styling
          if (itemBlocks.length === 1 && itemBlocks[0].type === "paragraph") {
            return `<li>${renderInline(itemBlocks[0].text, guideSlugs)}</li>`;
          }
          const inner = itemBlocks
            .map((b, idx) => {
              if (idx === 0 && b.type === "paragraph") {
                return `<p>${renderInline(b.text, guideSlugs)}</p>`;
              }
              return renderBlock(b, guideSlugs, headingCounts, false);
            })
            .join("\n");
          return `<li>${inner}</li>`;
        })
        .join("\n");
      return `<${tag}${cls}>${itemsHtml}</${tag}>`;
    }
    default:
      return "";
  }
}

/**
 * Render a guide's Markdown body + front matter into a `<article class="guide">` HTML string.
 */
export function renderGuideArticle({ meta, body, kicker = "Guide", guideSlugs = new Map(), setupStepTitles = null }) {
  let processedBody = body;
  if (setupStepTitles) {
    processedBody = processedBody.replace(/\{\{step:([a-z0-9_-]+)\}\}/gi, (match, key) => {
      return setupStepTitles[key] ?? match;
    });
  }

  const lines = processedBody.replace(/\r\n/g, "\n").split("\n");
  const blocks = parseBlocks(lines);
  const headingCounts = new Map();

  // Drop duplicate leading H1 if present
  if (blocks.length > 0 && blocks[0].type === "heading" && blocks[0].level === 1) {
    blocks.shift();
  }

  // Extract optional .g-lede (first paragraph before first ## heading)
  let ledeHtml = "";
  const firstH2Idx = blocks.findIndex((b) => b.type === "heading" && b.level === 2);
  const searchLimit = firstH2Idx === -1 ? blocks.length : firstH2Idx;
  const ledeIdx = blocks.slice(0, searchLimit).findIndex((b) => b.type === "paragraph");
  if (ledeIdx !== -1) {
    const [ledeBlock] = blocks.splice(ledeIdx, 1);
    ledeHtml = `<p class="g-lede">${renderInline(ledeBlock.text, guideSlugs)}</p>`;
  }

  // Build .g-meta list when front-matter fields are present
  const metaItems = [];
  if (meta.time) metaItems.push(`<li><b>Time</b>${escapeHtml(meta.time)}</li>`);
  if (meta.cost) metaItems.push(`<li><b>Cost</b>${escapeHtml(meta.cost)}</li>`);
  if (meta.needs) metaItems.push(`<li><b>Needs</b>${escapeHtml(meta.needs)}</li>`);
  if (meta.outcome) metaItems.push(`<li><b>You'll finish with</b>${escapeHtml(meta.outcome)}</li>`);
  const metaHtml = metaItems.length ? `<ul class="g-meta">${metaItems.join("")}</ul>` : "";

  const headerHtml = [
    `<header>`,
    `  <div class="g-kicker">${escapeHtml(kicker)}</div>`,
    `  <h1>${escapeHtml(meta.title || "")}</h1>`,
    ledeHtml ? `  ${ledeHtml}` : "",
    metaHtml ? `  ${metaHtml}` : "",
    `</header>`,
  ]
    .filter(Boolean)
    .join("\n");

  const bodyHtml = blocks.map((b) => renderBlock(b, guideSlugs, headingCounts, true)).join("\n");

  return `<article class="guide" data-g="${escapeHtml(meta.slug || "")}">\n${headerHtml}\n${bodyHtml}\n</article>`;
}
