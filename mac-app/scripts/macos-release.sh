#!/usr/bin/env bash
# Run from mac-app. The workflow serializes uploads for each tag.
set -euo pipefail
case "${1:-}" in
  check-tag)
    version=$(node -p "require('./package.json').version")
    if [[ "$GITHUB_REF_NAME" != "v$version" || ! "$GITHUB_REF_NAME" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
      echo "Release tag must match v$version (vMAJOR.MINOR.PATCH)." >&2
      exit 1
    fi
    ;;
  sign)
    : "${CSC_LINK:?}" "${CSC_KEY_PASSWORD:?}" "${APPLE_API_KEY_P8:?}" "${APPLE_API_KEY_ID:?}" "${APPLE_API_ISSUER:?}"
    keys=$(mktemp -d "${RUNNER_TEMP:?}/effort-sign.XXXXXXXX")
    trap 'rm -rf "$keys"' EXIT
    (
      umask 077
      printf '%s' "$CSC_LINK" | base64 -D > "$keys/developer-id.p12"
      printf '%s\n' "$APPLE_API_KEY_P8" > "$keys/AuthKey.p8"
    )
    unset APPLE_API_KEY_P8
    export CSC_LINK="$keys/developer-id.p12" APPLE_API_KEY="$keys/AuthKey.p8"
    pnpm exec electron-builder --mac dmg --arm64 --publish never -c.forceCodeSigning=true -c.mac.notarize=true -c.dmg.sign=true
    dmg="dist/Effort-${GITHUB_REF_NAME#v}-arm64.dmg"
    xcrun notarytool submit "$dmg" --key "$APPLE_API_KEY" --key-id "$APPLE_API_KEY_ID" --issuer "$APPLE_API_ISSUER" \
      --wait --output-format json | jq -e '.status == "Accepted"'
    xcrun stapler staple "$dmg"
    ;;
  upload)
    # Authenticated listing includes drafts. An API failure must never look like an absent tag.
    draft=$(gh api --paginate "repos/$GITHUB_REPOSITORY/releases" |
      jq -r --arg tag "$GITHUB_REF_NAME" '.[] | select(.tag_name == $tag) | .draft')
    case "$draft" in
      '') gh release create "$GITHUB_REF_NAME" --draft --verify-tag --title "$GITHUB_REF_NAME" --generate-notes ;;
      true) ;;
      false) echo "Release $GITHUB_REF_NAME is already published." >&2; exit 1 ;;
      *) echo "Ambiguous release state for $GITHUB_REF_NAME." >&2; exit 1 ;;
    esac
    gh release upload "$GITHUB_REF_NAME" "dist/Effort-${GITHUB_REF_NAME#v}-arm64.dmg" --clobber
    ;;
  *) echo 'Expected check-tag, sign or upload.' >&2; exit 2 ;;
esac
