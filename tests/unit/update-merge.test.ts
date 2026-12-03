import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";

const ROOT = path.resolve(import.meta.dirname, "../..");
const WORKFLOW_PATH = path.join(ROOT, ".github/workflows/update.yml");
const SCRIPT_PATH = path.join(ROOT, "scripts/update-upstream.sh");

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function initGitUser(cwd: string): void {
  git(cwd, ["config", "user.name", "Test User"]);
  git(cwd, ["config", "user.email", "test@example.com"]);
}

function writeAndCommit(cwd: string, relPath: string, content: string, message: string): string {
  const fullPath = path.join(cwd, relPath);
  mkdirSync(path.dirname(fullPath), { recursive: true });
  writeFileSync(fullPath, content, "utf8");
  git(cwd, ["add", relPath]);
  git(cwd, ["commit", "-m", message]);
  return git(cwd, ["rev-parse", "HEAD"]);
}

interface RepoFixture {
  root: string;
  upstreamBare: string;
  upstreamWork: string;
  originBare: string;
  userWork: string;
  summaryFile: string;
}

function createFixture(): RepoFixture {
  const root = mkdtempSync(path.join(tmpdir(), "ob-update-test-"));
  const upstreamBare = path.join(root, "upstream.git");
  const upstreamWork = path.join(root, "upstream-work");
  const originBare = path.join(root, "origin.git");
  const userWork = path.join(root, "user-work");
  const summaryFile = path.join(root, "step-summary.md");

  git(root, ["init", "--bare", "--initial-branch=release", upstreamBare]);
  git(root, ["clone", upstreamBare, upstreamWork]);
  initGitUser(upstreamWork);
  git(upstreamWork, ["checkout", "-B", "release"]);
  writeAndCommit(upstreamWork, "wrangler.jsonc", '{\n  "name": "openbursar",\n  "compatibility_date": "2026-01-01"\n}\n', "Initial upstream commit");
  git(upstreamWork, ["push", "-u", "origin", "release"]);

  // Simulate Cloudflare Deploy-button independent clone into user's origin
  git(root, ["init", "--bare", "--initial-branch=main", originBare]);
  git(upstreamWork, ["push", originBare, "release:refs/heads/main"]);

  git(root, ["clone", originBare, userWork]);
  initGitUser(userWork);
  git(userWork, ["checkout", "main"]);

  return { root, upstreamBare, upstreamWork, originBare, userWork, summaryFile };
}

function runUpdater(
  fixture: Pick<RepoFixture, "upstreamBare" | "userWork" | "summaryFile">,
  extraEnv: Record<string, string | undefined> = {},
  args: string[] = []
) {
  const env: NodeJS.ProcessEnv = { ...process.env };
  // Run with a controlled environment: CI exports GITHUB_* and workflow vars that
  // would send the script down its GitHub Actions paths. Tests opt in via extraEnv.
  for (const key of Object.keys(env)) {
    if (key.startsWith("GITHUB_") || key.startsWith("RUNNER_") || key === "CI" || key === "REF_TYPE" || key === "HAS_UPDATE_TOKEN" || key === "UPDATE_TOKEN") {
      delete env[key];
    }
  }
  Object.assign(env, {
    UPSTREAM_URL: fixture.upstreamBare,
    UPSTREAM_REF: "release",
    TARGET_BRANCH: "main",
    STEP_SUMMARY: fixture.summaryFile,
  });
  for (const [key, value] of Object.entries(extraEnv)) {
    if (value === undefined) {
      delete env[key];
    } else {
      env[key] = value;
    }
  }
  const res = spawnSync("bash", [SCRIPT_PATH, ...args], {
    cwd: fixture.userWork,
    encoding: "utf8",
    env,
  });
  const summary = existsSync(fixture.summaryFile) ? readFileSync(fixture.summaryFile, "utf8") : "";
  return { status: res.status ?? 1, stdout: res.stdout, stderr: res.stderr, summary };
}

interface OrphanDeployFixture extends RepoFixture {
  upstreamV1: string;
  origHead: string;
}

function createOrphanDeployFixture(
  options: {
    authorName?: string;
    authorEmail?: string;
    message?: string;
    extraRootFiles?: Record<string, string>;
    omitPackageJson?: boolean;
  } = {}
): OrphanDeployFixture {
  const root = mkdtempSync(path.join(tmpdir(), "ob-orphan-test-"));
  const upstreamBare = path.join(root, "upstream.git");
  const upstreamWork = path.join(root, "upstream-work");
  const originBare = path.join(root, "origin.git");
  const userWork = path.join(root, "user-work");
  const summaryFile = path.join(root, "step-summary.md");

  // Upstream repo at v0, then v1 (which deletes stale.txt and adds .github/workflows/update.yml)
  git(root, ["init", "--bare", "--initial-branch=release", upstreamBare]);
  git(root, ["clone", upstreamBare, upstreamWork]);
  initGitUser(upstreamWork);
  git(upstreamWork, ["checkout", "-B", "release"]);
  writeAndCommit(
    upstreamWork,
    "wrangler.jsonc",
    '{\n  "name": "openbursar",\n  "compatibility_date": "2026-01-01",\n  "d1_databases": [\n    { "binding": "DB", "database_id": "PLACEHOLDER_D1_ID" }\n  ],\n  "kv_namespaces": [\n    { "binding": "KV", "id": "PLACEHOLDER_KV_ID" }\n  ]\n}\n',
    "Upstream v0 wrangler"
  );
  writeAndCommit(upstreamWork, "package.json", '{\n  "name": "openbursar",\n  "version": "0.0.0"\n}\n', "Upstream v0 package");
  writeAndCommit(upstreamWork, "src/app.ts", "export const version = 'v0';\n", "Upstream v0 app");
  writeAndCommit(upstreamWork, "stale.txt", "to be removed in v1\n", "Upstream v0 stale");
  writeAndCommit(upstreamWork, "plugins/README.md", "# Plugins\n", "Upstream v0 plugins readme");

  // Upstream v1: updates app, removes stale.txt, adds .github/workflows/update.yml
  writeAndCommit(upstreamWork, "src/app.ts", "export const version = 'v1';\n", "Upstream v1 app");
  git(upstreamWork, ["rm", "stale.txt"]);
  git(upstreamWork, ["commit", "-m", "Upstream v1 remove stale"]);
  writeAndCommit(upstreamWork, ".github/workflows/ci.yml", "name: CI\n", "Upstream v1 ci");
  writeAndCommit(upstreamWork, ".github/workflows/docker.yml", "name: Docker\n", "Upstream v1 docker");
  const upstreamV1 = writeAndCommit(
    upstreamWork,
    ".github/workflows/update.yml",
    "name: Update OpenBursar\n",
    "Upstream v1 workflow"
  );
  git(upstreamWork, ["push", "-u", "origin", "release"]);

  // Simulate Cloudflare Deploy-button orphan repo (no .github/, mutated wrangler.jsonc, single orphan commit)
  git(root, ["init", "--bare", "--initial-branch=main", originBare]);
  git(root, ["clone", originBare, userWork]);
  initGitUser(userWork);
  git(userWork, ["checkout", "--orphan", "main"]);

  const writeFile = (relPath: string, content: string) => {
    const fullPath = path.join(userWork, relPath);
    mkdirSync(path.dirname(fullPath), { recursive: true });
    writeFileSync(fullPath, content, "utf8");
  };
  writeFile(
    "wrangler.jsonc",
    '{\n  "name": "my-deployed-bursar",\n  "compatibility_date": "2026-01-01",\n  "d1_databases": [\n    { "binding": "DB", "database_id": "user-d1-1234" }\n  ],\n  "kv_namespaces": [\n    { "binding": "KV", "id": "user-kv-5678" }\n  ]\n}\n'
  );
  if (!options.omitPackageJson) {
    writeFile("package.json", '{\n  "name": "openbursar",\n  "version": "0.0.0"\n}\n');
  }
  for (const [relPath, content] of Object.entries(options.extraRootFiles ?? {})) {
    writeFile(relPath, content);
  }
  writeFile("src/app.ts", "export const version = 'v0';\n");
  writeFile("stale.txt", "to be removed in v1\n");
  writeFile("plugins/README.md", "# Plugins\n");
  git(userWork, ["add", "."]);

  const authorName = options.authorName ?? "cloudflare[bot]";
  const authorEmail = options.authorEmail ?? "cloudflare[bot]@users.noreply.github.com";
  const message = options.message ?? "source repo import";
  execFileSync("git", ["commit", "-m", message], {
    cwd: userWork,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: authorName,
      GIT_AUTHOR_EMAIL: authorEmail,
      GIT_COMMITTER_NAME: authorName,
      GIT_COMMITTER_EMAIL: authorEmail,
    },
  });
  const origHead = git(userWork, ["rev-parse", "HEAD"]);
  git(userWork, ["push", "-u", "origin", "main"]);

  return { root, upstreamBare, upstreamWork, originBare, userWork, summaryFile, upstreamV1, origHead };
}

describe("Update OpenBursar workflow static checks", () => {
  it("contains required workflow settings and avoids unsafe git/interpolation patterns", () => {
    const yml = readFileSync(WORKFLOW_PATH, "utf8");

    assert.match(yml, /^name:\s*Update OpenBursar$/m);
    assert.match(yml, /^\s*workflow_dispatch:/m);
    assert.match(yml, /^\s*#\s*schedule:\s*\n\s*#\s*-\s*cron:/m);
    assert.match(yml, /^\s*contents:\s*write$/m);
    assert.match(yml, /^\s*cancel-in-progress:\s*false$/m);
    assert.match(yml, /github\.repository\s*==\s*'openbursar\/openbursar'/);
    assert.match(yml, /github\.repository\s*!=\s*'openbursar\/openbursar'/);
    assert.match(yml, /^\s*fetch-depth:\s*0$/m);
    assert.match(yml, /UPSTREAM_URL:\s*https:\/\/github\.com\/openbursar\/openbursar\.git/);
    assert.match(yml, /UPSTREAM_REF:\s*release/);
    assert.match(yml, /REF_TYPE:\s*\$\{\{\s*github\.ref_type\s*\}\}/);
    assert.match(yml, /HAS_UPDATE_TOKEN:\s*\$\{\{\s*secrets\.UPDATE_TOKEN\s*!=\s*''\s*\}\}/);
    assert.match(yml, /scripts\/update-upstream\.sh/);

    assert.doesNotMatch(yml, /--force/);
    assert.doesNotMatch(yml, /git\s+push[^\n]*\s-f(\s|$)/);

    const lines = yml.split("\n");
    let runIndent = -1;
    for (const line of lines) {
      const inlineRun = line.match(/^(\s*)run:\s*(.+)$/);
      if (inlineRun) {
        if (inlineRun[2].trim() === "|") {
          runIndent = inlineRun[1].length;
        } else {
          runIndent = -1;
          assert.doesNotMatch(inlineRun[2], /\$\{\{/);
        }
        continue;
      }
      if (runIndent >= 0) {
        if (line.trim() === "") continue;
        const indent = line.match(/^(\s*)/)?.[1].length ?? 0;
        if (indent <= runIndent) {
          runIndent = -1;
        } else {
          assert.doesNotMatch(line, /\$\{\{/);
        }
      }
    }
  });
});

describe("scripts/update-upstream.sh end-to-end", () => {
  it("fast-forwards when user has no local commits and upstream advances", () => {
    const fixture = createFixture();
    try {
      const newSha = writeAndCommit(fixture.upstreamWork, "CHANGELOG.md", "## v1.1.0\n", "Upstream release v1.1.0");
      git(fixture.upstreamWork, ["push", "origin", "release"]);
      const shortSha = newSha.slice(0, 7);

      const res = runUpdater(fixture);
      assert.equal(res.status, 0, res.stderr);
      assert.match(res.summary, new RegExp(shortSha));
      assert.equal(git(fixture.originBare, ["rev-parse", "main"]), newSha);
      assert.equal(readFileSync(path.join(fixture.userWork, "CHANGELOG.md"), "utf8"), "## v1.1.0\n");
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  it("performs a clean 3-way merge preserving user plugins", () => {
    const fixture = createFixture();
    try {
      writeAndCommit(fixture.userWork, "plugins/coffee/index.js", "export default { name: 'coffee' };\n", "Add coffee plugin");
      git(fixture.userWork, ["push", "origin", "main"]);

      writeAndCommit(fixture.upstreamWork, "src/release-note.txt", "upstream update\n", "Upstream feature");
      git(fixture.upstreamWork, ["push", "origin", "release"]);

      const res = runUpdater(fixture);
      assert.equal(res.status, 0, res.stderr);
      assert.equal(existsSync(path.join(fixture.userWork, "plugins/coffee/index.js")), true);
      assert.equal(existsSync(path.join(fixture.userWork, "src/release-note.txt")), true);
      assert.equal(git(fixture.originBare, ["rev-parse", "main"]), git(fixture.userWork, ["rev-parse", "HEAD"]));
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  it("exits 0 with no new commit when already up to date", () => {
    const fixture = createFixture();
    try {
      writeAndCommit(fixture.upstreamWork, "src/release-note.txt", "upstream update\n", "Upstream feature");
      git(fixture.upstreamWork, ["push", "origin", "release"]);

      const first = runUpdater(fixture);
      assert.equal(first.status, 0, first.stderr);
      const headAfterFirst = git(fixture.userWork, ["rev-parse", "HEAD"]);

      writeFileSync(fixture.summaryFile, "", "utf8");
      const second = runUpdater(fixture);
      assert.equal(second.status, 0, second.stderr);
      assert.match(second.summary, /Already up to date/);
      assert.equal(git(fixture.userWork, ["rev-parse", "HEAD"]), headAfterFirst);
      assert.equal(git(fixture.originBare, ["rev-parse", "main"]), headAfterFirst);
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  it("aborts cleanly on merge conflict and leaves origin/main untouched", () => {
    const fixture = createFixture();
    try {
      const userSha = writeAndCommit(
        fixture.userWork,
        "wrangler.jsonc",
        '{\n  "name": "my-custom-bursar",\n  "compatibility_date": "2026-01-01"\n}\n',
        "Customize name"
      );
      git(fixture.userWork, ["push", "origin", "main"]);

      writeAndCommit(
        fixture.upstreamWork,
        "wrangler.jsonc",
        '{\n  "name": "openbursar-v2",\n  "compatibility_date": "2026-01-01"\n}\n',
        "Upstream wrangler change"
      );
      git(fixture.upstreamWork, ["push", "origin", "release"]);

      const res = runUpdater(fixture);
      assert.notEqual(res.status, 0);
      assert.equal(git(fixture.userWork, ["status", "--porcelain"]), "");
      assert.equal(git(fixture.originBare, ["rev-parse", "main"]), userSha);
      assert.match(res.summary, /wrangler\.jsonc/);
      assert.match(res.summary, /git merge upstream\/release/);
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  it("refuses unrelated histories without force-merging", () => {
    const fixture = createFixture();
    try {
      // Replace userWork and originBare with an unrelated orphan history
      rmSync(fixture.userWork, { recursive: true, force: true });
      rmSync(fixture.originBare, { recursive: true, force: true });
      git(fixture.root, ["init", "--bare", "--initial-branch=main", fixture.originBare]);
      git(fixture.root, ["clone", fixture.originBare, fixture.userWork]);
      initGitUser(fixture.userWork);
      git(fixture.userWork, ["checkout", "--orphan", "main"]);
      const orphanSha = writeAndCommit(fixture.userWork, "README.md", "orphan\n", "Orphan initial");
      git(fixture.userWork, ["push", "-u", "origin", "main"]);

      const res = runUpdater(fixture);
      assert.notEqual(res.status, 0);
      assert.match(res.summary, /no shared git history/i);
      assert.equal(git(fixture.originBare, ["rev-parse", "main"]), orphanSha);
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  it("explains GitHub workflows permission error and UPDATE_TOKEN option", () => {
    const fixture = createFixture();
    try {
      const hookPath = path.join(fixture.originBare, "hooks", "pre-receive");
      writeFileSync(
        hookPath,
        `#!/usr/bin/env bash
echo "refusing to allow a GitHub App to create or update workflow '.github/workflows/ci.yml' without 'workflows' permission" >&2
exit 1
`,
        "utf8"
      );
      chmodSync(hookPath, 0o755);

      writeAndCommit(fixture.upstreamWork, ".github/workflows/ci.yml", "name: CI\n", "Update CI workflow");
      git(fixture.upstreamWork, ["push", "origin", "release"]);

      const res = runUpdater(fixture);
      assert.notEqual(res.status, 0);
      assert.match(res.summary, /\.github\/workflows\//);
      assert.match(res.summary, /UPDATE_TOKEN/);
      assert.match(res.summary, /git fetch upstream release/);
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  it("refuses tag dispatch (REF_TYPE=tag) early without pushing or creating branches", () => {
    const fixture = createFixture();
    try {
      const originRefsBefore = git(fixture.originBare, ["for-each-ref", "--format=%(refname) %(objectname)"]);
      writeAndCommit(fixture.upstreamWork, "CHANGELOG.md", "## v1.1.0\n", "Upstream release v1.1.0");
      git(fixture.upstreamWork, ["push", "origin", "release"]);

      const res = runUpdater(fixture, { REF_TYPE: "tag", TARGET_BRANCH: "v1.1.0" });
      assert.notEqual(res.status, 0);
      assert.match(res.summary, /must be run on a branch/i);
      assert.match(res.summary, /REF_TYPE=tag/);
      assert.equal(git(fixture.originBare, ["for-each-ref", "--format=%(refname) %(objectname)"]), originRefsBefore);
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  it("refuses detached HEAD without TARGET_BRANCH early without pushing or creating branches", () => {
    const fixture = createFixture();
    try {
      const originRefsBefore = git(fixture.originBare, ["for-each-ref", "--format=%(refname) %(objectname)"]);
      writeAndCommit(fixture.upstreamWork, "CHANGELOG.md", "## v1.1.0\n", "Upstream release v1.1.0");
      git(fixture.upstreamWork, ["push", "origin", "release"]);

      git(fixture.userWork, ["checkout", "--detach", "HEAD"]);
      const res = runUpdater(fixture, { TARGET_BRANCH: undefined });
      assert.notEqual(res.status, 0);
      assert.match(res.summary, /detached `HEAD` is not supported/i);
      assert.equal(git(fixture.originBare, ["for-each-ref", "--format=%(refname) %(objectname)"]), originRefsBefore);
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  it("orphan Deploy-button repo defaults to dry-run without modifying repo or origin", () => {
    const fixture = createOrphanDeployFixture();
    try {
      const headBefore = writeAndCommit(
        fixture.userWork,
        "plugins/coffee/index.js",
        "export default { name: 'coffee' };\n",
        "Add coffee plugin"
      );
      git(fixture.userWork, ["push", "origin", "main"]);

      const res = runUpdater(fixture);
      assert.equal(res.status, 0, res.stderr);
      assert.match(res.summary, /Cloudflare Deploy-button import detected/);
      assert.match(res.summary, /wrangler\.jsonc/);
      assert.match(res.summary, /plugins\/coffee\/index\.js/);
      assert.match(res.summary, /No blocking files found/);
      assert.match(res.summary, /bash scripts\/update-upstream\.sh --apply/);
      for (const wf of ["ci.yml", "docker.yml", "update.yml"]) {
        assert.match(res.summary, new RegExp(`\\.github/workflows/${wf.replace(".", "\\.")}`));
      }
      assert.equal(git(fixture.userWork, ["rev-parse", "HEAD"]), headBefore);
      assert.equal(git(fixture.originBare, ["rev-parse", "main"]), headBefore);
      assert.equal(existsSync(path.join(fixture.userWork, ".github/workflows/update.yml")), false);
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  it("orphan Deploy-button repo blocks bootstrap when upstream-owned file was edited", () => {
    const fixture = createOrphanDeployFixture();
    try {
      const userHead = writeAndCommit(
        fixture.userWork,
        "src/app.ts",
        "export const version = 'custom-edit';\n",
        "Edit upstream app file"
      );
      git(fixture.userWork, ["push", "origin", "main"]);

      const dryRes = runUpdater(fixture);
      assert.notEqual(dryRes.status, 0);
      assert.match(dryRes.summary, /src\/app\.ts/);
      assert.equal(git(fixture.userWork, ["status", "--porcelain"]), "");
      assert.equal(git(fixture.originBare, ["rev-parse", "main"]), userHead);

      writeFileSync(fixture.summaryFile, "", "utf8");
      const applyRes = runUpdater(fixture, {}, ["--apply"]);
      assert.notEqual(applyRes.status, 0);
      assert.match(applyRes.summary, /src\/app\.ts/);
      assert.equal(git(fixture.userWork, ["status", "--porcelain"]), "");
      assert.equal(git(fixture.originBare, ["rev-parse", "main"]), userHead);
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  it("orphan Deploy-button --apply links history, preserves wrangler.jsonc & plugins, and subsequent run uses 3-way merge", () => {
    const fixture = createOrphanDeployFixture();
    try {
      const origWithPlugin = writeAndCommit(
        fixture.userWork,
        "plugins/coffee/index.js",
        "export default { name: 'coffee' };\n",
        "Add coffee plugin"
      );
      git(fixture.userWork, ["push", "origin", "main"]);

      const applyRes = runUpdater(fixture, {}, ["--apply"]);
      assert.equal(applyRes.status, 0, applyRes.stderr);

      const linkedHead = git(fixture.userWork, ["rev-parse", "HEAD"]);
      const parentsLine = git(fixture.userWork, ["rev-list", "--parents", "-n", "1", "HEAD"]);
      assert.equal(parentsLine, `${linkedHead} ${origWithPlugin} ${fixture.upstreamV1}`);
      assert.equal(git(fixture.originBare, ["rev-parse", "main"]), linkedHead);

      // Preserved user files
      const wranglerAfterApply = readFileSync(path.join(fixture.userWork, "wrangler.jsonc"), "utf8");
      assert.match(wranglerAfterApply, /user-d1-1234/);
      assert.match(wranglerAfterApply, /user-kv-5678/);
      assert.match(wranglerAfterApply, /my-deployed-bursar/);
      assert.equal(
        readFileSync(path.join(fixture.userWork, "plugins/coffee/index.js"), "utf8"),
        "export default { name: 'coffee' };\n"
      );

      // Installed upstream updates & removed stale file
      assert.equal(readFileSync(path.join(fixture.userWork, "src/app.ts"), "utf8"), "export const version = 'v1';\n");
      assert.equal(existsSync(path.join(fixture.userWork, ".github/workflows/update.yml")), true);
      assert.equal(existsSync(path.join(fixture.userWork, "stale.txt")), false);

      // Advance upstream to v2 (modify app and add an unrelated file)
      writeAndCommit(fixture.upstreamWork, "src/app.ts", "export const version = 'v2';\n", "Upstream v2 app");
      const upstreamV2 = writeAndCommit(fixture.upstreamWork, "CHANGELOG.md", "## v2\n", "Upstream v2 changelog");
      git(fixture.upstreamWork, ["push", "origin", "release"]);

      // Second run with NO flags uses normal 3-way merge
      writeFileSync(fixture.summaryFile, "", "utf8");
      const secondRes = runUpdater(fixture);
      assert.equal(secondRes.status, 0, secondRes.stderr);

      const headV2 = git(fixture.userWork, ["rev-parse", "HEAD"]);
      assert.equal(git(fixture.originBare, ["rev-parse", "main"]), headV2);
      assert.equal(
        git(fixture.userWork, ["rev-list", "--parents", "-n", "1", "HEAD"]),
        `${headV2} ${linkedHead} ${upstreamV2}`
      );
      assert.equal(readFileSync(path.join(fixture.userWork, "src/app.ts"), "utf8"), "export const version = 'v2';\n");
      assert.equal(readFileSync(path.join(fixture.userWork, "CHANGELOG.md"), "utf8"), "## v2\n");
      assert.match(readFileSync(path.join(fixture.userWork, "wrangler.jsonc"), "utf8"), /user-d1-1234/);
      assert.equal(existsSync(path.join(fixture.userWork, "plugins/coffee/index.js")), true);
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  it("refuses non-Cloudflare orphan repo without --bootstrap, and allows with --bootstrap", () => {
    const fixture = createOrphanDeployFixture({
      authorName: "Alice",
      authorEmail: "alice@example.com",
      message: "Initial commit",
    });
    try {
      const denied = runUpdater(fixture);
      assert.notEqual(denied.status, 0);
      assert.match(denied.summary, /--bootstrap/);
      assert.equal(git(fixture.originBare, ["rev-parse", "main"]), fixture.origHead);

      writeFileSync(fixture.summaryFile, "", "utf8");
      const dry = runUpdater(fixture, {}, ["--bootstrap"]);
      assert.equal(dry.status, 0, dry.stderr);
      assert.match(dry.summary, /Explicit --bootstrap mode/);
      assert.match(dry.summary, /--bootstrap --apply/);
      assert.equal(git(fixture.originBare, ["rev-parse", "main"]), fixture.origHead);

      writeFileSync(fixture.summaryFile, "", "utf8");
      const applied = runUpdater(fixture, {}, ["--bootstrap", "--apply"]);
      assert.equal(applied.status, 0, applied.stderr);
      assert.notEqual(git(fixture.originBare, ["rev-parse", "main"]), fixture.origHead);
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  it("refuses dirty working tree before mutating anything", () => {
    const fixture = createFixture();
    try {
      const originBefore = git(fixture.originBare, ["rev-parse", "main"]);
      writeAndCommit(fixture.upstreamWork, "CHANGELOG.md", "## v1.1.0\n", "Upstream release v1.1.0");
      git(fixture.upstreamWork, ["push", "origin", "release"]);

      writeFileSync(path.join(fixture.userWork, "wrangler.jsonc"), '{"dirty": true}\n', "utf8");
      const res = runUpdater(fixture);
      assert.notEqual(res.status, 0);
      assert.match(res.summary, /uncommitted changes/i);
      assert.match(res.summary, /wrangler\.jsonc/);
      assert.equal(git(fixture.originBare, ["rev-parse", "main"]), originBefore);
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  it("proactively detects .github/workflows/* changes in GitHub Actions without UPDATE_TOKEN before pushing", () => {
    const fixture = createFixture();
    try {
      const originBefore = git(fixture.originBare, ["rev-parse", "main"]);
      writeAndCommit(fixture.upstreamWork, ".github/workflows/ci.yml", "name: CI\n", "Update CI workflow");
      git(fixture.upstreamWork, ["push", "origin", "release"]);

      const res = runUpdater(fixture, {
        GITHUB_ACTIONS: "true",
        HAS_UPDATE_TOKEN: "false",
      });
      assert.notEqual(res.status, 0);
      assert.match(res.summary, /\.github\/workflows\/ci\.yml/);
      assert.match(res.summary, /bash scripts\/update-upstream\.sh/);
      assert.equal(git(fixture.originBare, ["rev-parse", "main"]), originBefore);

      // Reset userWork back to origin/main and verify HAS_UPDATE_TOKEN=true proceeds to push
      git(fixture.userWork, ["reset", "--hard", originBefore]);
      writeFileSync(fixture.summaryFile, "", "utf8");
      const withToken = runUpdater(fixture, {
        GITHUB_ACTIONS: "true",
        HAS_UPDATE_TOKEN: "true",
      });
      assert.equal(withToken.status, 0, withToken.stderr);
      assert.equal(git(fixture.originBare, ["rev-parse", "main"]), git(fixture.userWork, ["rev-parse", "HEAD"]));
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  it("refuses orphan bootstrap in GitHub Actions even when --apply is passed", () => {
    const fixture = createOrphanDeployFixture();
    try {
      const originBefore = git(fixture.originBare, ["rev-parse", "main"]);
      const res = runUpdater(fixture, { GITHUB_ACTIONS: "true" }, ["--apply"]);
      assert.notEqual(res.status, 0);
      assert.match(res.summary, /local bootstrap required/i);
      assert.equal(git(fixture.originBare, ["rev-parse", "main"]), originBefore);
      assert.equal(git(fixture.userWork, ["rev-parse", "HEAD"]), originBefore);
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  it("rejects combining --apply and --dry-run with exit code 2 without mutating repo", () => {
    const fixture = createOrphanDeployFixture();
    try {
      const headBefore = git(fixture.userWork, ["rev-parse", "HEAD"]);
      const res = runUpdater(fixture, {}, ["--apply", "--dry-run"]);
      assert.equal(res.status, 2);
      assert.match(res.stderr, /Cannot combine --dry-run and --apply/);
      assert.equal(git(fixture.userWork, ["rev-parse", "HEAD"]), headBefore);
      assert.equal(git(fixture.originBare, ["rev-parse", "main"]), headBefore);
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  it("preserves wrangler.jsonc and custom plugins when run from a subdirectory", () => {
    const fixture = createOrphanDeployFixture();
    try {
      writeAndCommit(
        fixture.userWork,
        "plugins/coffee/index.js",
        "export default { name: 'coffee' };\n",
        "Add coffee plugin"
      );
      git(fixture.userWork, ["push", "origin", "main"]);

      const subDir = path.join(fixture.userWork, "src");
      const res = runUpdater({ ...fixture, userWork: subDir }, {}, ["--apply"]);
      assert.equal(res.status, 0, res.stderr);

      assert.match(readFileSync(path.join(fixture.userWork, "wrangler.jsonc"), "utf8"), /user-d1-1234/);
      assert.equal(
        readFileSync(path.join(fixture.userWork, "plugins/coffee/index.js"), "utf8"),
        "export default { name: 'coffee' };\n"
      );
      assert.equal(existsSync(path.join(fixture.userWork, ".github/workflows/update.yml")), true);
      assert.equal(existsSync(path.join(fixture.userWork, "stale.txt")), false);
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  it("rejects shallow clones cleanly with git fetch --unshallow guidance", () => {
    const fixture = createFixture();
    try {
      writeAndCommit(fixture.upstreamWork, "CHANGELOG.md", "## v1.1.0\n", "Upstream v1.1.0");
      git(fixture.upstreamWork, ["push", "origin", "release"]);
      git(fixture.userWork, ["commit", "--allow-empty", "-m", "Second commit"]);
      git(fixture.userWork, ["push", "origin", "main"]);

      const shallowWork = path.join(fixture.root, "shallow-work");
      git(fixture.root, ["clone", "--depth", "1", `file://${fixture.originBare}`, shallowWork]);
      initGitUser(shallowWork);
      assert.equal(git(shallowWork, ["rev-parse", "--is-shallow-repository"]), "true");

      const res = runUpdater({ ...fixture, userWork: shallowWork });
      assert.notEqual(res.status, 0);
      assert.match(res.summary, /shallow/i);
      assert.match(res.summary, /git fetch --unshallow/);
      assert.doesNotMatch(res.summary, /--bootstrap/);
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  it("rejects repository with more than 1 root commit", () => {
    const fixture = createOrphanDeployFixture();
    try {
      const originBefore = git(fixture.originBare, ["rev-parse", "main"]);
      git(fixture.userWork, ["checkout", "--orphan", "other-root"]);
      writeAndCommit(fixture.userWork, "other.txt", "other\n", "Second root");
      git(fixture.userWork, ["checkout", "main"]);
      git(fixture.userWork, ["merge", "--allow-unrelated-histories", "--no-edit", "other-root"]);
      git(fixture.userWork, ["push", "origin", "main"]);

      const res = runUpdater(fixture, {}, ["--bootstrap", "--apply"]);
      assert.notEqual(res.status, 0);
      assert.match(res.summary, /2 root commits \(expected 1\)/);
      assert.notEqual(originBefore, "");
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  it("preserves custom plugin filenames with spaces and non-ASCII characters across bootstrap --apply", () => {
    const fixture = createOrphanDeployFixture();
    try {
      writeAndCommit(
        fixture.userWork,
        "plugins/my café/index.js",
        "export default { name: 'cafe' };\n",
        "Add cafe plugin"
      );
      git(fixture.userWork, ["push", "origin", "main"]);

      const res = runUpdater(fixture, {}, ["--apply"]);
      assert.equal(res.status, 0, res.stderr);
      assert.equal(
        readFileSync(path.join(fixture.userWork, "plugins/my café/index.js"), "utf8"),
        "export default { name: 'cafe' };\n"
      );
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  it("detects git mv from upstream path to plugins/ as a blocking deletion", () => {
    const fixture = createOrphanDeployFixture();
    try {
      git(fixture.userWork, ["mv", "src/app.ts", "plugins/app.ts"]);
      git(fixture.userWork, ["commit", "-m", "Move app into plugins"]);
      const headBefore = git(fixture.userWork, ["rev-parse", "HEAD"]);
      git(fixture.userWork, ["push", "origin", "main"]);

      const res = runUpdater(fixture, {}, ["--apply"]);
      assert.notEqual(res.status, 0);
      assert.match(res.summary, /src\/app\.ts/);
      assert.equal(git(fixture.userWork, ["rev-parse", "HEAD"]), headBefore);
      assert.equal(git(fixture.originBare, ["rev-parse", "main"]), headBefore);
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  it("blocks bootstrap when a gitignored local file collides with an upstream path in FETCH_HEAD", () => {
    const fixture = createOrphanDeployFixture();
    try {
      writeAndCommit(fixture.upstreamWork, "local-secret.env", "UPSTREAM=1\n", "Upstream adds local-secret.env");
      git(fixture.upstreamWork, ["push", "origin", "release"]);

      writeAndCommit(fixture.userWork, ".gitignore", "local-secret.env\n", "Ignore local-secret.env");
      const headBefore = git(fixture.userWork, ["rev-parse", "HEAD"]);
      git(fixture.userWork, ["push", "origin", "main"]);
      writeFileSync(path.join(fixture.userWork, "local-secret.env"), "USER_SECRET=keep\n", "utf8");

      const dryRes = runUpdater(fixture);
      assert.notEqual(dryRes.status, 0);
      assert.match(dryRes.summary, /local-secret\.env/);
      assert.equal(readFileSync(path.join(fixture.userWork, "local-secret.env"), "utf8"), "USER_SECRET=keep\n");

      writeFileSync(fixture.summaryFile, "", "utf8");
      const applyRes = runUpdater(fixture, {}, ["--apply"]);
      assert.notEqual(applyRes.status, 0);
      assert.match(applyRes.summary, /local-secret\.env/);
      assert.equal(readFileSync(path.join(fixture.userWork, "local-secret.env"), "utf8"), "USER_SECRET=keep\n");
      assert.equal(git(fixture.userWork, ["rev-parse", "HEAD"]), headBefore);
      assert.equal(git(fixture.originBare, ["rev-parse", "main"]), headBefore);
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });
  it("keeps root-commit files that upstream lacks for a Cloudflare import, and lists them in the dry-run", () => {
    const fixture = createOrphanDeployFixture({ extraRootFiles: { "my-notes.txt": "keep me\n", "extra/dir/data.json": "{}\n" } });
    try {
      const dry = runUpdater(fixture);
      assert.equal(dry.status, 0, dry.stderr);
      assert.match(dry.summary, /will be KEPT/);
      assert.match(dry.summary, /my-notes\.txt/);
      assert.match(dry.summary, /extra\/dir\/data\.json/);

      writeFileSync(fixture.summaryFile, "", "utf8");
      const applied = runUpdater(fixture, {}, ["--apply"]);
      assert.equal(applied.status, 0, applied.stderr);
      assert.equal(readFileSync(path.join(fixture.userWork, "my-notes.txt"), "utf8"), "keep me\n");
      assert.equal(readFileSync(path.join(fixture.userWork, "extra/dir/data.json"), "utf8"), "{}\n");
      assert.equal(git(fixture.userWork, ["status", "--porcelain"]), "");
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  it("blocks a non-Cloudflare --bootstrap when HEAD has files that upstream lacks", () => {
    const fixture = createOrphanDeployFixture({
      authorName: "Alice",
      authorEmail: "alice@example.com",
      message: "Initial commit",
      extraRootFiles: { "my-notes.txt": "precious\n" },
    });
    try {
      const dry = runUpdater(fixture, {}, ["--bootstrap"]);
      assert.notEqual(dry.status, 0);
      assert.match(dry.summary, /my-notes\.txt/);

      writeFileSync(fixture.summaryFile, "", "utf8");
      const applied = runUpdater(fixture, {}, ["--bootstrap", "--apply"]);
      assert.notEqual(applied.status, 0);
      assert.match(applied.summary, /my-notes\.txt/);
      assert.equal(git(fixture.userWork, ["rev-parse", "HEAD"]), fixture.origHead);
      assert.equal(git(fixture.originBare, ["rev-parse", "main"]), fixture.origHead);
      assert.equal(readFileSync(path.join(fixture.userWork, "my-notes.txt"), "utf8"), "precious\n");
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  it("does not treat a cloudflare[bot] root without package.json named openbursar as a Deploy-button import", () => {
    const fixture = createOrphanDeployFixture({ omitPackageJson: true });
    try {
      const res = runUpdater(fixture);
      assert.notEqual(res.status, 0);
      assert.match(res.summary, /not detected as a Cloudflare Deploy-button import/);
      assert.equal(git(fixture.originBare, ["rev-parse", "main"]), fixture.origHead);
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  it("stops with 'pull first' when origin/<branch> has commits that HEAD lacks", () => {
    const fixture = createOrphanDeployFixture();
    try {
      const other = path.join(fixture.root, "other-clone");
      git(fixture.root, ["clone", fixture.originBare, other]);
      initGitUser(other);
      const remoteHead = writeAndCommit(other, "remote-change.txt", "x\n", "Remote commit");
      git(other, ["push", "origin", "main"]);
      git(fixture.userWork, ["fetch", "origin"]);

      const res = runUpdater(fixture, {}, ["--apply"]);
      assert.notEqual(res.status, 0);
      assert.match(res.summary, /pull first/);
      assert.match(res.summary, /git pull --no-rebase/);
      assert.equal(git(fixture.userWork, ["rev-parse", "HEAD"]), fixture.origHead);
      assert.equal(git(fixture.originBare, ["rev-parse", "main"]), remoteHead);
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  it("success message points at the upstream SHA and says upstream wrangler.jsonc was not applied", () => {
    const fixture = createOrphanDeployFixture();
    try {
      const res = runUpdater(fixture, {}, ["--apply"]);
      assert.equal(res.status, 0, res.stderr);
      assert.match(res.summary, /was NOT applied/);
      assert.match(res.summary, new RegExp(`git diff ${fixture.upstreamV1} -- wrangler\\.jsonc`));
      assert.doesNotMatch(res.summary, /git diff FETCH_HEAD/);
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  it("lists untracked colliding files under their own heading", () => {
    const fixture = createOrphanDeployFixture();
    try {
      writeFileSync(path.join(fixture.userWork, "CHANGELOG.md"), "mine\n", "utf8");
      writeAndCommit(fixture.upstreamWork, "CHANGELOG.md", "## upstream\n", "Upstream changelog");
      git(fixture.upstreamWork, ["push", "origin", "release"]);
      writeFileSync(path.join(fixture.userWork, ".git/info/exclude"), "CHANGELOG.md\n", { flag: "a" });
      const res = runUpdater(fixture);
      assert.notEqual(res.status, 0);
      assert.match(res.summary, /Untracked or gitignored local files that would be overwritten/);
      assert.match(res.summary, /CHANGELOG\.md/);
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  it("docker.yml only builds-and-publishes images in the upstream repository", () => {
    const docker = readFileSync(path.join(ROOT, ".github/workflows/docker.yml"), "utf8");
    const multiarch = docker.slice(docker.indexOf("  multiarch:"));
    assert.match(multiarch, /if: github\.repository == 'openbursar\/openbursar'/);
  });
});
