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

const UNSAFE_SCHEME_RE = /^(?:javascript|data|vbscript):/i;

function isExternalImageUrl(url) {
  return /^(?:https?:|\/\/)/i.test(String(url || "").trim());
}

function sanitizeLinkHref(rawHref, guideSlugs) {
  const trimmed = String(rawHref || "").trim();
  if (UNSAFE_SCHEME_RE.test(trimmed)) return "#";
  const rewritten = rewriteHref(trimmed, guideSlugs);
  return /^(?:https?:|mailto:|#|\/(?![/\\]))/i.test(rewritten) ? rewritten : "#";
}

function renderExternalCtaAnchor({ alt, href, guideSlugs, shotCtx, inline = false }) {
  const label = alt.trim();
  if (!label) {
    const guideLabel = shotCtx?.guideFile || shotCtx?.slug || "guide";
    shotCtx?.recordError(`${guideLabel} (${href}): external image link requires non-empty alt text for its button label`);
    return "";
  }
  const safeHref = sanitizeLinkHref(href, guideSlugs);
  const extAttrs = /^https?:/i.test(safeHref) ? ' target="_blank" rel="noopener noreferrer"' : "";
  const cls = inline ? "s-btn s-btn-primary g-cta-inline" : "s-btn s-btn-primary";
  return `<a class="${cls}" href="${escapeHtml(safeHref)}"${extAttrs}>${escapeHtml(label)}</a>`;
}

/** Render inline Markdown (code, autolinks, links, bold, italic) with XSS escaping. */
export function renderInline(text, guideSlugs = new Map(), shotCtx = null) {
  const tokens = [];
  const stash = (html) => {
    const id = `\u0000${tokens.length}\u0000`;
    tokens.push(html);
    return id;
  };

  // 1. Inline code spans (backticks)
  let s = text.replace(/`([^`]+)`/g, (_, code) => stash(`<code>${escapeHtml(code)}</code>`));

  // 2. Markdown image links [![alt](imgUrl)](href)
  // External image links become our primary Statement button (no third-party image requests).
  s = s.replace(
    /\[!\[([^\]]*)\]\(\s*(<[^>]*>|[^)\s]+)(?:\s+(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'))?\s*\)\]\(\s*(<[^>]*>|[^)\s]+)(?:\s+(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'))?\s*\)/g,
    (_, alt, rawImgUrl, rawHref) => {
      const imgUrl = (rawImgUrl.startsWith("<") && rawImgUrl.endsWith(">") ? rawImgUrl.slice(1, -1) : rawImgUrl).trim();
      const href = (rawHref.startsWith("<") && rawHref.endsWith(">") ? rawHref.slice(1, -1) : rawHref).trim();
      if (isExternalImageUrl(imgUrl)) {
        return stash(renderExternalCtaAnchor({ alt, href, guideSlugs, shotCtx, inline: true }));
      }
      const safeHref = sanitizeLinkHref(href, guideSlugs);
      const extAttrs = /^https?:/i.test(safeHref) ? ' target="_blank" rel="noopener noreferrer"' : "";
      if (UNSAFE_SCHEME_RE.test(imgUrl) || !imgUrl) {
        return stash(`<a href="${escapeHtml(safeHref)}"${extAttrs}>${escapeHtml(alt)}</a>`);
      }
      return stash(
        `<a class="g-img-link" href="${escapeHtml(safeHref)}"${extAttrs}><img src="${escapeHtml(imgUrl)}" alt="${escapeHtml(alt)}" loading="lazy" decoding="async"></a>`
      );
    }
  );

  // 3. Inline images ![alt](imgUrl) — refuse external image URLs so nothing hotlinks by accident
  s = s.replace(
    /!\[([^\]]*)\]\(\s*(<[^>]*>|[^)\s]+)(?:\s+(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'))?\s*\)/g,
    (_, alt, rawImgUrl) => {
      const imgUrl = (rawImgUrl.startsWith("<") && rawImgUrl.endsWith(">") ? rawImgUrl.slice(1, -1) : rawImgUrl).trim();
      if (isExternalImageUrl(imgUrl)) {
        const guideLabel = shotCtx?.guideFile || shotCtx?.slug || "guide";
        shotCtx?.recordError(
          `${guideLabel} (${imgUrl}): external image URLs are not allowed on the site; commit local assets under docs/screenshots/guides/`
        );
        return stash("");
      }
      if (UNSAFE_SCHEME_RE.test(imgUrl) || !imgUrl) {
        return stash(escapeHtml(alt));
      }
      return stash(`<img src="${escapeHtml(imgUrl)}" alt="${escapeHtml(alt)}" loading="lazy" decoding="async">`);
    }
  );

  // 4. Markdown links [text](url)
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

  // 5. Autolinks <https://...> or <http://...> (after Markdown links/images so <url> targets stay intact)
  s = s.replace(/<(https?:\/\/[^>\s]+)>/g, (_, url) => {
    const safeUrl = escapeHtml(url);
    return stash(`<a href="${safeUrl}">${safeUrl}</a>`);
  });

  // 6. Escape remaining HTML and apply bold/italic
  s = renderInlineFormatting(s);

  // 7. Restore stashed tokens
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
const IMAGE_LINE_RE =
  /^!\[([^\]]*)\]\(\s*(<[^>]*>|[^)\s]+)(?:\s+(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'))?\s*\)$/;
const IMAGE_LINK_LINE_RE =
  /^\[!\[([^\]]*)\]\(\s*(<[^>]*>|[^)\s]+)(?:\s+(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'))?\s*\)\]\(\s*(<[^>]*>|[^)\s]+)(?:\s+(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'))?\s*\)$/;
const SHOT_COMMENT_RE = /^\s*<!--\s*shot(?:\s+([\s\S]*?))?\s*-->\s*$/;
const MONTHS_UTC = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MIN_1X_SHOT_PX = 480;
const STALE_SHOT_MS = 180 * 86_400_000;

function unescapeTitle(raw) {
  return raw.replace(/\\(["'\\])/g, "$1");
}

function parseShotAttributes(rawAttrs) {
  const attrs = {};
  const text = (rawAttrs || "").trim();
  if (!text) return { attrs, error: null };
  const attrRe = /([a-zA-Z_][a-zA-Z0-9_-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let lastIndex = 0;
  let m;
  while ((m = attrRe.exec(text)) !== null) {
    const gap = text.slice(lastIndex, m.index).trim();
    if (gap) {
      return { attrs, error: `malformed shot attribute near "${gap}"` };
    }
    attrs[m[1]] = m[2] !== undefined ? m[2] : m[3];
    lastIndex = attrRe.lastIndex;
  }
  const trailing = text.slice(lastIndex).trim();
  if (trailing) {
    return { attrs, error: `malformed shot attribute near "${trailing}"` };
  }
  return { attrs, error: null };
}

function parseIsoUtcDate(str) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((str || "").trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const ms = Date.UTC(year, month - 1, day);
  const dt = new Date(ms);
  if (dt.getUTCFullYear() !== year || dt.getUTCMonth() !== month - 1 || dt.getUTCDate() !== day) {
    return null;
  }
  return { year, month, day, ms, formatted: `Checked ${day} ${MONTHS_UTC[month - 1]} ${year}` };
}

function parseShotMarks(rawMarks) {
  const numbers = [];
  const boxes = [];
  const trimmed = (rawMarks || "").trim();
  if (!trimmed) return { numbers, boxes, error: null };

  for (const token of trimmed.split(/\s+/)) {
    const numMatch = /^([1-4])@(\d+(?:\.\d+)?),(\d+(?:\.\d+)?)$/.exec(token);
    if (numMatch) {
      const left = Number(numMatch[2]);
      const top = Number(numMatch[3]);
      if (left < 0 || left > 100 || top < 0 || top > 100) {
        return { numbers, boxes, error: `mark "${token}" coordinates must be between 0 and 100` };
      }
      numbers.push({ num: numMatch[1], left, top });
      if (numbers.length > 4) {
        return { numbers, boxes, error: "at most 4 number marks are allowed per figure" };
      }
      continue;
    }

    const boxMatch = /^box@(\d+(?:\.\d+)?),(\d+(?:\.\d+)?),(\d+(?:\.\d+)?),(\d+(?:\.\d+)?)$/.exec(token);
    if (boxMatch) {
      const left = Number(boxMatch[1]);
      const top = Number(boxMatch[2]);
      const width = Number(boxMatch[3]);
      const height = Number(boxMatch[4]);
      if ([left, top, width, height].some((v) => v < 0 || v > 100)) {
        return { numbers, boxes, error: `outline box "${token}" coordinates must be between 0 and 100` };
      }
      boxes.push({ left, top, width, height });
      if (boxes.length > 1) {
        return { numbers, boxes, error: "at most 1 outline box is allowed per figure" };
      }
      continue;
    }

    return { numbers, boxes, error: `malformed mark "${token}"` };
  }

  return { numbers, boxes, error: null };
}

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

    // Standalone linked image [![alt](img)](href)
    const imgLinkMatch = IMAGE_LINK_LINE_RE.exec(line.trim());
    if (imgLinkMatch) {
      const alt = imgLinkMatch[1];
      const rawSrc = imgLinkMatch[2];
      const src = (rawSrc.startsWith("<") && rawSrc.endsWith(">") ? rawSrc.slice(1, -1) : rawSrc).trim();
      const rawTitle = imgLinkMatch[3] ?? imgLinkMatch[4] ?? "";
      const caption = unescapeTitle(rawTitle);
      const rawHref = imgLinkMatch[5];
      const href = (rawHref.startsWith("<") && rawHref.endsWith(">") ? rawHref.slice(1, -1) : rawHref).trim();
      if (isExternalImageUrl(src)) {
        blocks.push({ type: "cta_link", alt, src, href });
      } else {
        blocks.push({ type: "image", alt, src, caption, href });
      }
      i++;
      continue;
    }

    // Standalone image (optionally followed by <!-- shot ... --> after 0 or 1 blank line)
    const imgMatch = IMAGE_LINE_RE.exec(line.trim());
    if (imgMatch) {
      const alt = imgMatch[1];
      const rawSrc = imgMatch[2];
      const src = (rawSrc.startsWith("<") && rawSrc.endsWith(">") ? rawSrc.slice(1, -1) : rawSrc).trim();
      const rawTitle = imgMatch[3] ?? imgMatch[4] ?? "";
      const caption = unescapeTitle(rawTitle);

      let shotIdx = -1;
      if (i + 1 < lines.length && SHOT_COMMENT_RE.test(lines[i + 1])) {
        shotIdx = i + 1;
      } else if (
        i + 2 < lines.length &&
        lines[i + 1].trim() === "" &&
        SHOT_COMMENT_RE.test(lines[i + 2])
      ) {
        shotIdx = i + 2;
      }

      if (shotIdx !== -1) {
        const shotMatch = SHOT_COMMENT_RE.exec(lines[shotIdx]);
        const { attrs, error: attrError } = parseShotAttributes(shotMatch[1]);
        blocks.push({
          type: "shot",
          alt,
          src,
          caption,
          source: attrs.source ?? "",
          checked: attrs.checked ?? "",
          marks: attrs.marks ?? "",
          density: attrs.density,
          attrError,
        });
        i = shotIdx + 1;
        continue;
      }

      blocks.push({ type: "image", alt, src, caption });
      i++;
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
      !IMAGE_LINE_RE.test(lines[i].trim()) &&
      !IMAGE_LINK_LINE_RE.test(lines[i].trim()) &&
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

const THIRD_PARTY_SHOT_NOTE =
  `<div class="g-note"><p>Screens from other services change. If yours looks different, go by the field names in the steps.</p></div>`;

function renderShotBlock(block, guideSlugs, shotCtx) {
  shotCtx.shotCount++;
  const guideLabel = shotCtx.guideFile || shotCtx.slug || "guide";
  const errors = [];

  if (block.attrError) errors.push(block.attrError);
  if (isExternalImageUrl(block.src)) {
    errors.push("external image URLs are not allowed on the site; commit local assets under docs/screenshots/guides/");
  } else if (UNSAFE_SCHEME_RE.test(block.src.trim())) {
    errors.push("unsafe image URL scheme is not allowed");
  }
  if (!block.alt.trim()) errors.push("missing alt text");
  if (!block.caption.trim()) errors.push("missing caption title");
  if (!block.source.trim()) errors.push("missing source");

  const parsedDate = parseIsoUtcDate(block.checked);
  if (!parsedDate) {
    errors.push(block.checked.trim() ? `invalid checked date "${block.checked}" (expected YYYY-MM-DD)` : "missing checked date");
  }

  let density = 2;
  if (block.density !== undefined) {
    const d = block.density.trim();
    if (d === "1" || d === "2") density = Number(d);
    else errors.push(`invalid density "${block.density}" (expected "1" or "2")`);
  }

  const parsedMarks = parseShotMarks(block.marks);
  if (parsedMarks.error) {
    errors.push(parsedMarks.error);
  }

  let resolved = null;
  if (shotCtx.resolveShot) {
    resolved = shotCtx.resolveShot({ src: block.src, slug: shotCtx.slug, guideFile: shotCtx.guideFile });
    if (resolved?.error) {
      errors.push(resolved.error);
    }
  }

  if (resolved?.pxWidth && density === 1 && resolved.pxWidth < MIN_1X_SHOT_PX) {
    errors.push(`density="1" image is ${resolved.pxWidth}px wide; a 1x capture must be at least ${MIN_1X_SHOT_PX}px wide after cropping`);
  }

  if (errors.length) {
    for (const msg of errors) {
      shotCtx.recordError(`${guideLabel} (${block.src}): ${msg}`);
    }
    return "";
  }

  if (parsedDate && shotCtx.nowMs - parsedDate.ms > STALE_SHOT_MS) {
    shotCtx.recordWarning(`${guideLabel} (${block.src}): checked date ${block.checked.trim()} is more than 180 days old`);
  }

  const pngHref = resolved?.pngHref ?? block.src;
  const webpHref = resolved?.webpHref ?? "";
  const cssWidth = resolved?.pxWidth ? Math.round(resolved.pxWidth / density) : resolved?.cssWidth;
  const cssHeight = resolved?.pxHeight ? Math.round(resolved.pxHeight / density) : resolved?.cssHeight;
  // Wide, short figures (height at most half the width) may show up to 720px; everything else keeps 560px.
  const isWide = Boolean(cssWidth && cssHeight && cssHeight * 2 <= cssWidth);
  const cap = isWide ? 720 : 560;
  const styleAttr = cssWidth ? ` style="--shot-w:${Math.min(cap, cssWidth)}px"` : "";
  const dimsAttrs = cssWidth && cssHeight ? ` width="${cssWidth}" height="${cssHeight}"` : "";

  const sourceTag = webpHref ? `<source type="image/webp" srcset="${escapeHtml(webpHref)}">` : "";
  const imgTag = `<img src="${escapeHtml(pngHref)}"${dimsAttrs} alt="${escapeHtml(block.alt)}" loading="lazy" decoding="async">`;
  const pictureHtml = `<picture>${sourceTag}${imgTag}</picture>`;

  const marksHtml = parsedMarks.numbers
    .map((m) => `<span class="g-shot-mark" style="left:${m.left}%;top:${m.top}%" aria-hidden="true">${m.num}</span>`)
    .join("");
  const boxesHtml = parsedMarks.boxes
    .map(
      (b) =>
        `<span class="g-shot-box" style="left:${b.left}%;top:${b.top}%;width:${b.width}%;height:${b.height}%" aria-hidden="true"></span>`
    )
    .join("");

  return [
    `<figure class="g-shot${isWide ? " is-wide" : ""}"${styleAttr}>`,
    `<div class="g-shot-src">${escapeHtml(block.source.trim())}</div>`,
    `<div class="g-shot-frame">`,
    `<a class="g-shot-view" href="${escapeHtml(pngHref)}" target="_blank" rel="noopener noreferrer" aria-label="Open the full-size image">${pictureHtml}</a>`,
    `${marksHtml}${boxesHtml}`,
    `</div>`,
    `<figcaption class="g-shot-cap">`,
    `<span class="g-shot-text">${renderInline(block.caption.trim(), guideSlugs, shotCtx)}</span>`,
    `<span class="g-shot-date">${parsedDate.formatted}</span>`,
    `</figcaption>`,
    `</figure>`,
  ].join("");
}

function renderCtaLinkBlock(block, guideSlugs, shotCtx) {
  const anchor = renderExternalCtaAnchor({
    alt: block.alt,
    href: block.href,
    guideSlugs,
    shotCtx,
    inline: false,
  });
  return anchor ? `<p class="g-cta">${anchor}</p>` : "";
}

function renderImageBlock(block, guideSlugs, shotCtx) {
  const guideLabel = shotCtx.guideFile || shotCtx.slug || "guide";
  if (isExternalImageUrl(block.src)) {
    shotCtx.recordError(
      `${guideLabel} (${block.src}): external image URLs are not allowed on the site; commit local assets under docs/screenshots/guides/`
    );
    return "";
  }
  if (UNSAFE_SCHEME_RE.test(block.src.trim())) {
    shotCtx.recordError(`${guideLabel} (${block.src}): unsafe image URL scheme is not allowed`);
    return "";
  }
  const resolved = shotCtx.resolveImage ? shotCtx.resolveImage({ src: block.src }) : null;
  if (resolved?.error) {
    shotCtx.recordError(`${guideLabel} (${block.src}): ${resolved.error}`);
    return "";
  }
  const pngHref = resolved?.pngHref ?? resolved?.href ?? block.src;
  const webpHref = resolved?.webpHref ?? "";
  const styleAttr = resolved?.cssWidth ? ` style="--fig-w:${resolved.cssWidth}px"` : "";
  const dimsAttrs =
    resolved?.cssWidth && resolved?.cssHeight ? ` width="${resolved.cssWidth}" height="${resolved.cssHeight}"` : "";
  const sourceTag = webpHref ? `<source type="image/webp" srcset="${escapeHtml(webpHref)}">` : "";
  const imgTag = `<img src="${escapeHtml(pngHref)}"${dimsAttrs} alt="${escapeHtml(block.alt)}" loading="lazy" decoding="async">`;
  const pictureHtml = `<picture>${sourceTag}${imgTag}</picture>`;
  const capHtml = block.caption.trim()
    ? `<figcaption class="g-fig-cap">${renderInline(block.caption.trim(), guideSlugs, shotCtx)}</figcaption>`
    : "";
  const linkHref = block.href ? sanitizeLinkHref(block.href, guideSlugs) : pngHref;
  const isCustomLink = Boolean(block.href);
  const linkAttrs = isCustomLink
    ? /^https?:/i.test(linkHref)
      ? ' target="_blank" rel="noopener noreferrer"'
      : ""
    : ' target="_blank" rel="noopener noreferrer" aria-label="Open the full-size image"';
  return [
    `<figure class="g-fig"${styleAttr}>`,
    `<div class="g-fig-src">OpenBursar</div>`,
    `<a class="g-fig-view" href="${escapeHtml(linkHref)}"${linkAttrs}>${pictureHtml}</a>`,
    capHtml,
    `</figure>`,
  ].join("");
}

function renderBlock(block, guideSlugs, headingCounts, shotCtx, topLevel = false) {
  switch (block.type) {
    case "heading": {
      const base = slugify(block.text);
      const count = headingCounts.get(base) ?? 0;
      headingCounts.set(base, count + 1);
      const id = count === 0 ? base : `${base}-${count}`;
      const tag = `h${Math.min(Math.max(block.level, 2), 4)}`;
      return `<${tag} id="${escapeHtml(id)}">${renderInline(block.text, guideSlugs, shotCtx)}</${tag}>`;
    }
    case "paragraph":
      return `<p>${renderInline(block.text, guideSlugs, shotCtx)}</p>`;
    case "cta_link":
      return renderCtaLinkBlock(block, guideSlugs, shotCtx);
    case "shot":
      return renderShotBlock(block, guideSlugs, shotCtx);
    case "image":
      return renderImageBlock(block, guideSlugs, shotCtx);
    case "code":
      return `<pre class="g-code"><code>${escapeHtml(block.text)}</code></pre>`;
    case "table": {
      const thead = `<thead><tr>${block.headers.map((h) => `<th>${renderInline(h, guideSlugs, shotCtx)}</th>`).join("")}</tr></thead>`;
      const tbody = `<tbody>${block.rows
        .map((row) => `<tr>${row.map((cell) => `<td>${renderInline(cell, guideSlugs, shotCtx)}</td>`).join("")}</tr>`)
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
      const innerHtml = innerBlocks.map((b) => renderBlock(b, guideSlugs, headingCounts, shotCtx, false)).join("\n");
      return `<div class="${cls}">${innerHtml}</div>`;
    }
    case "list": {
      const tag = block.ordered ? "ol" : "ul";
      const cls = topLevel ? (block.ordered ? ' class="g-olist"' : ' class="g-list"') : "";
      const itemsHtml = block.items
        .map((itemBlocks) => {
          // If a single paragraph, render inline without extra <p> wrapper for clean list styling
          if (itemBlocks.length === 1 && itemBlocks[0].type === "paragraph") {
            return `<li>${renderInline(itemBlocks[0].text, guideSlugs, shotCtx)}</li>`;
          }
          const inner = itemBlocks
            .map((b, idx) => {
              if (idx === 0 && b.type === "paragraph") {
                return `<p>${renderInline(b.text, guideSlugs, shotCtx)}</p>`;
              }
              return renderBlock(b, guideSlugs, headingCounts, shotCtx, false);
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
export function renderGuideArticle({
  meta,
  body,
  kicker = "Guide",
  guideSlugs = new Map(),
  setupStepTitles = null,
  guideFile = "",
  now = new Date(),
  resolveShot = null,
  resolveImage = null,
  onShotWarning = null,
  onShotError = null,
}) {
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

  const localErrors = [];
  const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();
  const shotCtx = {
    slug: meta.slug || "",
    guideFile,
    nowMs,
    shotCount: 0,
    resolveShot,
    resolveImage,
    recordWarning: (msg) => {
      if (onShotWarning) onShotWarning(msg);
    },
    recordError: (msg) => {
      if (onShotError) onShotError(msg);
      else localErrors.push(msg);
    },
  };

  // Extract optional .g-lede (first paragraph before first ## heading)
  let ledeHtml = "";
  const firstH2Idx = blocks.findIndex((b) => b.type === "heading" && b.level === 2);
  const searchLimit = firstH2Idx === -1 ? blocks.length : firstH2Idx;
  const ledeIdx = blocks.slice(0, searchLimit).findIndex((b) => b.type === "paragraph");
  if (ledeIdx !== -1) {
    const [ledeBlock] = blocks.splice(ledeIdx, 1);
    ledeHtml = `<p class="g-lede">${renderInline(ledeBlock.text, guideSlugs, shotCtx)}</p>`;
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

  const bodyHtml = blocks.map((b) => renderBlock(b, guideSlugs, headingCounts, shotCtx, true)).join("\n");
  if (localErrors.length) {
    throw new Error(`Invalid guide screenshot(s):\n${localErrors.join("\n")}`);
  }

  const shotNoteHtml = shotCtx.shotCount > 0 ? `\n${THIRD_PARTY_SHOT_NOTE}` : "";

  return `<article class="guide" data-g="${escapeHtml(meta.slug || "")}">\n${headerHtml}${shotNoteHtml}\n${bodyHtml}\n</article>`;
}
