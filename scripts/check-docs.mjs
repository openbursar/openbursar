// Docs drift checks (run by `npm run check:docs` and CI).
//   A. Links and anchors: relative links in README.md and docs/**/*.md resolve, and `#anchor`s match a heading;
//      `docs/<path>.md#anchor` references inside src/ and lib/ string literals are checked the same way.
//   B. UI labels: every line of docs/ui-labels.txt still appears in src/ or lib/ (names the docs that quote it if not).
// Node built-ins only. Exits 1 with one `file:line: message` per problem, 0 with a one-line summary otherwise.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const toPosix = (p) => p.split(path.sep).join("/");

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === ".git") continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

/** Tracked files under the given top-level dirs (git ls-files; falls back to a directory walk outside a repo). */
export function listFiles(root, dirs) {
  try {
    const out = execFileSync("git", ["ls-files", "-z", "--", ...dirs], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    const files = out.split("\0").filter(Boolean);
    if (files.length) return files.filter((f) => existsSync(path.join(root, f)));
  } catch {
    // not a git repo
  }
  const files = [];
  for (const d of dirs) {
    const full = path.join(root, d);
    if (existsSync(full)) for (const f of walk(full)) files.push(toPosix(path.relative(root, f)));
  }
  return files;
}

/** README.md and docs/**\/*.md, relative to root, skipping docs/samples/. */
export function listDocFiles(root) {
  const files = [];
  if (existsSync(path.join(root, "README.md"))) files.push("README.md");
  const docs = path.join(root, "docs");
  if (existsSync(docs)) {
    for (const f of walk(docs)) {
      const rel = toPosix(path.relative(root, f));
      if (rel.endsWith(".md") && !rel.startsWith("docs/samples/")) files.push(rel);
    }
  }
  return files.sort();
}

/** Lines of a Markdown file with front matter and fenced code blocks marked as skipped. */
function scanLines(text) {
  const lines = text.split("\n");
  const result = [];
  let i = 0;
  if (lines[0]?.trim() === "---") {
    let end = -1;
    for (let j = 1; j < lines.length; j++) {
      if (lines[j].trim() === "---") { end = j; break; }
    }
    if (end > 0) {
      for (; i <= end; i++) result.push({ n: i + 1, text: lines[i], skip: true });
    }
  }
  let fence = null;
  for (; i < lines.length; i++) {
    const line = lines[i];
    const m = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      result.push({ n: i + 1, text: line, skip: true });
      if (m && m[1][0] === fence[0] && m[1].length >= fence.length && line.trim() === m[1]) fence = null;
    } else if (m) {
      fence = m[1];
      result.push({ n: i + 1, text: line, skip: true });
    } else {
      result.push({ n: i + 1, text: line, skip: false });
    }
  }
  return result;
}

/** GitHub-style slug for a heading's text (without duplicate suffix). */
export function slugify(heading) {
  let s = heading
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1") // links and images -> their text
    .replace(/<[^>]+>/g, "") // inline html
    .replace(/[`*~]/g, "") // code, emphasis, strike
    .trim()
    .toLowerCase();
  s = s.replace(/[^\p{L}\p{N} _-]/gu, "");
  return s.replace(/ /g, "-");
}

/** The set of anchors GitHub generates for a Markdown file's headings (duplicates get -1, -2, ...). */
export function headingAnchors(text) {
  const anchors = new Set();
  const seen = new Map();
  for (const l of scanLines(text)) {
    if (l.skip) continue;
    const m = /^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/.exec(l.text);
    if (!m) continue;
    const base = slugify(m[1]);
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    anchors.add(count === 0 ? base : `${base}-${count}`);
  }
  return anchors;
}

function anchorsOf(root, rel, cache) {
  if (!cache.has(rel)) cache.set(rel, headingAnchors(readFileSync(path.join(root, rel), "utf8")));
  return cache.get(rel);
}

/** Check one link target (path + optional #anchor) as seen from `fromRel`; returns an error message or null. */
function checkTarget(root, fromRel, rawTarget, cache) {
  let target = rawTarget.trim();
  if (target.startsWith("<") && target.endsWith(">")) target = target.slice(1, -1);
  if (/^(https?:|mailto:)/i.test(target)) return null;
  const hash = target.indexOf("#");
  let filePart = hash === -1 ? target : target.slice(0, hash);
  let anchor = hash === -1 ? null : target.slice(hash + 1);
  try {
    filePart = decodeURI(filePart);
    if (anchor !== null) anchor = decodeURIComponent(anchor);
  } catch {
    // leave undecoded
  }
  let targetRel;
  if (filePart === "") {
    targetRel = fromRel;
  } else {
    const abs = filePart.startsWith("/") ? path.join(root, filePart) : path.resolve(root, path.dirname(fromRel), filePart);
    if (!existsSync(abs)) return `broken link: ${rawTarget} (no such file)`;
    targetRel = toPosix(path.relative(root, abs));
    if (statSync(abs).isDirectory()) return null;
  }
  if (anchor && targetRel.endsWith(".md")) {
    if (!anchorsOf(root, targetRel, cache).has(anchor.toLowerCase())) return `broken anchor: ${rawTarget} (no heading "#${anchor}" in ${targetRel})`;
  }
  return null;
}

const LINK_RE = /!?\[[^\]]*\]\(\s*(<[^>]*>|[^)\s]+)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g;

/** Check A (Markdown): links and images in README.md and docs/**\/*.md. Returns `file:line: message` strings. */
export function checkLinks(root, files = listDocFiles(root)) {
  const problems = [];
  const cache = new Map();
  for (const rel of files) {
    const text = readFileSync(path.join(root, rel), "utf8");
    for (const l of scanLines(text)) {
      if (l.skip) continue;
      const line = l.text.replace(/`[^`]*`/g, (m) => " ".repeat(m.length)); // ignore inline code
      for (const m of line.matchAll(LINK_RE)) {
        const err = checkTarget(root, rel, m[1], cache);
        if (err) problems.push(`${rel}:${l.n}: ${err}`);
      }
    }
  }
  return problems;
}

const DOC_REF_RE = /docs\/[A-Za-z0-9_./-]+?\.md(?:#[A-Za-z0-9_-]+)?/g;

/** Check A (code): `docs/<path>.md#anchor` references in src/ and lib/ files. */
export function checkSourceDocRefs(root, files = listFiles(root, ["src", "lib"])) {
  const problems = [];
  const cache = new Map();
  for (const rel of files) {
    const abs = path.join(root, rel);
    if (!existsSync(abs)) continue;
    const lines = readFileSync(abs, "utf8").split("\n");
    lines.forEach((line, idx) => {
      for (const m of line.matchAll(DOC_REF_RE)) {
        const err = checkTarget(root, "README.md", m[0], cache); // resolved from the repo root
        if (err) problems.push(`${rel}:${idx + 1}: ${err}`);
      }
    });
  }
  return problems;
}

const ENTITIES = { "&rsquo;": "’", "&lsquo;": "‘", "&ldquo;": "“", "&rdquo;": "”", "&hellip;": "…", "&amp;": "&" };

export function decodeEntities(s) {
  return s.replace(/&(?:rsquo|lsquo|ldquo|rdquo|hellip|amp);/g, (m) => ENTITIES[m]);
}

/** Parse a labels file: one string per line; blank lines and `#` comments ignored. Returns [{label, line}]. */
export function parseLabels(text) {
  const out = [];
  text.split("\n").forEach((raw, i) => {
    const label = raw.replace(/\r$/, "");
    if (label.trim() === "" || label.startsWith("#")) return;
    out.push({ label, line: i + 1 });
  });
  return out;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A matcher for a label: substring, or a regex when it contains `{}` (one or more characters). */
export function labelRegex(label) {
  return new RegExp(label.split("{}").map(escapeRe).join(".+?"), "s");
}

/** Check B: every label appears in src/ or lib/. Failures name each README/docs line that quotes the label. */
export function checkLabels(root, { labelsFile = "docs/ui-labels.txt", sourceFiles = listFiles(root, ["src", "lib"]), docFiles = listDocFiles(root) } = {}) {
  const problems = [];
  const labelsPath = path.join(root, labelsFile);
  if (!existsSync(labelsPath)) return [`${labelsFile}:1: labels file not found`];
  const haystack = sourceFiles.map((f) => decodeEntities(readFileSync(path.join(root, f), "utf8"))).join("\n");
  const docLines = docFiles.map((rel) => ({ rel, lines: readFileSync(path.join(root, rel), "utf8").split("\n") }));
  for (const { label, line } of parseLabels(readFileSync(labelsPath, "utf8"))) {
    const re = labelRegex(label);
    if (re.test(haystack)) continue;
    const lineRe = new RegExp(re.source);
    const quotes = [];
    for (const { rel, lines } of docLines) {
      lines.forEach((t, i) => {
        if (lineRe.test(t)) quotes.push(`${rel}:${i + 1}`);
      });
    }
    const where = quotes.length ? `; quoted at ${quotes.join(", ")}` : "; not quoted in README.md or docs/";
    problems.push(`${labelsFile}:${line}: label "${label}" not found in src/ or lib/${where}`);
  }
  return problems;
}

export function checkAll(root) {
  return [...checkLinks(root), ...checkSourceDocRefs(root), ...checkLabels(root)];
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const problems = checkAll(root);
  if (problems.length) {
    for (const p of problems) console.error(p);
    console.error(`check:docs: ${problems.length} problem${problems.length === 1 ? "" : "s"}`);
    process.exit(1);
  }
  const docs = listDocFiles(root).length;
  const labels = parseLabels(readFileSync(path.join(root, "docs/ui-labels.txt"), "utf8")).length;
  console.log(`check:docs: ok (${docs} docs, ${labels} labels)`);
}
