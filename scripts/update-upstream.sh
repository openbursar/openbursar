#!/usr/bin/env bash
set -euo pipefail

UPSTREAM_URL="${UPSTREAM_URL:-https://github.com/openbursar/openbursar.git}"
UPSTREAM_REF="${UPSTREAM_REF:-release}"
TARGET_BRANCH="${TARGET_BRANCH:-$(git rev-parse --abbrev-ref HEAD)}"
STEP_SUMMARY="${STEP_SUMMARY:-${GITHUB_STEP_SUMMARY:-}}"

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

# Step B — Already up to date check
if git merge-base --is-ancestor FETCH_HEAD HEAD; then
  summary "Already up to date with openbursar/openbursar (${UPSTREAM_REF} @ ${UPSTREAM_SHORT}). No changes pushed."
  exit 0
fi

# Step C — Shared history check
if ! git merge-base HEAD FETCH_HEAD >/dev/null 2>&1; then
  summary \
    "### Update stopped: unrelated git history" \
    "" \
    "This copy has no shared git history with \`openbursar/openbursar\` \`${UPSTREAM_REF}\` (${UPSTREAM_SHORT}), so an automatic merge cannot run safely." \
    "" \
    "To preserve your local files (such as \`plugins/\`), back them up locally, re-clone from \`https://github.com/openbursar/openbursar.git\` (or re-deploy), and restore your custom files into the new repository."
  exit 1
fi

# Step D — Configure committer identity & merge (never force, never rebase)
if ! git -c user.name="OpenBursar Updater" -c user.email="github-actions[bot]@users.noreply.github.com" merge --no-edit -m "Merge upstream OpenBursar ${UPSTREAM_REF} (${UPSTREAM_SHORT})" FETCH_HEAD; then
  CONFLICTS=$(git diff --name-only --diff-filter=U || true)
  if git rev-parse -q --verify MERGE_HEAD >/dev/null; then
    git merge --abort || true
  fi

  if [[ -n "$CONFLICTS" ]]; then
    summary \
      "### Update paused: merge conflict" \
      "" \
      "Automatic update from \`openbursar/openbursar\` \`${UPSTREAM_REF}\` (${UPSTREAM_SHORT}) hit conflicting changes in:" \
      ""
    while IFS= read -r file; do
      [[ -n "$file" ]] && summary "- \`${file}\`"
    done <<< "$CONFLICTS"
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
      "git push origin ${TARGET_BRANCH}" \
      "\`\`\`"
  else
    summary \
      "### Update failed: merge could not start" \
      "" \
      "Merge failed before starting (check for uncommitted local changes)."
  fi
  exit 1
fi

# Step E — Push (never force-push)
set +e
PUSH_OUTPUT=$(git push origin "HEAD:refs/heads/${TARGET_BRANCH}" 2>&1)
PUSH_STATUS=$?
set -e

if [[ $PUSH_STATUS -ne 0 ]]; then
  printf '%s\n' "$PUSH_OUTPUT" >&2

  if [[ "$PUSH_OUTPUT" == *"without 'workflows' permission"* ]] || ([[ "$PUSH_OUTPUT" == *"refusing to allow"* ]] && [[ "$PUSH_OUTPUT" == *"workflow"* ]]); then
    summary \
      "### Update needs workflow permission" \
      "" \
      "This upstream release (${UPSTREAM_SHORT}) includes a change to \`.github/workflows/\`, which GitHub's default \`GITHUB_TOKEN\` is not permitted to push for security reasons." \
      "" \
      "Choose either option:" \
      "" \
      "1. **Update from your computer (quickest):**" \
      "   \`\`\`sh" \
      "   git remote get-url upstream >/dev/null 2>&1 || git remote add upstream https://github.com/openbursar/openbursar.git" \
      "   git fetch upstream ${UPSTREAM_REF}" \
      "   git merge upstream/${UPSTREAM_REF}" \
      "   git push origin ${TARGET_BRANCH}" \
      "   \`\`\`" \
      "2. **Or allow automated workflow updates:** add a Personal Access Token with \`workflow\` scope as repository secret \`UPDATE_TOKEN\`, then re-run **Update OpenBursar**."
    exit 1
  fi

  summary \
    "### Push failed" \
    "" \
    "Could not push the merged update (${UPSTREAM_SHORT}) to \`origin/${TARGET_BRANCH}\`. No force-push was attempted." \
    "" \
    "Push output:" \
    "\`\`\`\`" \
    "$PUSH_OUTPUT" \
    "\`\`\`\`" \
    "" \
    "If another commit landed while this workflow ran, re-run **Update OpenBursar**; otherwise check branch protection rules or push manually."
  exit 1
fi

# Step F — Success
summary "Updated ${TARGET_BRANCH} to openbursar/openbursar ${UPSTREAM_REF} (${UPSTREAM_SHORT}). If Cloudflare Workers Builds is connected to this repository, a new deploy will start automatically and apply any new migrations."
exit 0
