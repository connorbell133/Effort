# shellcheck shell=bash
# Sourced by package.sh and proof.sh.
# Making, attaching or detaching an image can fail for a moment. Three tries, showing what hdiutil said.
disk_image() {
  local try output status
  for try in 1 2 3; do
    status=0
    output=$(hdiutil "$@" 2>&1) || status=$?
    if [[ $status == 0 ]]; then return 0; fi
    echo "hdiutil $1 failed (try $try of 3, exit $status): $output" >&2
    if [[ $try != 3 ]]; then sleep $((try * 2)); fi
  done
  echo "FAIL: hdiutil $1 did not succeed" >&2
  return 1
}
