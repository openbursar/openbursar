// Writes plugins/.registry.ts (git-ignored): one static import per plugin from:
//   1. plugins/<dir>/index.{ts,js}
//   2. plugins.local.json at the repo root (local path or pinned github:owner/repo#<40-hex sha>, optional sha256)
//   3. OB_PLUGIN_SOURCES env var (id=ref,id=ref; optional @sha256:<64-hex> on github: refs)
// Run by build, dev, typecheck, test and gen:plugins.
//   node scripts/gen-plugins.mjs            regenerate
// Also exported: generatePlugins(opts) and findPlugins(pluginsDir) for tests, reportPluginSizes() for build scripts.
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync, gzipSync } from "node:zlib";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const ID_RE = /^[a-z][a-z0-9_]*$/;
const SHA1_RE = /^[0-9a-f]{40}$/;
const SHA256_RE = /^[0-9a-fA-F]{64}$/;
const GITHUB_PART_RE = /^[A-Za-z0-9_.-]+$/;

export const MAX_TARBALL_BYTES = 50 * 1024 * 1024;
export const FETCH_TIMEOUT_MS = 60_000;
export const MAX_EXTRACTED_BYTES = 200 * 1024 * 1024;
export const MAX_TAR_ENTRIES = 10_000;

const errLine = (e) => ((e instanceof Error ? e.message || e.name : String(e)) || "unknown error").split(/\r?\n/)[0];
// Quote a tarball-supplied string for an error message, keeping the message on one line.
const q = (s) => JSON.stringify(String(s)).replace(/[\u007f-\u009f\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);

const findEntryFile = (dir) => {
  for (const f of ["index.ts", "index.js"]) {
    const candidate = path.join(dir, f);
    if (lstatSync(candidate, { throwIfNoEntry: false })?.isFile()) return candidate;
  }
  return null;
};

const toPosix = (p) => p.split(path.sep).join("/");

const compareIds = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** Plugin entry files: plugins/<dir>/index.ts or index.js (ts wins). Directories starting with "." or "_" are skipped. */
export function findPlugins(pluginsDir = path.join(root, "plugins")) {
  if (!existsSync(pluginsDir)) return [];
  return readdirSync(pluginsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !/^[._]/.test(d.name))
    .flatMap((d) => {
      const file = findEntryFile(path.join(pluginsDir, d.name));
      return file ? [{ dir: d.name, file }] : [];
    })
    .sort((a, b) => (a.dir < b.dir ? -1 : a.dir > b.dir ? 1 : 0));
}

function validateId(id, origin) {
  if (typeof id !== "string" || !ID_RE.test(id)) {
    throw new Error(`Plugin id "${String(id)}" in ${origin} is invalid: must match ${ID_RE}.`);
  }
}

function parseRef(id, ref, sha256, origin, rootDir) {
  if (typeof ref !== "string" || !ref.trim()) {
    throw new Error(`Plugin "${id}" in ${origin}: source ref must be a non-empty string.`);
  }
  if (ref.startsWith("github:")) {
    const rest = ref.slice("github:".length);
    const hashIdx = rest.indexOf("#");
    if (hashIdx === -1) {
      throw new Error(`Plugin "${id}" in ${origin}: remote ref "${ref}" must be pinned with #<40-char lowercase hex sha>.`);
    }
    const repoPart = rest.slice(0, hashIdx);
    const sha = rest.slice(hashIdx + 1);
    const parts = repoPart.split("/");
    const [owner, repo] = parts;
    if (
      parts.length !== 2 || !GITHUB_PART_RE.test(owner) || !GITHUB_PART_RE.test(repo) ||
      owner === "." || owner === ".." || repo === "." || repo === ".."
    ) {
      throw new Error(`Plugin "${id}" in ${origin}: invalid GitHub repo in "${ref}" (expected github:owner/repo#<sha>).`);
    }
    if (!SHA1_RE.test(sha)) {
      throw new Error(`Plugin "${id}" in ${origin}: remote ref "${ref}" must be pinned to a 40-character lowercase hex commit SHA.`);
    }
    return { kind: "github", id, owner, repo, sha, sha256, source: `${origin}:${id}` };
  }

  if (sha256 !== undefined) {
    throw new Error(`Plugin "${id}" in ${origin}: sha256 is only supported for github: refs.`);
  }
  const dir = path.resolve(rootDir, ref);
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    throw new Error(`Plugin "${id}" in ${origin}: local path "${ref}" does not exist or is not a directory.`);
  }
  const file = findEntryFile(dir);
  if (!file) {
    throw new Error(`Plugin "${id}" in ${origin}: local path "${ref}" has no index.ts or index.js.`);
  }
  return { kind: "local", id, dir, file, source: `${origin}:${id}` };
}

function readLocalConfig(localFile, rootDir) {
  if (!localFile || !existsSync(localFile)) return [];
  let raw;
  try {
    raw = JSON.parse(readFileSync(localFile, "utf8"));
  } catch (e) {
    throw new Error(`Failed to parse plugins.local.json: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("plugins.local.json must be a JSON object mapping plugin id to source.");
  }
  return Object.entries(raw).map(([id, spec]) => {
    validateId(id, "plugins.local.json");
    if (typeof spec === "string") {
      return parseRef(id, spec, undefined, "plugins.local.json", rootDir);
    }
    if (typeof spec === "object" && spec !== null && !Array.isArray(spec)) {
      let sha256;
      if (spec.sha256 !== undefined) {
        if (typeof spec.sha256 !== "string" || !SHA256_RE.test(spec.sha256)) {
          throw new Error(`Plugin "${id}" in plugins.local.json: sha256 must be a 64-character hex string.`);
        }
        sha256 = spec.sha256.toLowerCase();
      }
      return parseRef(id, spec.ref, sha256, "plugins.local.json", rootDir);
    }
    throw new Error(`Plugin "${id}" in plugins.local.json: entry must be a string or { ref, sha256? }.`);
  });
}

function readEnvConfig(envSources, rootDir) {
  if (!envSources || !envSources.trim()) return [];
  return envSources.split(",").map((rawItem) => {
    const item = rawItem.trim();
    if (!item) {
      throw new Error("OB_PLUGIN_SOURCES contains an empty entry.");
    }
    const eq = item.indexOf("=");
    if (eq <= 0 || eq === item.length - 1) {
      throw new Error(`Invalid entry "${item}" in OB_PLUGIN_SOURCES: expected id=ref.`);
    }
    const id = item.slice(0, eq).trim();
    let ref = item.slice(eq + 1).trim();
    validateId(id, "OB_PLUGIN_SOURCES");
    let sha256;
    const atIdx = ref.indexOf("@sha256:");
    if (atIdx !== -1) {
      const hex = ref.slice(atIdx + "@sha256:".length);
      ref = ref.slice(0, atIdx);
      if (!SHA256_RE.test(hex)) {
        throw new Error(`Plugin "${id}" in OB_PLUGIN_SOURCES: sha256 must be a 64-character hex string.`);
      }
      sha256 = hex.toLowerCase();
    }
    return parseRef(id, ref, sha256, "OB_PLUGIN_SOURCES", rootDir);
  });
}

// --- Minimal ustar + PAX tar reader (no external dependencies) ---

const isZeroBlock = (buf, offset) => {
  for (let i = 0; i < 512; i++) if (buf[offset + i] !== 0) return false;
  return true;
};

const readCString = (buf, offset, length) => {
  const end = buf.indexOf(0, offset);
  const limit = end !== -1 && end < offset + length ? end : offset + length;
  return buf.subarray(offset, limit).toString("utf8");
};

const parseOctal = (buf, offset, length) => {
  const s = readCString(buf, offset, length).trim();
  if (!s) return 0;
  if (!/^[0-7]+$/.test(s)) return Number.NaN;
  return Number.parseInt(s, 8);
};

const parseTarSize = (buf, offset, length) => {
  if (buf[offset] & 0x80) {
    let val = 0n;
    for (let i = 1; i < length; i++) val = (val << 8n) | BigInt(buf[offset + i]);
    return Number(val);
  }
  return parseOctal(buf, offset, length);
};

const verifyHeaderChecksum = (buf, offset) => {
  const stored = parseOctal(buf, offset + 148, 8);
  if (Number.isNaN(stored)) return false;
  let sum = 0;
  for (let i = 0; i < 512; i++) {
    sum += i >= 148 && i < 156 ? 0x20 : buf[offset + i];
  }
  return sum === stored;
};

function parsePaxRecords(data, entry) {
  const attrs = {};
  let pos = 0;
  while (pos < data.length) {
    const sp = data.indexOf(0x20, pos);
    if (sp === -1) {
      throw new Error(`Plugin "${entry.id}" (${entry.source}): malformed PAX extended header record.`);
    }
    const lenBytes = data.subarray(pos, sp);
    if (lenBytes.length === 0 || !lenBytes.every((b) => b >= 0x30 && b <= 0x39)) {
      throw new Error(`Plugin "${entry.id}" (${entry.source}): malformed PAX extended header length.`);
    }
    const len = Number(lenBytes.toString("latin1"));
    if (!Number.isSafeInteger(len) || len <= sp - pos + 1 || pos + len > data.length || data[pos + len - 1] !== 0x0a) {
      throw new Error(`Plugin "${entry.id}" (${entry.source}): malformed PAX extended header record.`);
    }
    const line = data.subarray(sp + 1, pos + len - 1).toString("utf8");
    const eq = line.indexOf("=");
    if (eq > 0) {
      const key = line.slice(0, eq);
      const val = line.slice(eq + 1);
      if (key === "path") attrs.path = val;
      else if (key === "size") {
        if (!/^[0-9]+$/.test(val)) {
          throw new Error(`Plugin "${entry.id}" (${entry.source}): malformed PAX size ${q(val)}.`);
        }
        const parsedSize = Number(val);
        if (!Number.isSafeInteger(parsedSize)) {
          throw new Error(`Plugin "${entry.id}" (${entry.source}): malformed PAX size ${q(val)}.`);
        }
        attrs.size = parsedSize;
      }
    }
    pos += len;
  }
  return attrs;
}

function validateAndStripTarPath(rawPath, typeflag, topDirState, entry) {
  if (!rawPath || rawPath.includes("\0") || rawPath.includes("\\")) {
    throw new Error(`Plugin "${entry.id}" (${entry.source}): invalid tar path ${q(rawPath)}.`);
  }
  if (rawPath.startsWith("/") || /^[A-Za-z]:/.test(rawPath)) {
    throw new Error(`Plugin "${entry.id}" (${entry.source}): absolute path ${q(rawPath)} is not allowed in tarballs.`);
  }
  const rawSegments = rawPath.split("/");
  if (rawSegments.includes("..")) {
    throw new Error(`Plugin "${entry.id}" (${entry.source}): ".." segment in tar path ${q(rawPath)} is not allowed.`);
  }
  const parts = rawSegments.filter((s) => s !== "" && s !== ".");
  if (parts.length === 0) {
    if (typeflag === "5") return null;
    throw new Error(`Plugin "${entry.id}" (${entry.source}): invalid empty tar entry path ${q(rawPath)}.`);
  }
  if (topDirState.name === null) {
    topDirState.name = parts[0];
  } else if (parts[0] !== topDirState.name) {
    throw new Error(`Plugin "${entry.id}" (${entry.source}): expected single top-level directory ${q(topDirState.name)}, found ${q(parts[0])}.`);
  }
  const relParts = parts.slice(1);
  if (relParts.length === 0) {
    if (typeflag === "5") return null;
    throw new Error(`Plugin "${entry.id}" (${entry.source}): tarball entry ${q(rawPath)} is not inside a top-level directory.`);
  }
  return relParts;
}

function extractTarGz(tarGzBytes, destDir, entry, { maxOutputLength, maxExtractedBytes, maxTarEntries }) {
  let tar;
  try {
    tar = gunzipSync(tarGzBytes, { maxOutputLength });
  } catch (e) {
    throw new Error(`Plugin "${entry.id}" (${entry.source}): failed to gunzip tarball: ${errLine(e)}`);
  }

  const destRoot = path.resolve(destDir);
  const topDirState = { name: null };
  const seenPaths = new Map();
  let pax = null;
  let offset = 0;
  let entryCount = 0;
  let totalBytes = 0;

  while (offset < tar.length) {
    if (offset + 512 > tar.length) {
      throw new Error(`Plugin "${entry.id}" (${entry.source}): truncated tar header.`);
    }
    if (isZeroBlock(tar, offset)) break;
    if (!verifyHeaderChecksum(tar, offset)) {
      throw new Error(`Plugin "${entry.id}" (${entry.source}): invalid tar header checksum.`);
    }

    entryCount += 1;
    if (entryCount > maxTarEntries) {
      throw new Error(`Plugin "${entry.id}" (${entry.source}): tarball exceeds max entry limit of ${maxTarEntries}.`);
    }

    const name = readCString(tar, offset, 100);
    const headerSize = parseTarSize(tar, offset + 124, 12);
    const typeByte = tar[offset + 156];
    const typeflag = typeByte === 0 ? "0" : String.fromCharCode(typeByte);
    const prefix = readCString(tar, offset + 345, 155);

    const size = typeflag !== "x" && typeflag !== "g" && pax?.size !== undefined ? pax.size : headerSize;
    if (!Number.isSafeInteger(size) || size < 0) {
      throw new Error(`Plugin "${entry.id}" (${entry.source}): invalid tar entry size.`);
    }
    totalBytes += size;
    if (totalBytes > maxExtractedBytes) {
      throw new Error(`Plugin "${entry.id}" (${entry.source}): tarball exceeds max extracted size of ${maxExtractedBytes} bytes.`);
    }
    const dataStart = offset + 512;
    const paddedSize = Math.ceil(size / 512) * 512;
    if (dataStart + paddedSize > tar.length) {
      throw new Error(`Plugin "${entry.id}" (${entry.source}): truncated tar entry data.`);
    }
    const data = tar.subarray(dataStart, dataStart + size);
    offset = dataStart + paddedSize;

    if (typeflag === "g") {
      pax = null;
      continue;
    }
    if (typeflag === "x") {
      pax = parsePaxRecords(data, entry);
      continue;
    }

    const currentPax = pax;
    pax = null;

    if (typeflag !== "0" && typeflag !== "5") {
      throw new Error(`Plugin "${entry.id}" (${entry.source}): disallowed tar entry type ${q(typeflag)} (only regular files and directories are allowed).`);
    }

    const rawPath = currentPax?.path ?? (prefix ? `${prefix}/${name}` : name);
    const relParts = validateAndStripTarPath(rawPath, typeflag, topDirState, entry);
    if (!relParts) continue;

    const normPath = relParts.join("/").toUpperCase().toLowerCase().normalize("NFC");
    if (seenPaths.has(normPath)) {
      throw new Error(`Plugin "${entry.id}" (${entry.source}): duplicate tar entry path ${q(rawPath)} (conflicts with ${q(seenPaths.get(normPath))}).`);
    }
    seenPaths.set(normPath, rawPath);

    const target = path.resolve(destRoot, ...relParts);
    if (target !== destRoot && !target.startsWith(destRoot + path.sep)) {
      throw new Error(`Plugin "${entry.id}" (${entry.source}): tar entry ${q(rawPath)} escapes target directory.`);
    }

    if (typeflag === "5") {
      mkdirSync(target, { recursive: true });
    } else {
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, data);
    }
  }
}

async function readResponseBytes(res, maxBytes, signal, entry, url) {
  try {
    signal.throwIfAborted();
  } catch (e) {
    await res.body?.cancel?.().catch(() => {});
    throw new Error(`Plugin "${entry.id}" (${entry.source}): failed to fetch ${url}: ${errLine(e)}`);
  }
  const contentLength = res.headers?.get?.("content-length");
  if (contentLength !== null && contentLength !== undefined) {
    const declared = Number(contentLength);
    if (Number.isFinite(declared) && declared > maxBytes) {
      await res.body?.cancel?.().catch(() => {});
      throw new Error(`Plugin "${entry.id}" (${entry.source}): tarball from ${url} exceeds max download size of ${maxBytes} bytes.`);
    }
  }

  if (res.body && typeof res.body.getReader === "function") {
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    const onAbort = () => {
      reader.cancel(signal.reason).catch(() => {});
    };
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new Error(`Plugin "${entry.id}" (${entry.source}): tarball from ${url} exceeds max download size of ${maxBytes} bytes.`);
        }
        chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
      }
      if (signal.aborted) {
        throw new Error(`Plugin "${entry.id}" (${entry.source}): failed to fetch ${url}: ${errLine(signal.reason ?? "aborted")}`);
      }
      return Buffer.concat(chunks, total);
    } catch (e) {
      await reader.cancel().catch(() => {});
      if (e instanceof Error && e.message.startsWith(`Plugin "${entry.id}"`)) throw e;
      throw new Error(`Plugin "${entry.id}" (${entry.source}): failed to read response from ${url}: ${errLine(e)}`);
    } finally {
      signal.removeEventListener("abort", onAbort);
      reader.releaseLock?.();
    }
  }

  let ab;
  try {
    ab = await res.arrayBuffer();
  } catch (e) {
    throw new Error(`Plugin "${entry.id}" (${entry.source}): failed to read response from ${url}: ${errLine(e)}`);
  }
  if (signal.aborted) {
    throw new Error(`Plugin "${entry.id}" (${entry.source}): failed to fetch ${url}: ${errLine(signal.reason ?? "aborted")}`);
  }
  const buf = Buffer.from(ab);
  if (buf.byteLength > maxBytes) {
    throw new Error(`Plugin "${entry.id}" (${entry.source}): tarball from ${url} exceeds max download size of ${maxBytes} bytes.`);
  }
  return buf;
}

async function resolveGithubEntry(entry, vendorDir, fetchFn, limits) {
  const targetDir = path.join(vendorDir, `${entry.id}-${entry.sha}`);
  const markerFile = path.join(targetDir, ".ob-sha256");

  if (existsSync(targetDir)) {
    const existingEntry = findEntryFile(targetDir);
    const hasMarker = existsSync(markerFile);
    if (existingEntry && (!entry.sha256 || hasMarker)) {
      if (entry.sha256 && hasMarker) {
        const cachedSha256 = readFileSync(markerFile, "utf8").trim();
        if (cachedSha256 !== entry.sha256) {
          throw new Error(`Plugin "${entry.id}" (${entry.source}): sha256 mismatch (expected ${entry.sha256}, got ${cachedSha256}).`);
        }
      }
      return { ...entry, file: existingEntry };
    }
  }

  const url = `https://codeload.github.com/${entry.owner}/${entry.repo}/tar.gz/${entry.sha}`;
  // A ref'd timer, not AbortSignal.timeout(): that one is unref'd, so a fetch that only settles on abort
  // could let node exit with the build still pending. Cleared once the download finishes or fails.
  const controller = new AbortController();
  const signal = controller.signal;
  const timer = setTimeout(
    () => controller.abort(new DOMException("The operation was aborted due to timeout", "TimeoutError")),
    limits.fetchTimeoutMs,
  );
  let tarGzBytes;
  try {
    tarGzBytes = await downloadTarball(entry, url, fetchFn, signal, limits);
  } finally {
    clearTimeout(timer);
  }
  const actualSha256 = createHash("sha256").update(tarGzBytes).digest("hex");
  if (entry.sha256 && actualSha256 !== entry.sha256) {
    throw new Error(`Plugin "${entry.id}" (${entry.source}): sha256 mismatch for ${url} (expected ${entry.sha256}, got ${actualSha256}).`);
  }

  mkdirSync(vendorDir, { recursive: true });
  const tmpDir = mkdtempSync(path.join(vendorDir, `.tmp-${entry.id}-`));
  try {
    extractTarGz(tarGzBytes, tmpDir, entry, limits);
    const entryFile = findEntryFile(tmpDir);
    if (!entryFile) {
      throw new Error(`Plugin "${entry.id}" (${entry.source}): tarball has no index.ts or index.js at its root.`);
    }
    writeFileSync(path.join(tmpDir, ".ob-sha256"), `${actualSha256}\n`);
    if (existsSync(targetDir)) rmSync(targetDir, { recursive: true, force: true });
    renameSync(tmpDir, targetDir);
  } catch (e) {
    rmSync(tmpDir, { recursive: true, force: true });
    throw e;
  }

  return { ...entry, file: findEntryFile(targetDir) };
}

async function downloadTarball(entry, url, fetchFn, signal, limits) {
  let res;
  try {
    res = await fetchFn(url, { redirect: "error", signal });
  } catch (e) {
    throw new Error(`Plugin "${entry.id}" (${entry.source}): failed to fetch ${url}: ${errLine(e)}`);
  }
  if (res.redirected) {
    await res.body?.cancel?.().catch(() => {});
    throw new Error(`Plugin "${entry.id}" (${entry.source}): unexpected redirect while fetching ${url}.`);
  }
  if (res.url) {
    let origin = "";
    try {
      origin = new URL(res.url).origin;
    } catch {
      origin = "";
    }
    if (origin !== "https://codeload.github.com") {
      await res.body?.cancel?.().catch(() => {});
      throw new Error(`Plugin "${entry.id}" (${entry.source}): unexpected response origin for ${url} (${res.url}).`);
    }
  }
  if (!res.ok) {
    await res.body?.cancel?.().catch(() => {});
    throw new Error(`Plugin "${entry.id}" (${entry.source}): failed to fetch ${url} (HTTP ${res.status}).`);
  }

  return readResponseBytes(res, limits.maxDownloadBytes, signal, entry, url);
}

function formatImportPath(outFile, entryFile) {
  const withoutTs = entryFile.endsWith(".ts") ? entryFile.slice(0, -3) : entryFile;
  const rel = toPosix(path.relative(path.dirname(outFile), withoutTs));
  return rel === ".." || rel.startsWith("../") ? rel : `./${rel}`;
}

export async function generatePlugins({
  pluginsDir = path.join(root, "plugins"),
  outFile = path.join(pluginsDir, ".registry.ts"),
  rootDir = path.dirname(pluginsDir),
  localFile = path.join(rootDir, "plugins.local.json"),
  vendorDir = path.join(pluginsDir, ".vendor"),
  envSources = process.env.OB_PLUGIN_SOURCES,
  fetch: fetchFn = globalThis.fetch,
  maxDownloadBytes = MAX_TARBALL_BYTES,
  fetchTimeoutMs = FETCH_TIMEOUT_MS,
  maxOutputLength = MAX_EXTRACTED_BYTES,
  maxExtractedBytes = MAX_EXTRACTED_BYTES,
  maxTarEntries = MAX_TAR_ENTRIES,
} = {}) {
  const folderEntries = findPlugins(pluginsDir).map((p) => ({
    kind: "folder",
    id: p.dir,
    dir: p.dir,
    source: `plugins/${p.dir}`,
    file: p.file,
  }));

  const seenIds = new Map(folderEntries.map((p) => [p.id, p.source]));
  const externalEntries = [
    ...readLocalConfig(localFile, rootDir),
    ...readEnvConfig(envSources, rootDir),
  ];

  for (const e of externalEntries) {
    if (seenIds.has(e.id)) {
      throw new Error(`Duplicate plugin id "${e.id}" in ${e.source} (already defined in ${seenIds.get(e.id)}).`);
    }
    seenIds.set(e.id, e.source);
  }

  const limits = { maxDownloadBytes, fetchTimeoutMs, maxOutputLength, maxExtractedBytes, maxTarEntries };
  const resolvedExternal = [];
  for (const e of externalEntries) {
    if (e.kind === "github") {
      const r = await resolveGithubEntry(e, vendorDir, fetchFn, limits);
      resolvedExternal.push({ id: r.id, dir: r.id, source: r.source, file: r.file });
    } else {
      resolvedExternal.push({ id: e.id, dir: e.id, source: e.source, file: e.file });
    }
  }

  const found = [...folderEntries, ...resolvedExternal].sort(compareIds);
  const imports = found.map((p, i) => `import * as p${i} from ${JSON.stringify(formatImportPath(outFile, p.file))};`);
  const lines = [
    "// GENERATED by scripts/gen-plugins.mjs: do not edit or commit (git-ignored).",
    "export const pluginModules: { source: string; module: unknown }[] = [",
    ...found.map((p, i) => `  { source: ${JSON.stringify(p.source)}, module: p${i} },`),
    "];",
  ];
  const text = [lines[0], ...imports, ...lines.slice(1)].join("\n") + "\n";
  mkdirSync(path.dirname(outFile), { recursive: true });
  // Only rewrite on change: `wrangler dev` watches the tree.
  if (!existsSync(outFile) || readFileSync(outFile, "utf8") !== text) writeFileSync(outFile, text);
  return found;
}

/** Print each plugin's size when bundled on its own (minified) and gzipped. Informational. */
export async function reportPluginSizes(pluginsOrDir = path.join(root, "plugins")) {
  const found = Array.isArray(pluginsOrDir)
    ? pluginsOrDir
    : findPlugins(pluginsOrDir).map((p) => ({ source: `plugins/${p.dir}`, file: p.file }));
  if (!found.length) return;
  const { build } = await import("esbuild");
  for (const p of found) {
    try {
      const r = await build({ entryPoints: [p.file], bundle: true, minify: true, write: false, format: "esm", platform: "neutral", target: "es2022", logLevel: "silent" });
      const code = r.outputFiles[0].contents;
      console.log(`${p.source}  ${(code.length / 1024).toFixed(1)} KiB (${(gzipSync(code).length / 1024).toFixed(1)} KiB gzip)`);
    } catch (e) {
      console.log(`${p.source}  size unknown (${e.message.split("\n")[0]})`);
    }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  generatePlugins().catch((err) => {
    console.error(err instanceof Error ? err.message.split("\n")[0] : String(err));
    process.exit(1);
  });
}
