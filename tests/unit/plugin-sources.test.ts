// External plugin sources (P1): plugins/*/, plugins.local.json (local path + pinned github ref + sha256),
// OB_PLUGIN_SOURCES (github ref + optional @sha256), SHA pinning, duplicate id detection, deterministic registry +
// cache hit, and ustar/PAX tarball path/symlink security. Uses temp directories only; never touches real plugins/.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import { loadPlugins, type PluginModule } from "../../lib/plugin/registry";
import {
  FETCH_TIMEOUT_MS,
  generatePlugins,
  MAX_EXTRACTED_BYTES,
  MAX_TAR_ENTRIES,
  MAX_TARBALL_BYTES,
} from "../../scripts/gen-plugins.mjs";

const root = path.resolve(import.meta.dirname, "../..");
const SHA_A = "0123456789abcdef0123456789abcdef01234567";
const SHA_B = "fedcba9876543210fedcba9876543210fedcba98";

type TarEntry = {
  name: string;
  content?: string | Buffer;
  type?: "0" | "5" | "1" | "2" | "x" | "g";
  linkname?: string;
  prefix?: string;
};

function paxRecord(key: string, value: string): Buffer {
  const body = ` ${key}=${value}\n`;
  let len = Buffer.byteLength(body) + 1;
  while (true) {
    const line = `${len}${body}`;
    const actual = Buffer.byteLength(line);
    if (actual === len) return Buffer.from(line, "utf8");
    len = actual;
  }
}

function buildTarGz(entries: TarEntry[]): Buffer {
  const chunks: Buffer[] = [];
  for (const e of entries) {
    const type = e.type ?? "0";
    const data = e.content === undefined ? Buffer.alloc(0) : Buffer.isBuffer(e.content) ? e.content : Buffer.from(e.content, "utf8");
    const hdr = Buffer.alloc(512);
    hdr.write(e.name, 0, 100, "utf8");
    hdr.write(type === "5" ? "0000755\0" : "0000644\0", 100, 8, "ascii");
    hdr.write("0000000\0", 108, 8, "ascii");
    hdr.write("0000000\0", 116, 8, "ascii");
    hdr.write(data.length.toString(8).padStart(11, "0") + "\0", 124, 12, "ascii");
    hdr.write("00000000000\0", 136, 12, "ascii");
    hdr.fill(0x20, 148, 156);
    hdr[156] = type.charCodeAt(0);
    if (e.linkname) hdr.write(e.linkname, 157, 100, "utf8");
    hdr.write("ustar\0", 257, 6, "ascii");
    hdr.write("00", 263, 2, "ascii");
    if (e.prefix) hdr.write(e.prefix, 345, 155, "utf8");
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += hdr[i];
    hdr.write(sum.toString(8).padStart(6, "0") + "\0 ", 148, 8, "ascii");
    chunks.push(hdr);
    if (data.length > 0) {
      chunks.push(data);
      const rem = data.length % 512;
      if (rem !== 0) chunks.push(Buffer.alloc(512 - rem));
    }
  }
  chunks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(chunks));
}

function makeWorkspace() {
  const base = mkdtempSync(path.join(tmpdir(), "ob-p1-"));
  const repoDir = path.join(base, "repo");
  const pluginsDir = path.join(repoDir, "plugins");
  mkdirSync(pluginsDir, { recursive: true });
  return { base, repoDir, pluginsDir };
}

const sha256Hex = (buf: Buffer) => createHash("sha256").update(buf).digest("hex");
const tarResponse = (buf: Buffer) => new Response(new Uint8Array(buf), { status: 200 });

describe("external plugin sources (P1)", () => {
  test("each source type loads a plugin: plugins/ folder, plugins.local.json local path, plugins.local.json github ref, and OB_PLUGIN_SOURCES github ref", async () => {
    const { base, repoDir, pluginsDir } = makeWorkspace();
    try {
      // 1. plugins/ folder (coffee example)
      cpSync(path.join(root, "examples/plugins/coffee"), path.join(pluginsDir, "coffee"), { recursive: true });

      // 2. plugins.local.json local path outside repo (rentcast example)
      const localExtDir = path.join(base, "plugin-rentcast");
      cpSync(path.join(root, "examples/plugins/rentcast"), localExtDir, { recursive: true });

      // 3. plugins.local.json github ref (fakebank example in a GitHub-style tarball with pax_global_header)
      const fakebankSrc = readFileSync(path.join(root, "examples/plugins/fakebank/index.js"), "utf8");
      const tarA = buildTarGz([
        { name: "pax_global_header", type: "g", content: `52 comment=${SHA_A}\n` },
        { name: `plugin-fakebank-${SHA_A}/`, type: "5" },
        { name: `plugin-fakebank-${SHA_A}/index.js`, type: "0", content: fakebankSrc },
      ]);
      const tarASha256 = sha256Hex(tarA);

      // 4. OB_PLUGIN_SOURCES github ref (with PAX 'x' header and @sha256 pinning)
      const remoteSrc = `export default { id: "remote_tool", version: "0.1.0", apiVersion: 1, tools: [{ name: "ping", title: "Ping", description: "Pong", params: [], run: async () => "pong" }] };\n`;
      const tarB = buildTarGz([
        { name: "pax_header", type: "x", content: paxRecord("path", `plugin-remote-${SHA_B}/index.js`) },
        { name: "truncated-name", type: "0", content: remoteSrc },
      ]);
      const tarBSha256 = sha256Hex(tarB);

      writeFileSync(
        path.join(repoDir, "plugins.local.json"),
        JSON.stringify({
          rentcast: "../plugin-rentcast",
          fakebank: { ref: `github:owner/plugin-fakebank#${SHA_A}`, sha256: tarASha256 },
        }),
      );

      const fetchedUrls: string[] = [];
      const stubFetch = async (url: string) => {
        fetchedUrls.push(url);
        if (url === `https://codeload.github.com/owner/plugin-fakebank/tar.gz/${SHA_A}`) {
          return tarResponse(tarA);
        }
        if (url === `https://codeload.github.com/owner/plugin-remote/tar.gz/${SHA_B}`) {
          return tarResponse(tarB);
        }
        return new Response("Not found", { status: 404 });
      };

      const found = await generatePlugins({
        pluginsDir,
        envSources: `remote_tool=github:owner/plugin-remote#${SHA_B}@sha256:${tarBSha256}`,
        fetch: stubFetch as unknown as typeof fetch,
      });

      assert.deepEqual(found.map((p: { id: string }) => p.id), ["coffee", "fakebank", "remote_tool", "rentcast"]);
      assert.deepEqual(fetchedUrls, [
        `https://codeload.github.com/owner/plugin-fakebank/tar.gz/${SHA_A}`,
        `https://codeload.github.com/owner/plugin-remote/tar.gz/${SHA_B}`,
      ]);

      const { pluginModules } = (await import(pathToFileURL(path.join(pluginsDir, ".registry.ts")).href)) as {
        pluginModules: PluginModule[];
      };
      const loaded = loadPlugins(pluginModules);
      assert.deepEqual(loaded.errors, []);
      assert.deepEqual(loaded.plugins.map((p) => p.id), ["coffee", "fakebank", "remote_tool", "rentcast"]);
      assert.ok(loaded.plugins.some((p) => p.tools.some((t) => t.name === "x_coffee_habit")));
      assert.ok(loaded.plugins.some((p) => p.tools.some((t) => t.name === "x_rentcast_property")));
      assert.ok(loaded.plugins.some((p) => p.tools.some((t) => t.name === "x_remote_tool_ping")));
      assert.ok(loaded.plugins.some((p) => p.providers.includes("fakebank")));
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("does not touch fetch when there are no remote sources", async () => {
    const { base, repoDir, pluginsDir } = makeWorkspace();
    try {
      const localExtDir = path.join(base, "local-one");
      mkdirSync(localExtDir, { recursive: true });
      writeFileSync(path.join(localExtDir, "index.js"), "export default { id: 'one', version: '1', apiVersion: 1 };\n");
      writeFileSync(path.join(repoDir, "plugins.local.json"), JSON.stringify({ one: "../local-one" }));

      let fetchCalled = false;
      await generatePlugins({
        pluginsDir,
        envSources: "",
        fetch: (async () => {
          fetchCalled = true;
          throw new Error("fetch should not be called");
        }) as unknown as typeof fetch,
      });
      assert.equal(fetchCalled, false);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("unpinned refs (branch name, tag, short sha, uppercase sha, missing sha) are rejected", async () => {
    const { base, repoDir, pluginsDir } = makeWorkspace();
    try {
      const neverFetch = (async () => {
        throw new Error("fetch should not be called for unpinned refs");
      }) as unknown as typeof fetch;

      const badRefs = [
        "github:owner/repo#main",
        "github:owner/repo#v1.2.3",
        "github:owner/repo#0123456",
        `github:owner/repo#${SHA_A.toUpperCase()}`,
        "github:owner/repo",
      ];

      for (const bad of badRefs) {
        writeFileSync(path.join(repoDir, "plugins.local.json"), JSON.stringify({ my_plugin: bad }));
        await assert.rejects(
          () => generatePlugins({ pluginsDir, envSources: "", fetch: neverFetch }),
          (err: Error) => {
            assert.match(err.message, /my_plugin/);
            assert.match(err.message, /40-character|pinned/);
            return true;
          },
        );
      }

      rmSync(path.join(repoDir, "plugins.local.json"), { force: true });
      await assert.rejects(
        () => generatePlugins({ pluginsDir, envSources: "env_plug=github:owner/repo#v1.0.0", fetch: neverFetch }),
        (err: Error) => {
          assert.match(err.message, /env_plug/);
          assert.match(err.message, /40-character|pinned/);
          return true;
        },
      );
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("sha256 mismatch fails generation and leaves no cache entry", async () => {
    const { base, repoDir, pluginsDir } = makeWorkspace();
    try {
      const tar = buildTarGz([
        { name: `repo-${SHA_A}/index.js`, type: "0", content: "export default { id: 'p', version: '1', apiVersion: 1 };\n" },
      ]);
      const wrongHash = "0".repeat(64);
      writeFileSync(
        path.join(repoDir, "plugins.local.json"),
        JSON.stringify({ myplug: { ref: `github:owner/repo#${SHA_A}`, sha256: wrongHash } }),
      );

      await assert.rejects(
        () =>
          generatePlugins({
            pluginsDir,
            envSources: "",
            fetch: (async () => tarResponse(tar)) as unknown as typeof fetch,
          }),
        (err: Error) => {
          assert.match(err.message, /myplug/);
          assert.match(err.message, /sha256 mismatch/);
          return true;
        },
      );

      const vendorDir = path.join(pluginsDir, ".vendor");
      assert.equal(existsSync(path.join(vendorDir, `myplug-${SHA_A}`)), false);
      assert.equal(existsSync(vendorDir) ? readdirSync(vendorDir).length : 0, 0);

      // Also check OB_PLUGIN_SOURCES @sha256 mismatch
      rmSync(path.join(repoDir, "plugins.local.json"), { force: true });
      await assert.rejects(
        () =>
          generatePlugins({
            pluginsDir,
            envSources: `envplug=github:owner/repo#${SHA_A}@sha256:${wrongHash}`,
            fetch: (async () => tarResponse(tar)) as unknown as typeof fetch,
          }),
        /sha256 mismatch/,
      );
      assert.equal(existsSync(path.join(vendorDir, `envplug-${SHA_A}`)), false);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("duplicate ids across sources are rejected", async () => {
    const { base, repoDir, pluginsDir } = makeWorkspace();
    try {
      const extA = path.join(base, "ext-a");
      const extB = path.join(base, "ext-b");
      mkdirSync(path.join(pluginsDir, "dup"), { recursive: true });
      writeFileSync(path.join(pluginsDir, "dup/index.js"), "export default { id: 'dup', version: '1', apiVersion: 1 };\n");
      mkdirSync(extA, { recursive: true });
      writeFileSync(path.join(extA, "index.js"), "export default { id: 'dup', version: '1', apiVersion: 1 };\n");
      mkdirSync(extB, { recursive: true });
      writeFileSync(path.join(extB, "index.js"), "export default { id: 'other', version: '1', apiVersion: 1 };\n");

      // plugins/ vs plugins.local.json
      writeFileSync(path.join(repoDir, "plugins.local.json"), JSON.stringify({ dup: "../ext-a" }));
      await assert.rejects(
        () => generatePlugins({ pluginsDir, envSources: "" }),
        /Duplicate plugin id "dup"/,
      );

      // plugins/ vs OB_PLUGIN_SOURCES
      rmSync(path.join(repoDir, "plugins.local.json"), { force: true });
      await assert.rejects(
        () => generatePlugins({ pluginsDir, envSources: `dup=github:owner/repo#${SHA_A}` }),
        /Duplicate plugin id "dup"/,
      );

      // plugins.local.json vs OB_PLUGIN_SOURCES
      writeFileSync(path.join(repoDir, "plugins.local.json"), JSON.stringify({ other: "../ext-b" }));
      await assert.rejects(
        () => generatePlugins({ pluginsDir, envSources: `other=github:owner/repo#${SHA_A}` }),
        /Duplicate plugin id "other"/,
      );

      // duplicate within OB_PLUGIN_SOURCES
      rmSync(path.join(repoDir, "plugins.local.json"), { force: true });
      await assert.rejects(
        () => generatePlugins({ pluginsDir, envSources: `x=github:owner/a#${SHA_A},x=github:owner/b#${SHA_B}` }),
        /Duplicate plugin id "x"/,
      );
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("generated registry is identical across two runs and second run hits cache without calling fetch", async () => {
    const { base, repoDir, pluginsDir } = makeWorkspace();
    try {
      const localDir = path.join(base, "local-plug");
      mkdirSync(localDir, { recursive: true });
      writeFileSync(path.join(localDir, "index.ts"), "export default { id: 'local_p', version: '1', apiVersion: 1 };\n");
      mkdirSync(path.join(pluginsDir, "folder_p"), { recursive: true });
      writeFileSync(path.join(pluginsDir, "folder_p/index.js"), "export default { id: 'folder_p', version: '1', apiVersion: 1 };\n");
      writeFileSync(path.join(repoDir, "plugins.local.json"), JSON.stringify({ local_p: "../local-plug" }));

      const tar = buildTarGz([
        { name: `repo-${SHA_A}/index.js`, type: "0", content: "export default { id: 'remote_p', version: '1', apiVersion: 1 };\n" },
      ]);
      let fetchCalls = 0;
      const stubFetch = async () => {
        fetchCalls++;
        return tarResponse(tar);
      };
      const envSources = `remote_p=github:owner/repo#${SHA_A}`;

      await generatePlugins({ pluginsDir, envSources, fetch: stubFetch as unknown as typeof fetch });
      const firstRegistry = readFileSync(path.join(pluginsDir, ".registry.ts"), "utf8");
      assert.equal(fetchCalls, 1);

      // Second run must produce byte-identical output and not invoke fetch
      await generatePlugins({ pluginsDir, envSources, fetch: stubFetch as unknown as typeof fetch });
      const secondRegistry = readFileSync(path.join(pluginsDir, ".registry.ts"), "utf8");
      assert.equal(fetchCalls, 1);
      assert.equal(secondRegistry, firstRegistry);

      // Relative imports only (no temp/machine absolute path in registry)
      assert.doesNotMatch(firstRegistry, new RegExp(base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
      assert.match(firstRegistry, /"\.\/folder_p\/index\.js"/);
      assert.match(firstRegistry, /"\.\.\/\.\.\/local-plug\/index"/);
      assert.match(firstRegistry, new RegExp(`"\\./\\.vendor/remote_p-${SHA_A}/index\\.js"`));
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("malicious tarballs (../ traversal, absolute path, symlink, hardlink, PAX traversal) are rejected with nothing written outside vendorDir", async () => {
    const { base, pluginsDir } = makeWorkspace();
    const escapeSentinel = path.join(base, "escape.txt");
    const absTarget = path.join(base, "abs-evil.js");
    try {
      const cases: { label: string; tar: Buffer; pattern: RegExp }[] = [
        {
          label: "dot-dot traversal",
          tar: buildTarGz([
            { name: `repo-${SHA_A}/index.js`, type: "0", content: "export default {};\n" },
            { name: `repo-${SHA_A}/../../escape.txt`, type: "0", content: "pwned" },
          ]),
          pattern: /\.\./,
        },
        {
          label: "leading dot-dot traversal",
          tar: buildTarGz([{ name: "../escape.txt", type: "0", content: "pwned" }]),
          pattern: /\.\./,
        },
        {
          label: "absolute path",
          tar: buildTarGz([{ name: absTarget, type: "0", content: "pwned" }]),
          pattern: /absolute path/,
        },
        {
          label: "symlink",
          tar: buildTarGz([
            { name: `repo-${SHA_A}/index.js`, type: "0", content: "export default {};\n" },
            { name: `repo-${SHA_A}/link`, type: "2", linkname: "/etc/passwd" },
          ]),
          pattern: /disallowed tar entry type/,
        },
        {
          label: "hardlink",
          tar: buildTarGz([
            { name: `repo-${SHA_A}/index.js`, type: "0", content: "export default {};\n" },
            { name: `repo-${SHA_A}/hard`, type: "1", linkname: "/etc/passwd" },
          ]),
          pattern: /disallowed tar entry type/,
        },
        {
          label: "PAX path traversal",
          tar: buildTarGz([
            { name: "pax", type: "x", content: paxRecord("path", `repo-${SHA_A}/../../escape.txt`) },
            { name: `repo-${SHA_A}/safe.js`, type: "0", content: "pwned" },
          ]),
          pattern: /\.\./,
        },
      ];

      for (const c of cases) {
        await assert.rejects(
          () =>
            generatePlugins({
              pluginsDir,
              envSources: `evil=github:owner/repo#${SHA_A}`,
              fetch: (async () => tarResponse(c.tar)) as unknown as typeof fetch,
            }),
          c.pattern,
          c.label,
        );
        assert.equal(existsSync(escapeSentinel), false, `${c.label} did not write escape.txt`);
        assert.equal(existsSync(absTarget), false, `${c.label} did not write abs-evil.js`);
        const vendorDir = path.join(pluginsDir, ".vendor");
        assert.equal(existsSync(path.join(vendorDir, `evil-${SHA_A}`)), false, `${c.label} left no cache entry`);
        assert.equal(existsSync(vendorDir) ? readdirSync(vendorDir).length : 0, 0, `${c.label} left no temp dirs`);
      }
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("gitignore lists plugins.local.json and plugins/.vendor/ and CLI exits non-zero with one line on error", () => {
    const gitignore = readFileSync(path.join(root, ".gitignore"), "utf8");
    assert.match(gitignore, /^plugins\.local\.json$/m);
    assert.match(gitignore, /^plugins\/\.vendor\/$/m);
    assert.match(gitignore, /^plugins\/\.registry\.ts$/m);

    const res = spawnSync(process.execPath, ["scripts/gen-plugins.mjs"], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, OB_PLUGIN_SOURCES: "bad_ref=github:owner/repo#main" },
    });
    assert.notEqual(res.status, 0);
    const lines = res.stderr.trim().split("\n").filter(Boolean);
    assert.equal(lines.length, 1);
    assert.match(lines[0], /bad_ref/);
  });

  test("bounded download aborts oversized stream, enforces cap on stream-less arrayBuffer fallback, and passes fetch timeout signal", async () => {
    assert.equal(MAX_TARBALL_BYTES, 50 * 1024 * 1024);
    assert.equal(FETCH_TIMEOUT_MS, 60_000);
    assert.equal(MAX_EXTRACTED_BYTES, 200 * 1024 * 1024);
    assert.equal(MAX_TAR_ENTRIES, 10_000);

    const { base, pluginsDir } = makeWorkspace();
    const assertSingleLineNamedError = (err: Error, id: string) => {
      assert.equal(err.message.includes("\n"), false);
      assert.match(err.message, new RegExp(`"${id}".*OB_PLUGIN_SOURCES:${id}`));
      return true;
    };

    try {
      // 1. Streaming response exceeding maxDownloadBytes aborts and cancels stream
      let pulled = 0;
      let cancelled = false;
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          pulled++;
          if (pulled <= 20) {
            controller.enqueue(new Uint8Array(150));
          } else {
            controller.close();
          }
        },
        cancel() {
          cancelled = true;
        },
      });
      await assert.rejects(
        () =>
          generatePlugins({
            pluginsDir,
            envSources: `big_stream=github:owner/repo#${SHA_A}`,
            maxDownloadBytes: 250,
            fetch: (async () => new Response(stream, { status: 200 })) as unknown as typeof fetch,
          }),
        (err: Error) => assertSingleLineNamedError(err, "big_stream") && /max download size/.test(err.message),
      );
      assert.equal(cancelled, true);
      assert.ok(pulled < 10);

      // 2. Fake response without stream falls back to arrayBuffer() and checks length
      const smallTar = buildTarGz([
        { name: `repo-${SHA_A}/index.js`, type: "0", content: "export default { id: 'no_stream', version: '1', apiVersion: 1 };\n" },
      ]);
      const fakeOkFetch = async () => ({
        ok: true,
        status: 200,
        redirected: false,
        url: "",
        arrayBuffer: async () => smallTar.buffer.slice(smallTar.byteOffset, smallTar.byteOffset + smallTar.byteLength),
      });
      const okFound = await generatePlugins({
        pluginsDir,
        envSources: `no_stream=github:owner/repo#${SHA_A}`,
        fetch: fakeOkFetch as unknown as typeof fetch,
      });
      assert.equal(okFound[0].id, "no_stream");

      await assert.rejects(
        () =>
          generatePlugins({
            pluginsDir,
            envSources: `no_stream_big=github:owner/repo#${SHA_A}`,
            maxDownloadBytes: smallTar.byteLength - 1,
            fetch: fakeOkFetch as unknown as typeof fetch,
          }),
        (err: Error) => assertSingleLineNamedError(err, "no_stream_big") && /max download size/.test(err.message),
      );

      // 3. Fetch timeout aborts the signal passed to fetch
      let seenSignal: AbortSignal | undefined;
      const slowFetch = (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          seenSignal = init?.signal ?? undefined;
          init?.signal?.addEventListener("abort", () => reject(init.signal!.reason), { once: true });
        });
      await assert.rejects(
        () =>
          generatePlugins({
            pluginsDir,
            envSources: `timed_out=github:owner/repo#${SHA_A}`,
            fetchTimeoutMs: 25,
            fetch: slowFetch as unknown as typeof fetch,
          }),
        (err: Error) => assertSingleLineNamedError(err, "timed_out") && /failed to fetch/.test(err.message),
      );
      assert.ok(seenSignal instanceof AbortSignal);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("bounded decompression enforces gunzip maxOutputLength, tar entry count, and total extracted bytes", async () => {
    const { base, pluginsDir } = makeWorkspace();
    const assertSingleLineNamedError = (err: Error, id: string) => {
      assert.equal(err.message.includes("\n"), false);
      assert.match(err.message, new RegExp(`"${id}".*OB_PLUGIN_SOURCES:${id}`));
      return true;
    };

    try {
      // 1. gunzipSync { maxOutputLength } rejects oversized decompressed non-tar payload before tar header parsing
      const gzBomb = gzipSync(Buffer.alloc(2048, 0x41));
      await assert.rejects(
        () =>
          generatePlugins({
            pluginsDir,
            envSources: `gz_bomb=github:owner/repo#${SHA_A}`,
            maxOutputLength: 512,
            fetch: (async () => tarResponse(gzBomb)) as unknown as typeof fetch,
          }),
        (err: Error) => assertSingleLineNamedError(err, "gz_bomb") && /failed to gunzip tarball/.test(err.message),
      );

      // 2. extractTarGz caps number of entries
      const manyEntries = buildTarGz([
        { name: `repo-${SHA_A}/index.js`, type: "0", content: "export default {};\n" },
        { name: `repo-${SHA_A}/a.txt`, type: "0", content: "a" },
        { name: `repo-${SHA_A}/b.txt`, type: "0", content: "b" },
        { name: `repo-${SHA_A}/c.txt`, type: "0", content: "c" },
      ]);
      await assert.rejects(
        () =>
          generatePlugins({
            pluginsDir,
            envSources: `many_entries=github:owner/repo#${SHA_A}`,
            maxTarEntries: 3,
            fetch: (async () => tarResponse(manyEntries)) as unknown as typeof fetch,
          }),
        (err: Error) => assertSingleLineNamedError(err, "many_entries") && /max entry limit/.test(err.message),
      );

      // 3. extractTarGz caps total extracted bytes
      const bigBodyTar = buildTarGz([
        { name: `repo-${SHA_A}/index.js`, type: "0", content: `export default "${"x".repeat(700)}";\n` },
      ]);
      await assert.rejects(
        () =>
          generatePlugins({
            pluginsDir,
            envSources: `big_extract=github:owner/repo#${SHA_A}`,
            maxExtractedBytes: 512,
            fetch: (async () => tarResponse(bigBodyTar)) as unknown as typeof fetch,
          }),
        (err: Error) => assertSingleLineNamedError(err, "big_extract") && /max extracted size/.test(err.message),
      );
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("rejects redirects: passes redirect=error and refuses res.redirected or foreign res.url origin", async () => {
    const { base, pluginsDir } = makeWorkspace();
    try {
      const validTar = buildTarGz([
        { name: `repo-${SHA_A}/index.js`, type: "0", content: "export default { id: 'ok_origin', version: '1', apiVersion: 1 };\n" },
      ]);
      const seenOpts: (RequestInit | undefined)[] = [];

      // 1. res.redirected === true
      await assert.rejects(
        () =>
          generatePlugins({
            pluginsDir,
            envSources: `redir_flag=github:owner/repo#${SHA_A}`,
            fetch: (async (_url: string, init?: RequestInit) => {
              seenOpts.push(init);
              return {
                ok: true,
                status: 200,
                redirected: true,
                url: `https://codeload.github.com/owner/repo/tar.gz/${SHA_A}`,
                arrayBuffer: async () => validTar,
              };
            }) as unknown as typeof fetch,
          }),
        (err: Error) => {
          assert.equal(err.message.includes("\n"), false);
          assert.match(err.message, /"redir_flag".*OB_PLUGIN_SOURCES:redir_flag/);
          assert.match(err.message, /redirect/);
          return true;
        },
      );
      assert.equal(seenOpts[0]?.redirect, "error");
      assert.ok(seenOpts[0]?.signal instanceof AbortSignal);

      // 2. res.url set to non-codeload.github.com origin
      await assert.rejects(
        () =>
          generatePlugins({
            pluginsDir,
            envSources: `bad_origin=github:owner/repo#${SHA_A}`,
            fetch: (async () => ({
              ok: true,
              status: 200,
              redirected: false,
              url: "https://evil.example.com/tar.gz",
              arrayBuffer: async () => validTar,
            })) as unknown as typeof fetch,
          }),
        (err: Error) => {
          assert.equal(err.message.includes("\n"), false);
          assert.match(err.message, /"bad_origin".*OB_PLUGIN_SOURCES:bad_origin/);
          assert.match(err.message, /origin/);
          return true;
        },
      );

      // 3. res.url with exact https://codeload.github.com origin succeeds
      const found = await generatePlugins({
        pluginsDir,
        envSources: `ok_origin=github:owner/repo#${SHA_A}`,
        fetch: (async () => ({
          ok: true,
          status: 200,
          redirected: false,
          url: `https://codeload.github.com/owner/repo/tar.gz/${SHA_A}`,
          arrayBuffer: async () => validTar,
        })) as unknown as typeof fetch,
      });
      assert.equal(found[0].id, "ok_origin");
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("rejects tarball where index.ts is a directory instead of a regular file", async () => {
    const { base, pluginsDir } = makeWorkspace();
    try {
      const dirIndexTar = buildTarGz([
        { name: `repo-${SHA_A}/index.ts/`, type: "5" },
      ]);
      await assert.rejects(
        () =>
          generatePlugins({
            pluginsDir,
            envSources: `dir_entry=github:owner/repo#${SHA_A}`,
            fetch: (async () => tarResponse(dirIndexTar)) as unknown as typeof fetch,
          }),
        (err: Error) => {
          assert.match(err.message, /"dir_entry".*OB_PLUGIN_SOURCES:dir_entry/);
          assert.match(err.message, /has no index\.ts or index\.js/);
          return true;
        },
      );

      // If index.ts/ is a directory alongside a regular index.js file, index.js wins
      const dirPlusJsTar = buildTarGz([
        { name: `repo-${SHA_A}/index.ts/`, type: "5" },
        { name: `repo-${SHA_A}/index.js`, type: "0", content: "export default { id: 'dir_plus_js', version: '1', apiVersion: 1 };\n" },
      ]);
      const found = await generatePlugins({
        pluginsDir,
        envSources: `dir_plus_js=github:owner/repo#${SHA_A}`,
        fetch: (async () => tarResponse(dirPlusJsTar)) as unknown as typeof fetch,
      });
      assert.equal(found[0].file.endsWith("index.js"), true);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("PAX tidy-up: resets pax state after g header, validates size and length digits, rejects trailing bytes, and prefixes errors", async () => {
    const { base, pluginsDir } = makeWorkspace();
    try {
      // 1. Pending pax state from 'x' must be reset by a subsequent 'g' header
      const leakAcrossGTar = buildTarGz([
        { name: "pax_x", type: "x", content: paxRecord("path", `repo-${SHA_A}/index.js`) },
        { name: "pax_global_header", type: "g", content: `52 comment=${SHA_A}\n` },
        { name: `repo-${SHA_A}/other.js`, type: "0", content: "export default {};\n" },
      ]);
      await assert.rejects(
        () =>
          generatePlugins({
            pluginsDir,
            envSources: `pax_g=github:owner/repo#${SHA_A}`,
            fetch: (async () => tarResponse(leakAcrossGTar)) as unknown as typeof fetch,
          }),
        /has no index\.ts or index\.js/,
      );

      // 2. Non-decimal integer PAX size= records (including hex/empty/negative) are rejected with id + source prefix
      const badPaxCases: { label: string; paxBytes: Buffer; payload?: string }[] = [
        { label: "hex size", paxBytes: paxRecord("size", "0x10"), payload: "0123456789abcdef" },
        { label: "empty size", paxBytes: paxRecord("size", ""), payload: "" },
        { label: "negative size", paxBytes: paxRecord("size", "-1"), payload: "" },
        // Number() accepts these length prefixes (31 and 10) and each record is otherwise well formed, so only the digit check rejects them.
        { label: "hex length prefix", paxBytes: Buffer.from(`0x1f comment=${"c".repeat(17)}\n`, "utf8"), payload: "export default {};\n" },
        { label: "exponent length prefix", paxBytes: Buffer.from("1e1 a=bcd\n", "utf8"), payload: "export default {};\n" },
        // High-bit bytes b6 b3 read as "63" under ASCII decoding; the record is 63 bytes long.
        {
          label: "high-bit length prefix",
          paxBytes: Buffer.concat([Buffer.from([0xb6, 0xb3]), Buffer.from(` path=repo-${SHA_A}/index.js\n`, "utf8")]),
          payload: "export default {};\n",
        },
        // Length is correct (12) but the record ends in "X", not "\n".
        { label: "record without trailing newline", paxBytes: Buffer.from("12 a=bcdefgX", "utf8"), payload: "export default {};\n" },
        {
          label: "trailing bytes after record",
          paxBytes: Buffer.concat([paxRecord("path", `repo-${SHA_A}/index.js`), Buffer.from("junk", "utf8")]),
          payload: "export default {};\n",
        },
      ];

      assert.equal(badPaxCases.find((c) => c.label === "hex length prefix")!.paxBytes.length, 31);
      assert.equal(badPaxCases.find((c) => c.label === "exponent length prefix")!.paxBytes.length, 10);
      assert.equal(badPaxCases.find((c) => c.label === "high-bit length prefix")!.paxBytes.length, 63);
      assert.equal(badPaxCases.find((c) => c.label === "record without trailing newline")!.paxBytes.length, 12);

      for (const c of badPaxCases) {
        const tar = buildTarGz([
          { name: "pax_x", type: "x", content: c.paxBytes },
          { name: `repo-${SHA_A}/index.js`, type: "0", content: c.payload ?? "" },
        ]);
        await assert.rejects(
          () =>
            generatePlugins({
              pluginsDir,
              envSources: `pax_bad=github:owner/repo#${SHA_A}`,
              fetch: (async () => tarResponse(tar)) as unknown as typeof fetch,
            }),
          (err: Error) => {
            assert.equal(err.message.includes("\n"), false, c.label);
            assert.match(err.message, /"pax_bad".*OB_PLUGIN_SOURCES:pax_bad/, c.label);
            assert.match(err.message, /PAX/, c.label);
            return true;
          },
          c.label,
        );
      }
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("rejects tarballs with duplicate entries after lower-casing and NFC normalisation", async () => {
    const { base, pluginsDir } = makeWorkspace();
    try {
      const caseDupTar = buildTarGz([
        { name: `repo-${SHA_A}/index.js`, type: "0", content: "export default {};\n" },
        { name: `repo-${SHA_A}/INDEX.JS`, type: "0", content: "export default {};\n" },
      ]);
      await assert.rejects(
        () =>
          generatePlugins({
            pluginsDir,
            envSources: `dup_case=github:owner/repo#${SHA_A}`,
            fetch: (async () => tarResponse(caseDupTar)) as unknown as typeof fetch,
          }),
        (err: Error) => {
          assert.equal(err.message.includes("\n"), false);
          assert.match(err.message, /"dup_case".*OB_PLUGIN_SOURCES:dup_case/);
          assert.match(err.message, /duplicate tar entry/);
          return true;
        },
      );

      const nfcNfdDupTar = buildTarGz([
        { name: `repo-${SHA_A}/index.js`, type: "0", content: "export default {};\n" },
        { name: `repo-${SHA_A}/caf\u00e9.js`, type: "0", content: "export const a = 1;\n" },
        { name: `repo-${SHA_A}/Cafe\u0301.js`, type: "0", content: "export const a = 2;\n" },
      ]);
      await assert.rejects(
        () =>
          generatePlugins({
            pluginsDir,
            envSources: `dup_nfc=github:owner/repo#${SHA_A}`,
            fetch: (async () => tarResponse(nfcNfdDupTar)) as unknown as typeof fetch,
          }),
        (err: Error) => {
          assert.equal(err.message.includes("\n"), false);
          assert.match(err.message, /"dup_nfc".*OB_PLUGIN_SOURCES:dup_nfc/);
          assert.match(err.message, /duplicate tar entry/);
          return true;
        },
      );

      // Full case folding: long s (U+017F) vs s, and final sigma (U+03C2) vs medial sigma (U+03C3).
      for (const [label, a, b] of [
        ["long_s", "s.js", "\u017f.js"],
        ["sigma", "a\u03c3.js", "a\u03c2.js"],
      ]) {
        const foldTar = buildTarGz([
          { name: `repo-${SHA_A}/index.js`, type: "0", content: "export default {};\n" },
          { name: `repo-${SHA_A}/${a}`, type: "0", content: "export const a = 1;\n" },
          { name: `repo-${SHA_A}/${b}`, type: "0", content: "export const a = 2;\n" },
        ]);
        await assert.rejects(
          () =>
            generatePlugins({
              pluginsDir,
              envSources: `dup_${label}=github:owner/repo#${SHA_A}`,
              fetch: (async () => tarResponse(foldTar)) as unknown as typeof fetch,
            }),
          /duplicate tar entry/,
          label,
        );
      }
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("error messages that echo tarball paths or PAX values stay on one line", async () => {
    const { base, pluginsDir } = makeWorkspace();
    try {
      const cases: { label: string; tar: Buffer; re: RegExp }[] = [
        {
          label: "duplicate pax paths with newline",
          tar: buildTarGz([
            { name: `repo-${SHA_A}/index.js`, type: "0", content: "export default {};\n" },
            { name: "pax_x", type: "x", content: paxRecord("path", `repo-${SHA_A}/a\nb.js`) },
            { name: `repo-${SHA_A}/q`, type: "0", content: "1" },
            { name: "pax_x", type: "x", content: paxRecord("path", `repo-${SHA_A}/A\nB.js`) },
            { name: `repo-${SHA_A}/q2`, type: "0", content: "2" },
          ]),
          re: /duplicate tar entry/,
        },
        {
          label: "pax path with newline outside top-level dir",
          tar: buildTarGz([
            { name: `repo-${SHA_A}/index.js`, type: "0", content: "export default {};\n" },
            { name: "pax_x", type: "x", content: paxRecord("path", "other\ntop/x.js") },
            { name: `repo-${SHA_A}/q`, type: "0", content: "1" },
          ]),
          re: /top-level directory/,
        },
        {
          label: "pax size with newline",
          tar: buildTarGz([
            { name: "pax_x", type: "x", content: paxRecord("size", "1\n2") },
            { name: `repo-${SHA_A}/index.js`, type: "0", content: "export default {};\n" },
          ]),
          re: /malformed PAX size/,
        },
      ];
      for (const c of cases) {
        await assert.rejects(
          () =>
            generatePlugins({
              pluginsDir,
              envSources: `one_line=github:owner/repo#${SHA_A}`,
              fetch: (async () => tarResponse(c.tar)) as unknown as typeof fetch,
            }),
          (err: Error) => {
            assert.match(err.message, c.re, c.label);
            assert.equal(/[\r\n\u0085\u2028\u2029]/.test(err.message), false, c.label);
            return true;
          },
          c.label,
        );
      }
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("local plugin folder whose index file is a symlink is rejected", async () => {
    const { base, repoDir, pluginsDir } = makeWorkspace();
    try {
      const realFile = path.join(base, "elsewhere.js");
      writeFileSync(realFile, "export default {};\n");
      const localDir = path.join(base, "linked_plugin");
      mkdirSync(localDir);
      symlinkSync(realFile, path.join(localDir, "index.js"));
      writeFileSync(path.join(repoDir, "plugins.local.json"), JSON.stringify({ linked: localDir }));
      await assert.rejects(() => generatePlugins({ pluginsDir, envSources: "" }), /"linked".*has no index\.ts or index\.js/);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("an already-aborted signal cancels a stalled body read", async () => {
    const { base, pluginsDir } = makeWorkspace();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      let cancelled = false;
      // Ignores the signal for the request itself, waits for the timeout to fire, then returns a body that never yields.
      const lateFetch = async (_url: string, init?: RequestInit) => {
        const signal = init!.signal!;
        if (!signal.aborted) await new Promise((r) => signal.addEventListener("abort", r, { once: true }));
        const stream = new ReadableStream<Uint8Array>({
          pull: () => new Promise<void>(() => {}),
          cancel() {
            cancelled = true;
          },
        });
        return new Response(stream, { status: 200 });
      };
      const run = generatePlugins({
        pluginsDir,
        envSources: `stalled=github:owner/repo#${SHA_A}`,
        fetchTimeoutMs: 5,
        fetch: lateFetch as unknown as typeof fetch,
      });
      const hung = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("generatePlugins hung on a stalled body after the timeout fired")), 2000);
      });
      await assert.rejects(
        () => Promise.race([run, hung]),
        (err: Error) => {
          assert.match(err.message, /"stalled".*OB_PLUGIN_SOURCES:stalled.*failed to fetch/);
          assert.equal(err.message.includes("\n"), false);
          return true;
        },
      );
      assert.equal(cancelled, true);
    } finally {
      clearTimeout(timer);
      rmSync(base, { recursive: true, force: true });
    }
  });

  test("the fetch timeout keeps the event loop alive while a fetch only settles on abort", () => {
    // In a bare process, a fetch that waits on nothing but the abort signal must still time out and reject.
    // With an unref'd timer (AbortSignal.timeout) node exits first: exit code 13 (unsettled top-level await), no output.
    const { base, pluginsDir } = makeWorkspace();
    try {
      const script = `
        const { generatePlugins } = await import(${JSON.stringify(pathToFileURL(path.join(root, "scripts/gen-plugins.mjs")).href)});
        const pendingFetch = (_url, init) =>
          new Promise((_resolve, reject) => {
            init.signal.addEventListener("abort", () => reject(init.signal.reason), { once: true });
          });
        try {
          await generatePlugins({
            pluginsDir: ${JSON.stringify(pluginsDir)},
            envSources: "pending=github:owner/repo#${SHA_A}",
            fetchTimeoutMs: 25,
            fetch: pendingFetch,
          });
          console.log("RESOLVED");
        } catch (e) {
          console.log("REJECTED " + e.message);
        }
      `;
      const res = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
        cwd: base,
        encoding: "utf8",
        timeout: 10_000,
      });
      assert.equal(res.status, 0, `child exited with ${res.status}; stdout=${res.stdout} stderr=${res.stderr}`);
      assert.match(res.stdout, /^REJECTED Plugin "pending".*OB_PLUGIN_SOURCES:pending.*failed to fetch .*timeout/m);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});
