#!/usr/bin/env bash
set -euo pipefail

UPSTREAM_URL="${UPSTREAM_URL:-https://github.com/openbursar/openbursar.git}"
UPSTREAM_REF="${UPSTREAM_REF:-release}"
STEP_SUMMARY="${STEP_SUMMARY:-${GITHUB_STEP_SUMMARY:-}}"

usage() {
  cat <<'EOF'
Usage: bash scripts/update-upstream.sh [OPTIONS]

Update a deployed OpenBursar repository from openbursar/openbursar.

Options:
  --dry-run     Preview what would happen without modifying the repo or pushing
  --apply       Link an orphan repository (such as a Cloudflare Deploy-button
                clone) to upstream history and push (required for bootstrap)
  --bootstrap   Allow bootstrapping an orphan repository even if its root commit
                is not a Cloudflare Deploy-button import
  -h, --help    Show this help message and exit
EOF
}

BOOTSTRAP=false
APPLY=false
DRY_RUN=false

while [[ $# -gt 0 ]]; do
  case "$1" in
    --bootstrap)
      BOOTSTRAP=true
      shift
      ;;
    --apply)
      APPLY=true
      shift
      ;;
    --dry-run)
      DRY_RUN=true
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      printf 'Unknown option: %s\n\n' "$1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

if [[ "$DRY_RUN" == "true" && "$APPLY" == "true" ]]; then
  printf 'Cannot combine --dry-run and --apply.\n' >&2
  exit 2
fi

if [[ -n "$STEP_SUMMARY" && "$STEP_SUMMARY" != /* ]]; then
  STEP_SUMMARY="$(pwd -P)/${STEP_SUMMARY}"
fi

if ! REPO_ROOT=$(git rev-parse --show-toplevel 2>/dev/null); then
  printf 'Error: scripts/update-upstream.sh must be run inside a git repository.\n' >&2
  exit 1
fi
cd "$REPO_ROOT"

TARGET_BRANCH="${TARGET_BRANCH:-$(git rev-parse --abbrev-ref HEAD)}"

summary() {
  local line
  for line in "$@"; do
    printf '%s\n' "$line"
    if [[ -n "$STEP_SUMMARY" ]]; then
      printf '%s\n' "$line" >> "$STEP_SUMMARY"
    fi
  done
}

if [[ -n "${REF_TYPE:-}" && "$REF_TYPE" != "branch" ]]; then
  summary \
    "### Update stopped: invalid ref type" \
    "" \
    "**Update OpenBursar** must be run on a branch (for example \`main\`), not a ${REF_TYPE} (\`REF_TYPE=${REF_TYPE}\`)."
  exit 1
fi

if [[ -z "$TARGET_BRANCH" || "$TARGET_BRANCH" == "HEAD" ]]; then
  summary \
    "### Update stopped: detached HEAD" \
    "" \
    "Detached \`HEAD\` is not supported. Run **Update OpenBursar** on a branch (for example \`main\`)."
  exit 1
fi

if ! git rev-parse -q --verify HEAD >/dev/null; then
  summary \
    "### Update stopped: unborn branch" \
    "" \
    "Current branch \`${TARGET_BRANCH}\` has no commits yet (\`HEAD\` is unborn). Make an initial commit first."
  exit 1
fi

# Clean working tree guard before any fetch/merge/bootstrap mutation
DIRTY_STATUS=$(git status --porcelain -unormal)
if [[ -n "$DIRTY_STATUS" ]]; then
  summary \
    "### Update stopped: uncommitted changes" \
    "" \
    "Your working tree has uncommitted or untracked changes:" \
    ""
  while IFS= read -r line; do
    [[ -n "$line" ]] && summary "- \`${line}\`"
  done <<< "$DIRTY_STATUS"
  summary \
    "" \
    "Commit or stash these changes first, then re-run \`bash scripts/update-upstream.sh\`."
  exit 1
fi

# Respect local git author/committer identity if configured; fall back to updater bot when unset
GIT_IDENTITY_ARGS=()
if [[ -z "$(git config --get user.name || true)" && ( -z "${GIT_AUTHOR_NAME:-}" || -z "${GIT_COMMITTER_NAME:-}" ) ]]; then
  GIT_IDENTITY_ARGS+=(-c "user.name=OpenBursar Updater")
fi
if [[ -z "$(git config --get user.email || true)" && ( -z "${GIT_AUTHOR_EMAIL:-}" || -z "${GIT_COMMITTER_EMAIL:-}" ) ]]; then
  GIT_IDENTITY_ARGS+=(-c "user.email=github-actions[bot]@users.noreply.github.com")
fi

# Shallow repository guard before checking history or merging
if [[ "$(git rev-parse --is-shallow-repository)" == "true" ]]; then
  summary \
    "### Update stopped: shallow repository" \
    "" \
    "This repository is a shallow clone (\`git clone --depth ...\`), which cannot safely check git history or merge updates." \
    "" \
    "Unshallow the repository first, then re-run the updater:" \
    "" \
    "\`\`\`sh" \
    "git fetch --unshallow" \
    "bash scripts/update-upstream.sh" \
    "\`\`\`"
  exit 1
fi

# Step A — Fetch upstream
if ! git fetch --no-tags "$UPSTREAM_URL" "refs/heads/${UPSTREAM_REF}"; then
  summary \
    "### Update failed" \
    "" \
    "Could not fetch \`${UPSTREAM_REF}\` from \`${UPSTREAM_URL}\`. Check that the upstream branch exists and network access is available, then try again."
  exit 1
fi

UPSTREAM_SHA=$(git rev-parse FETCH_HEAD)
UPSTREAM_SHORT=$(git rev-parse --short FETCH_HEAD)
DID_BOOTSTRAP=false
WORKFLOW_CHANGES=()

# Step B — Already up to date check
if git merge-base --is-ancestor FETCH_HEAD HEAD; then
  if git rev-parse -q --verify "refs/remotes/origin/${TARGET_BRANCH}" >/dev/null && \
     ! git merge-base --is-ancestor HEAD "refs/remotes/origin/${TARGET_BRANCH}"; then
    summary \
      "Local ${TARGET_BRANCH} already contains upstream ${UPSTREAM_REF} (${UPSTREAM_SHORT}), but has unpushed commits — run:" \
      "" \
      "\`\`\`sh" \
      "git push origin \"${TARGET_BRANCH}\"" \
      "\`\`\`"
    exit 1
  fi
  summary "Already up to date with openbursar/openbursar (${UPSTREAM_REF} @ ${UPSTREAM_SHORT}). No changes pushed."
  exit 0
fi

# Step C — Shared history check vs orphan-repo bootstrap
if git merge-base HEAD FETCH_HEAD >/dev/null 2>&1; then
  if [[ "$DRY_RUN" == "true" ]]; then
    summary \
      "### Dry-run: ready to update" \
      "" \
      "Shared git history found with \`openbursar/openbursar\` \`${UPSTREAM_REF}\` (${UPSTREAM_SHORT})." \
      "Would merge \`${UPSTREAM_REF}\` (${UPSTREAM_SHORT}) into \`${TARGET_BRANCH}\` and push to \`origin/${TARGET_BRANCH}\`."
    exit 0
  fi

  # Step D — Normal merge (never force, never rebase)
  ORIG_HEAD=$(git rev-parse HEAD)
  if ! git "${GIT_IDENTITY_ARGS[@]+"${GIT_IDENTITY_ARGS[@]}"}" merge --no-edit -m "Merge upstream OpenBursar ${UPSTREAM_REF} (${UPSTREAM_SHORT})" FETCH_HEAD; then
    CONFLICTS=()
    while IFS= read -r -d '' file; do
      CONFLICTS+=("$file")
    done < <(git diff -z --name-only --diff-filter=U || true)
    if git rev-parse -q --verify MERGE_HEAD >/dev/null; then
      git merge --abort || true
    fi

    if [[ ${#CONFLICTS[@]} -gt 0 ]]; then
      summary \
        "### Update paused: merge conflict" \
        "" \
        "Automatic update from \`openbursar/openbursar\` \`${UPSTREAM_REF}\` (${UPSTREAM_SHORT}) hit conflicting changes in:" \
        ""
      for file in "${CONFLICTS[@]}"; do
        summary "- \`${file}\`"
      done
      summary \
        "" \
        "Custom plugins under \`plugins/\` never conflict with upstream; conflicts only happen if upstream-owned files were edited locally." \
        "" \
        "Resolve the conflict on your computer and push:" \
        "" \
        "\`\`\`sh" \
        "git clone <your-repo-url> && cd <your-repo>" \
        "git remote add upstream https://github.com/openbursar/openbursar.git" \
        "git fetch upstream ${UPSTREAM_REF}" \
        "git merge upstream/${UPSTREAM_REF}" \
        "# resolve the conflicting files listed above, then:" \
        "git add . && git commit" \
        "git push origin \"${TARGET_BRANCH}\"" \
        "\`\`\`"
    else
      summary \
        "### Update failed: merge could not start" \
        "" \
        "Merge failed before starting (check for uncommitted local changes)."
    fi
    exit 1
  fi

  WORKFLOW_CHANGES=()
  while IFS= read -r -d '' wf; do
    WORKFLOW_CHANGES+=("$wf")
  done < <(git diff -z --name-only "${ORIG_HEAD}..HEAD" -- .github/workflows/ || true)

  # Proactive .github/workflows/* detection in GitHub Actions without UPDATE_TOKEN
  if [[ "${GITHUB_ACTIONS:-}" == "true" && "${HAS_UPDATE_TOKEN:-false}" != "true" && ${#WORKFLOW_CHANGES[@]} -gt 0 ]]; then
    summary \
      "### Update needs workflow permission" \
      "" \
      "This upstream release (${UPSTREAM_SHORT}) includes changes under \`.github/workflows/\`:" \
      ""
    for wf in "${WORKFLOW_CHANGES[@]}"; do
      summary "- \`${wf}\`"
    done
    summary \
      "" \
      "GitHub's default \`GITHUB_TOKEN\` cannot push changes to \`.github/workflows/\` for security reasons, so this run stopped before pushing." \
      "" \
      "1. **Update from your computer (quickest):**" \
      "   \`\`\`sh" \
      "   git clone <your-repo-url> && cd <your-repo>" \
      "   bash scripts/update-upstream.sh" \
      "   \`\`\`" \
      "   (If you already have a local clone, run \`git pull && bash scripts/update-upstream.sh\`.)" \
      "2. **Or allow automated workflow updates:** add a Personal Access Token with \`workflow\` scope as repository secret \`UPDATE_TOKEN\`, then re-run **Update OpenBursar**."
    exit 1
  fi
else
  # Orphan-repo bootstrap mode
  ROOTS=$(git rev-list --max-parents=0 HEAD)
  ROOT_COUNT=$(printf '%s\n' "$ROOTS" | grep -c . || true)
  if [[ "$ROOT_COUNT" -ne 1 ]]; then
    summary \
      "### Update stopped: unrelated git history" \
      "" \
      "This copy has no shared git history with \`openbursar/openbursar\` \`${UPSTREAM_REF}\` (${UPSTREAM_SHORT}) and has ${ROOT_COUNT} root commits (expected 1)."
    exit 1
  fi

  ROOT="$ROOTS"
  ROOT_AUTHOR=$(git show -s --format=%an "$ROOT")
  ROOT_SUBJECT=$(git show -s --format=%s "$ROOT")

  IS_CLOUDFLARE_IMPORT=false
  if [[ "$ROOT_AUTHOR" == "cloudflare[bot]" && "$ROOT_SUBJECT" == "source repo import" ]] && \
     git cat-file -e "${ROOT}:wrangler.jsonc" 2>/dev/null && \
     git show "${ROOT}:package.json" 2>/dev/null | grep -Eq '^ {0,2}"name"[[:space:]]*:[[:space:]]*"openbursar"[[:space:]]*,?[[:space:]]*$'; then
    IS_CLOUDFLARE_IMPORT=true
  fi

  if [[ "$IS_CLOUDFLARE_IMPORT" != "true" && "$BOOTSTRAP" != "true" ]]; then
    summary \
      "### Update stopped: unrelated git history" \
      "" \
      "This copy has no shared git history with \`openbursar/openbursar\` \`${UPSTREAM_REF}\` (${UPSTREAM_SHORT}) and was not detected as a Cloudflare Deploy-button import (root commit by \`cloudflare[bot]\` with message \`\"source repo import\"\`, containing \`wrangler.jsonc\` and a \`package.json\` named \`openbursar\`)." \
      "" \
      "If this really is an OpenBursar copy created without git history, preview linking it with:" \
      "" \
      "\`\`\`sh" \
      "bash scripts/update-upstream.sh --bootstrap" \
      "\`\`\`"
    exit 1
  fi

  if [[ "${GITHUB_ACTIONS:-}" == "true" ]]; then
    summary \
      "### Update stopped: local bootstrap required" \
      "" \
      "This repository has no shared git history with \`openbursar/openbursar\` \`${UPSTREAM_REF}\` (${UPSTREAM_SHORT})." \
      "Linking a Cloudflare Deploy-button repository also installs \`.github/workflows/update.yml\`, which requires a local push and cannot be applied automatically inside GitHub Actions." \
      "" \
      "Run these commands on your computer:" \
      "" \
      "\`\`\`sh" \
      "git clone <your-repo-url> && cd <your-repo>" \
      "bash scripts/update-upstream.sh" \
      "bash scripts/update-upstream.sh --apply" \
      "\`\`\`"
    exit 1
  fi

  # Inspect kept files from HEAD
  HAS_WRANGLER=false
  if git cat-file -e HEAD:wrangler.jsonc 2>/dev/null; then
    HAS_WRANGLER=true
  fi

  CUSTOM_PLUGINS=()
  while IFS= read -r -d '' file; do
    if [[ "$file" != "plugins/README.md" ]]; then
      CUSTOM_PLUGINS+=("$file")
    fi
  done < <(git ls-tree -r -z --name-only HEAD -- plugins/ || true)

  # Inspect blocking user-edited upstream files in $ROOT..HEAD
  BLOCKING_FILES=()
  if [[ "$(git rev-parse HEAD)" != "$ROOT" ]]; then
    while IFS= read -r -d '' file; do
      if [[ "$file" == "wrangler.jsonc" ]]; then
        continue
      fi
      if [[ "$file" == plugins/* && "$file" != "plugins/README.md" ]]; then
        continue
      fi
      BLOCKING_FILES+=("$file")
    done < <(git diff -z --no-renames --name-only "$ROOT..HEAD" || true)

    if git cat-file -e "${ROOT}:wrangler.jsonc" 2>/dev/null && ! git cat-file -e "HEAD:wrangler.jsonc" 2>/dev/null; then
      BLOCKING_FILES+=("wrangler.jsonc")
    fi
  fi

  # Files in HEAD that upstream never had and that are not otherwise kept would be
  # dropped by the tree replacement. Cloudflare imports keep them; other roots are blocked.
  EXTRA_KEPT=()
  while IFS= read -r -d '' file; do
    if [[ "$file" == "wrangler.jsonc" ]]; then
      continue
    fi
    if [[ "$file" == plugins/* && "$file" != "plugins/README.md" ]]; then
      continue
    fi
    if git cat-file -e "FETCH_HEAD:${file}" 2>/dev/null; then
      continue
    fi
    # Paths upstream once had (and later removed) are stale upstream files, not user files.
    if [[ -n "$(git log -1 --format=%H FETCH_HEAD -- "$file" 2>/dev/null)" ]]; then
      continue
    fi
    already=false
    for b in "${BLOCKING_FILES[@]+"${BLOCKING_FILES[@]}"}"; do
      if [[ "$b" == "$file" ]]; then
        already=true
        break
      fi
    done
    [[ "$already" == "true" ]] && continue
    if [[ "$IS_CLOUDFLARE_IMPORT" == "true" ]]; then
      EXTRA_KEPT+=("$file")
    else
      BLOCKING_FILES+=("$file")
    fi
  done < <(git ls-tree -r -z --name-only HEAD || true)

  # Check for untracked/gitignored local files that would be overwritten by FETCH_HEAD checkout
  UNTRACKED_COLLISIONS=()
  while IFS= read -r -d '' p; do
    if [[ -e "$p" || -L "$p" ]] && ! git ls-files --error-unmatch -- "$p" >/dev/null 2>&1; then
      UNTRACKED_COLLISIONS+=("$p")
    fi
  done < <(git ls-tree -r -z --name-only FETCH_HEAD || true)

  # Every upstream workflow that bootstrap will add
  WORKFLOWS_ADDED=()
  while IFS= read -r -d '' wf; do
    WORKFLOWS_ADDED+=("$wf")
  done < <(git ls-tree -r -z --name-only FETCH_HEAD -- .github/workflows/ || true)

  BLOCKED_TOTAL=$(( ${#BLOCKING_FILES[@]} + ${#UNTRACKED_COLLISIONS[@]} ))

  # Dry-run by default unless --apply is passed
  if [[ "$APPLY" != "true" || "$DRY_RUN" == "true" ]]; then
    if [[ "$IS_CLOUDFLARE_IMPORT" == "true" ]]; then
      STATUS_LABEL="Cloudflare Deploy-button import detected"
      APPLY_CMD="bash scripts/update-upstream.sh --apply"
    else
      STATUS_LABEL="Explicit --bootstrap mode"
      APPLY_CMD="bash scripts/update-upstream.sh --bootstrap --apply"
    fi

    summary \
      "### Bootstrap dry-run: ${STATUS_LABEL}" \
      "" \
      "Target upstream: \`openbursar/openbursar\` \`${UPSTREAM_REF}\` @ \`${UPSTREAM_SHORT}\`" \
      "" \
      "**Files that will be kept:**" \
      ""
    if [[ "$HAS_WRANGLER" == "true" ]]; then
      summary "- \`wrangler.jsonc\` (preserving your Worker name, D1/KV IDs)"
    fi
    if [[ ${#CUSTOM_PLUGINS[@]} -gt 0 ]]; then
      for file in "${CUSTOM_PLUGINS[@]}"; do
        summary "- \`${file}\`"
      done
    elif [[ "$HAS_WRANGLER" != "true" ]]; then
      summary "- (none)"
    fi

    if [[ ${#EXTRA_KEPT[@]} -gt 0 ]]; then
      summary \
        "" \
        "**Other files in your repository that upstream does not have (they will be KEPT as-is):**" \
        ""
      for file in "${EXTRA_KEPT[@]}"; do
        summary "- \`${file}\`"
      done
    fi

    summary \
      "" \
      "**Upstream workflows that will be added under \`.github/workflows/\`:**" \
      ""
    if [[ ${#WORKFLOWS_ADDED[@]} -gt 0 ]]; then
      for file in "${WORKFLOWS_ADDED[@]}"; do
        summary "- \`${file}\`"
      done
    else
      summary "- (none)"
    fi
    summary \
      "" \
      "\`update.yml\` lets future updates run from **Actions → Update OpenBursar → Run workflow**. Review the other workflows before pushing; they will run in your repository." \
      "" \
      "**Blocking user-edited or user-only files:**" \
      ""
    if [[ ${#BLOCKING_FILES[@]} -gt 0 ]]; then
      for file in "${BLOCKING_FILES[@]}"; do
        summary "- \`${file}\`"
      done
    else
      summary "- (none)"
    fi
    if [[ ${#UNTRACKED_COLLISIONS[@]} -gt 0 ]]; then
      summary \
        "" \
        "**Untracked or gitignored local files that would be overwritten by upstream files:**" \
        ""
      for file in "${UNTRACKED_COLLISIONS[@]}"; do
        summary "- \`${file}\`"
      done
    fi

    if [[ "$BLOCKED_TOTAL" -gt 0 ]]; then
      summary \
        "" \
        "Bootstrap will NOT overwrite or delete your files. Save or move the files listed above (or merge manually) before linking."
      exit 1
    fi

    summary \
      "No blocking files found." \
      "" \
      "To link your repository to upstream and push, run:" \
      "" \
      "\`\`\`sh" \
      "${APPLY_CMD}" \
      "\`\`\`"
    exit 0
  fi

  # Apply mode: refuse if any blocking files exist
  if [[ "$BLOCKED_TOTAL" -gt 0 ]]; then
    summary \
      "### Bootstrap stopped: files would be overwritten or dropped" \
      ""
    if [[ ${#BLOCKING_FILES[@]} -gt 0 ]]; then
      summary "Bootstrap will NOT overwrite or delete these edited or user-only files:" ""
      for file in "${BLOCKING_FILES[@]}"; do
        summary "- \`${file}\`"
      done
      summary ""
    fi
    if [[ ${#UNTRACKED_COLLISIONS[@]} -gt 0 ]]; then
      summary "These untracked or gitignored local files would be overwritten by upstream files:" ""
      for file in "${UNTRACKED_COLLISIONS[@]}"; do
        summary "- \`${file}\`"
      done
      summary ""
    fi
    summary "Save or move those files (or merge manually) before running \`--apply\`."
    exit 1
  fi

  # 3: the remote branch must not have commits we lack
  if git rev-parse -q --verify "refs/remotes/origin/${TARGET_BRANCH}" >/dev/null && \
     ! git merge-base --is-ancestor "refs/remotes/origin/${TARGET_BRANCH}" HEAD; then
    summary \
      "### Bootstrap stopped: pull first" \
      "" \
      "\`origin/${TARGET_BRANCH}\` has commits that are not in your local \`${TARGET_BRANCH}\`. Bring them in first, then re-run:" \
      "" \
      "\`\`\`sh" \
      "git pull --no-rebase origin \"${TARGET_BRANCH}\"" \
      "bash scripts/update-upstream.sh --apply" \
      "\`\`\`"
    exit 1
  fi

  ORIG_HEAD=$(git rev-parse HEAD)
  IN_BOOTSTRAP_MERGE=false
  cleanup_bootstrap_merge() {
    if [[ "$IN_BOOTSTRAP_MERGE" == "true" ]]; then
      git merge --abort >/dev/null 2>&1 || true
      summary \
        "### Bootstrap aborted" \
        "" \
        "Bootstrap hit an error and was rolled back. Your branch and files are unchanged. Nothing was pushed."
    fi
  }
  trap cleanup_bootstrap_merge ERR EXIT

  IN_BOOTSTRAP_MERGE=true
  if ! git merge --allow-unrelated-histories --no-commit -s ours FETCH_HEAD >/dev/null 2>&1; then
    IN_BOOTSTRAP_MERGE=false
    trap - ERR EXIT
    if git rev-parse -q --verify MERGE_HEAD >/dev/null; then
      git merge --abort || true
    fi
    summary \
      "### Bootstrap failed" \
      "" \
      "Could not start unrelated-histories merge with \`${UPSTREAM_REF}\` (${UPSTREAM_SHORT})."
    exit 1
  fi

  git rm -rf --quiet --ignore-unmatch .
  git checkout FETCH_HEAD -- .

  if [[ "$HAS_WRANGLER" == "true" ]]; then
    git checkout "$ORIG_HEAD" -- wrangler.jsonc
  fi
  if [[ ${#CUSTOM_PLUGINS[@]} -gt 0 ]]; then
    for file in "${CUSTOM_PLUGINS[@]}"; do
      git checkout "$ORIG_HEAD" -- "$file"
    done
  fi
  if [[ ${#EXTRA_KEPT[@]} -gt 0 ]]; then
    for file in "${EXTRA_KEPT[@]}"; do
      git checkout "$ORIG_HEAD" -- "$file"
    done
  fi

  git "${GIT_IDENTITY_ARGS[@]+"${GIT_IDENTITY_ARGS[@]}"}" commit --no-edit -m "Link upstream OpenBursar ${UPSTREAM_REF} (${UPSTREAM_SHORT})"
  IN_BOOTSTRAP_MERGE=false
  trap - ERR EXIT

  PARENTS=$(git rev-list --parents -n 1 HEAD)
  EXPECTED_PARENTS="$(git rev-parse HEAD) ${ORIG_HEAD} ${UPSTREAM_SHA}"
  if [[ "$PARENTS" != "$EXPECTED_PARENTS" ]]; then
    summary \
      "### Bootstrap failed" \
      "" \
      "Expected 2-parent merge commit (${ORIG_HEAD} and ${UPSTREAM_SHA}), got: \`${PARENTS}\`."
    exit 1
  fi

  DID_BOOTSTRAP=true
fi

# Step E — Push (never force-push)
set +e
PUSH_OUTPUT=$(git push origin "HEAD:refs/heads/${TARGET_BRANCH}" 2>&1)
PUSH_STATUS=$?
set -e

if [[ $PUSH_STATUS -ne 0 ]]; then
  printf '%s\n' "$PUSH_OUTPUT" >&2

  if [[ "$PUSH_OUTPUT" == *"without 'workflows' permission"* ]] || ([[ "$PUSH_OUTPUT" == *"refusing to allow"* ]] && [[ "$PUSH_OUTPUT" == *"workflow"* ]]); then
    if [[ "$DID_BOOTSTRAP" == "true" ]]; then
      summary \
        "### Push failed: workflow permission required" \
        "" \
        "Your local bootstrap commit on \`${TARGET_BRANCH}\` succeeded, but pushing failed because your Git credentials lack \`workflow\` scope (needed to push \`.github/workflows/update.yml\`)." \
        "" \
        "Update your Git credentials with \`workflow\` scope and push the existing commit (do NOT re-run \`update-upstream.sh --apply\`):" \
        "" \
        "\`\`\`sh" \
        "git push origin \"${TARGET_BRANCH}\"" \
        "\`\`\`" \
        "" \
        "If the push is rejected because \`origin/${TARGET_BRANCH}\` has new commits, run \`git pull --no-rebase origin \"${TARGET_BRANCH}\"\` and then push again. Never force-push."
      exit 1
    fi

    summary \
      "### Update needs workflow permission" \
      "" \
      "This upstream release (${UPSTREAM_SHORT}) includes a change to \`.github/workflows/\`, which GitHub's default \`GITHUB_TOKEN\` is not permitted to push for security reasons." \
      "" \
      "Choose either option:" \
      "" \
      "1. **Update from your computer (quickest):**" \
      "   \`\`\`sh" \
      "   bash scripts/update-upstream.sh" \
      "   # or manually:" \
      "   git remote get-url upstream >/dev/null 2>&1 || git remote add upstream https://github.com/openbursar/openbursar.git" \
      "   git fetch upstream ${UPSTREAM_REF}" \
      "   git merge upstream/${UPSTREAM_REF}" \
      "   git push origin \"${TARGET_BRANCH}\"" \
      "   \`\`\`" \
      "2. **Or allow automated workflow updates:** add a Personal Access Token with \`workflow\` scope as repository secret \`UPDATE_TOKEN\`, then re-run **Update OpenBursar**."
    exit 1
  fi

  summary \
    "### Push failed" \
    "" \
    "The local commit on \`${TARGET_BRANCH}\` succeeded (${UPSTREAM_SHORT}), but pushing to \`origin/${TARGET_BRANCH}\` failed. No force-push was attempted." \
    "" \
    "Push output:" \
    "\`\`\`\`" \
    "$PUSH_OUTPUT" \
    "\`\`\`\`" \
    "" \
    "If running locally, do NOT re-run \`update-upstream.sh --apply\`. If the push was rejected because \`origin/${TARGET_BRANCH}\` has new commits, run \`git pull --no-rebase origin \"${TARGET_BRANCH}\"\` and then \`git push origin \"${TARGET_BRANCH}\"\`; otherwise just push the existing commit. Never force-push." \
    "If running in GitHub Actions and another commit landed while this workflow ran, re-run **Update OpenBursar**; otherwise check branch protection rules."
  exit 1
fi

# Step F — Success
if [[ "$DID_BOOTSTRAP" == "true" ]]; then
  summary \
    "Linked ${TARGET_BRANCH} to openbursar/openbursar ${UPSTREAM_REF} (${UPSTREAM_SHORT})." \
    "Preserved \`wrangler.jsonc\` and custom \`plugins/**\`." \
    "Upstream's \`wrangler.jsonc\` was NOT applied. If this release adds new bindings or settings, merge them into your \`wrangler.jsonc\` by hand: \`git diff ${UPSTREAM_SHA} -- wrangler.jsonc\`." \
    "Future updates can now run from **Actions → Update OpenBursar → Run workflow**."
else
  summary "Updated ${TARGET_BRANCH} to openbursar/openbursar ${UPSTREAM_REF} (${UPSTREAM_SHORT}). If Cloudflare Workers Builds is connected to this repository, a new deploy will start automatically and apply any new migrations."
fi
exit 0
