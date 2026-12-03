/**
 * Internal link and anchor checker for the generated static site in `dist-site/`.
 * Verifies every local `href` resolves to an existing file/directory index
 * and any `#anchor` matches an `id="..."` in the target HTML file.
 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const toPosix = (p) => p.split(path.sep).join("/");

function walkHtml(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) {
      walkHtml(full, out);
    } else if (name.endsWith(".html")) {
      out.push(full);
    }
  }
  return out;
}

function extractIds(html) {
  const ids = new Set();
  const re = /\bid=["']([^"']+)["']/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    ids.add(m[1]);
  }
  return ids;
}

function resolveTargetFile(distDir, currentFile, pathPart) {
  if (pathPart === "") return currentFile;
  const candidate = pathPart.startsWith("/")
    ? path.join(distDir, pathPart.slice(1))
    : path.resolve(path.dirname(currentFile), pathPart);

  if (!existsSync(candidate)) return null;
  if (statSync(candidate).isDirectory()) {
    const index = path.join(candidate, "index.html");
    return existsSync(index) ? index : null;
  }
  return candidate;
}

/**
 * Check all internal links and `#anchor`s across all `.html` files in `distDir`.
 * Returns an array of error strings; an empty array means all links are valid.
 */
export function checkSiteLinks(distDir) {
  const absDist = path.resolve(distDir);
  if (!existsSync(absDist)) {
    return [`dist directory does not exist: ${absDist}`];
  }

  const htmlFiles = walkHtml(absDist).sort();
  const idCache = new Map();
  const getIds = (filePath) => {
    if (!idCache.has(filePath)) {
      idCache.set(filePath, extractIds(readFileSync(filePath, "utf8")));
    }
    return idCache.get(filePath);
  };

  const problems = [];
  const hrefRe = /\bhref=["']([^"']+)["']/g;
  const imgSrcRe = /<img\b[^>]*?\bsrc=["']([^"']+)["']/gi;
  const sourceSrcsetRe = /<source\b[^>]*?\bsrcset=["']([^"']+)["']/gi;

  const checkImageTarget = (file, relFile, rawUrl) => {
    const trimmed = rawUrl.trim();
    if (!trimmed || /^(?:mailto:|tel:|javascript:|data:)/i.test(trimmed)) return;
    if (/^(?:https?:|\/\/)/i.test(trimmed)) {
      problems.push(`${relFile}: external image "${trimmed}" is not allowed on the site`);
      return;
    }
    const pathPart = trimmed.split(/[?#]/, 1)[0];
    const targetFile = resolveTargetFile(absDist, file, pathPart);
    if (!targetFile || targetFile.endsWith("/index.html")) {
      problems.push(`${relFile}: broken image "${trimmed}" (target not found)`);
    }
  };

  for (const file of htmlFiles) {
    const relFile = toPosix(path.relative(absDist, file));
    const html = readFileSync(file, "utf8");
    let m;
    while ((m = hrefRe.exec(html)) !== null) {
      const rawHref = m[1].trim();
      if (/^(?:https?:|mailto:|tel:|javascript:|data:)/i.test(rawHref)) continue;

      const hashIdx = rawHref.indexOf("#");
      const pathPart = hashIdx === -1 ? rawHref : rawHref.slice(0, hashIdx);
      const anchor = hashIdx === -1 ? "" : rawHref.slice(hashIdx + 1);

      if (pathPart === "/guides" || (pathPart.startsWith("/guides/") && !pathPart.endsWith("/"))) {
        problems.push(`${relFile}: guide link "${rawHref}" is missing trailing slash`);
      }

      const targetFile = resolveTargetFile(absDist, file, pathPart);
      if (!targetFile) {
        problems.push(`${relFile}: broken link "${rawHref}" (target not found)`);
        continue;
      }

      if (anchor) {
        if (!targetFile.endsWith(".html")) {
          problems.push(`${relFile}: broken anchor "${rawHref}" (target is not HTML)`);
          continue;
        }
        const ids = getIds(targetFile);
        if (!ids.has(anchor)) {
          const relTarget = toPosix(path.relative(absDist, targetFile));
          problems.push(`${relFile}: broken anchor "${rawHref}" (no id="${anchor}" in ${relTarget})`);
        }
      }
    }

    while ((m = imgSrcRe.exec(html)) !== null) {
      checkImageTarget(file, relFile, m[1]);
    }
    while ((m = sourceSrcsetRe.exec(html)) !== null) {
      if (/^\s*data:/i.test(m[1])) continue;
      for (const candidate of m[1].split(",")) {
        const url = candidate.trim().split(/\s+/, 1)[0];
        if (url) checkImageTarget(file, relFile, url);
      }
    }
  }

  return problems;
}
