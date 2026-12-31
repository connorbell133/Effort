# shellcheck shell=bash
# source_revision REPO PATH...: prints the commit REPO is at, with "-dirty" when a tracked file has uncommitted
# changes or a file Git does not know (and does not ignore) lies under one of the PATHs, which are what gets built in.
# Fails when REPO is not the top of its own checkout: Git would otherwise answer for a repository around it.
source_revision() {
  local repo top revision changed added
  repo=$(cd -- "$1" && pwd -P) || return 1
  shift
  top=$(git -C "$repo" rev-parse --show-toplevel) || return 1
  top=$(cd -- "$top" && pwd -P) || return 1
  [[ $top == "$repo" ]] || { echo "source revision: $repo is not a checkout of its own, only a folder in $top" >&2; return 1; }
  revision=$(git -C "$repo" rev-parse --verify HEAD) || return 1
  changed=$(git -C "$repo" status --porcelain --untracked-files=no) || return 1
  added=$(git -C "$repo" ls-files --others --exclude-standard -- "$@") || return 1
  [[ -z $changed$added ]] || revision+=-dirty
  printf '%s\n' "$revision"
}
