#!/usr/bin/env bash
# Merges upstream dusk bot into the current branch: .github/nightly/merge-upstream.sh [ref]
# (default main; a tag such as v0.2.49 works too). Upstream's workflows stay out.
# On conflicts it stops with the merge in progress: resolve, `git add`, then rerun it.
set -euo pipefail

ref=${1:-main}
if ! git rev-parse -q --verify MERGE_HEAD > /dev/null; then
  git fetch --quiet --no-tags https://github.com/DuskBotAI/duskbot.git "$ref"
  if git merge-base --is-ancestor FETCH_HEAD HEAD; then
    echo "already has upstream $ref"
    exit 0
  fi
  git merge --no-ff --no-commit FETCH_HEAD || true
fi

git ls-files .github/workflows | sort -u | grep -vx '.github/workflows/nightly.yml' | xargs -r git rm -q -f --

conflicts=$(git diff --name-only --diff-filter=U)
if [ -n "$conflicts" ]; then
  echo "resolve these, git add them, then run this again:"
  echo "$conflicts"
  exit 1
fi
git commit -q -m "Merge upstream dusk bot $(node -p 'require("./package.json").version') ($ref)"
git log -1 --format='%h %s'
