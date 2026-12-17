# shellcheck shell=bash
# Sourced by package.sh and proof.sh.
# Making, attaching or detaching an image can fail for a moment. Three tries, showing what hdiutil said.
# attach gets six (30s of waiting): a hosted runner stayed busy through all of three.
disk_image() {
  local try output status tries=3
  [[ $1 != attach ]] || tries=6
  for ((try = 1; try <= tries; try++)); do
    status=0
    output=$(hdiutil "$@" 2>&1) || status=$?
    if [[ $status == 0 ]]; then return 0; fi
    echo "hdiutil $1 failed (try $try of $tries, exit $status): $output" >&2
    if [[ $try != "$tries" ]]; then sleep $((try * 2)); fi
  done
  echo "FAIL: hdiutil $1 did not succeed" >&2
  return 1
}
