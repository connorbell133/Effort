#!/usr/bin/env bash
# Run from mac-app. The workflow serializes uploads for each tag.
set -euo pipefail
release_files() {
  local stem="Effort-${RELEASE_TAG#v}-arm64"
  (cd dist && shasum -a 256 "$stem.dmg" "$stem.zip" "$stem.zip.blockmap" latest-mac.yml)
}
case "${1:-}" in
  checksums) release_files ;;
  verify-architectures)
    while IFS= read -r binary; do
      lipo "$binary" -verify_arch arm64
    done
    ;;
  check-tag)
    version=$(node -p "require('./package.json').version")
    if [[ "$RELEASE_TAG" != "v$version" || ! "$RELEASE_TAG" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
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
    pnpm exec electron-builder --mac dmg zip --arm64 --publish never -c.forceCodeSigning=true -c.mac.notarize=true -c.dmg.sign=true
    dmg="dist/Effort-${RELEASE_TAG#v}-arm64.dmg"
    xcrun notarytool submit "$dmg" --key "$APPLE_API_KEY" --key-id "$APPLE_API_KEY_ID" --issuer "$APPLE_API_ISSUER" \
      --wait --output-format json | jq -e '.status == "Accepted"'
    xcrun stapler staple "$dmg"
    ;;
  upload)
    manifest=$(release_files)
    checksum=$(printf '%s\n' "$manifest" | shasum -a 256)
    if [[ ${checksum%% *} != "${VERIFIED_SET_SHA256:?}" ]]; then
      echo "Downloaded release files differ from the verified package job." >&2
      exit 1
    fi
    # Authenticated listing includes drafts. An API failure must never look like an absent tag.
    draft=$(gh api --paginate "repos/$GITHUB_REPOSITORY/releases" |
      jq -r --arg tag "$RELEASE_TAG" '.[] | select(.tag_name == $tag) | .draft')
    receipt="<!-- verified-set-sha256 $VERIFIED_SET_SHA256 -->"
    case "$draft" in
      '') gh release create "$RELEASE_TAG" --draft --verify-tag --target "${GITHUB_SHA:?}" --title "$RELEASE_TAG" --generate-notes \
            --notes "$receipt" || echo "Creation unconfirmed; checking the draft." >&2 ;;
      true) ;;
      false) echo "Release $RELEASE_TAG is already published." >&2; exit 1 ;;
      *) echo "Ambiguous release state for $RELEASE_TAG." >&2; exit 1 ;;
    esac
    names=$(jq -Rn '[inputs | split("  ")[1]]' <<< "$manifest")
    snapshot() {
      gh release view "$RELEASE_TAG" --json tagName,isDraft,isPrerelease,targetCommitish,assets,body |
        jq -e --argjson names "$names" '
          [.assets[].name] as $found |
          if ($found - $names | length) > 0 or ($found | unique | length) != ($found | length)
          then error("Unexpected or duplicate draft assets. Preserved for inspection.") else . end'
    }
    tag_check="$(dirname "$0")/../../.github/scripts/macos_release.py"
    draft_asset() {
      printf '%s\n' "$1" |
        jq -er --arg tag "$RELEASE_TAG" --arg name "$name" --arg sha "${GITHUB_SHA:?}" '
          if .tagName != $tag or .isDraft != true or .isPrerelease != false or .targetCommitish != $sha then error("Release " + $tag + " is published or no longer matches the tag") else . end |
          [.assets[] | select(.name == $name)] |
          if length == 0 then "absent"
          elif length == 1 and .[0].state == "uploaded" and (.[0].digest // "" | test("^sha256:[a-f0-9]{64}$"))
            then .[0].digest
          else error("Cannot verify existing " + $name + " (incomplete, ambiguous or missing SHA-256). Preserved for inspection.")
          end'
    }
    verify_receipt() {
      if ! jq -e --arg receipt "$receipt" '(.body // "" | split("\n") | index($receipt)) != null' <<< "$release" >/dev/null; then
        echo "Draft belongs to a different verified package. Retry the original draft job." >&2
        return 1
      fi
    }
    verify_digest() {
      if [[ $existing != "sha256:$digest" ]]; then
        echo "$name on the draft: $existing. Verified candidate: sha256:$digest. Retry the original draft job or cut a new version." >&2
        exit 1
      fi
    }
    # Detect conflicting assets anywhere in the set before adding a missing file.
    release=$(snapshot)
    while read -r digest name; do
      existing=$(draft_asset "$release")
      if [[ $existing != absent ]]; then verify_digest; fi
    done <<< "$manifest"
    verify_receipt
    while read -r digest name; do
      release=$(snapshot)
      existing=$(draft_asset "$release")
      if [[ $existing == absent ]]; then
        verify_receipt
        python3 "$tag_check" verify-tag
        gh release upload "$RELEASE_TAG" "dist/$name" || echo "Upload unconfirmed; checking the draft." >&2
        release=$(snapshot)
        existing=$(draft_asset "$release")
      fi
      verify_digest
    done <<< "$manifest"
    release=$(snapshot)
    verify_receipt
    while read -r digest name; do
      existing=$(draft_asset "$release")
      verify_digest
    done <<< "$manifest"
    python3 "$tag_check" verify-tag
    while read -r digest name; do
      echo "Confirmed $name on draft $RELEASE_TAG: sha256:$digest"
    done <<< "$manifest"
    ;;
  *) echo 'Expected check-tag, sign, verify-architectures, checksums or upload.' >&2; exit 2 ;;
esac
