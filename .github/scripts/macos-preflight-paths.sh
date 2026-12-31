#!/usr/bin/env bash
set -euo pipefail

# The event merge commit brings both parents into the clone, including fork PRs.
ancestor=$(git merge-base --all "$BASE_SHA" "$HEAD_SHA")
[[ "$ancestor" =~ ^[[:xdigit:]]{40}$ ]] || { echo 'Expected one merge base' >&2; exit 1; }
# No file list limit or filename parsing. A move out of package inputs counts as a deletion.
# Rune is packaged and tested by rune.yml. Any other change still requires Electron packaging.
if git diff --quiet --no-ext-diff --no-renames --ignore-submodules=none "$ancestor" "$HEAD_SHA" -- . \
    ':(top,glob,exclude)rune/**' ':(top,glob,exclude)tests/fixtures/rune/**' \
    ':(top,exclude)README.md' ':(top,exclude)CONTRIBUTING.md' ':(top,exclude)AGENTS.md' \
    ':(top,glob,exclude)docs/**/*.md' ':(top,glob,exclude)docs/assets/*.png' \
    ':(top,glob,exclude)docs/assets/*.svg'; then
  echo 'package=false'
else
  status=$?
  [[ "$status" == 1 ]] || exit "$status"
  echo 'package=true'
fi
