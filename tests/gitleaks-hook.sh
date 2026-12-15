#!/bin/sh
set -eu

repo_root=$(git rev-parse --show-toplevel)
test_dir=$(mktemp -d)
trap 'rm -rf "$test_dir"' EXIT

export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
git init -q --template= "$test_dir"
cd "$test_dir"
mkdir .git/hooks
cp "$repo_root/hooks/gitleaks-pre-commit" .git/hooks/pre-commit
chmod +x .git/hooks/pre-commit

printf 'initial content\n' > sample.txt
git add sample.txt
git -c user.name='Hook Test' -c user.email=hook-test@example.invalid commit -qm 'Add clean file'

printf 'clean staged change\n' > sample.txt
git add sample.txt
fixture=ghp_$(openssl rand -hex 18)
printf 'example = "%s"\n' "$fixture" > sample.txt
if ! git hook run pre-commit > hook.log 2>&1; then
  printf '%s\n' 'The hook rejected a clean index with an unstaged fixture.' >&2
  exit 1
fi

git add sample.txt
if git hook run pre-commit > hook.log 2>&1; then
  printf '%s\n' 'The hook accepted a staged synthetic secret.' >&2
  exit 1
fi
case $(cat hook.log) in
  *"$fixture"*) printf '%s\n' 'The hook printed the synthetic secret.' >&2; exit 1 ;;
esac
if ! grep -q 'leaks found: 1' hook.log; then
  printf '%s\n' 'The hook failed without reporting a Gitleaks finding.' >&2
  exit 1
fi
