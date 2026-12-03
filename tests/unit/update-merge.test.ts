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

function runUpdater(fixture: RepoFixture, extraEnv: Record<string, string | undefined> = {}) {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    UPSTREAM_URL: fixture.upstreamBare,
    UPSTREAM_REF: "release",
    TARGET_BRANCH: "main",
    STEP_SUMMARY: fixture.summaryFile,
  };
  for (const [key, value] of Object.entries(extraEnv)) {
    if (value === undefined) {
      delete env[key];
    } else {
      env[key] = value;
    }
  }
  const res = spawnSync("bash", [SCRIPT_PATH], {
    cwd: fixture.userWork,
    encoding: "utf8",
    env,
  });
  const summary = existsSync(fixture.summaryFile) ? readFileSync(fixture.summaryFile, "utf8") : "";
  return { status: res.status ?? 1, stdout: res.stdout, stderr: res.stderr, summary };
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
          assert.doesNotMatch(inlineRun[2], /\$\{\{\s*github\.ref_name\s*\}\}/);
        }
        continue;
      }
      if (runIndent >= 0) {
        if (line.trim() === "") continue;
        const indent = line.match(/^(\s*)/)?.[1].length ?? 0;
        if (indent <= runIndent) {
          runIndent = -1;
        } else {
          assert.doesNotMatch(line, /\$\{\{\s*github\.ref_name\s*\}\}/);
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
});
