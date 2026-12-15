#!/usr/bin/env bash
# Run from apps/desktop. The workflow serializes uploads for each tag.
set -euo pipefail
rc=false
[[ ${RELEASE_TAG:-} != *-rc.* ]] || rc=true
release_files() {
  local stem="Effort-${RELEASE_TAG#v}-arm64"
  local files=("$stem.dmg")
  if [[ $rc == false ]]; then files+=("$stem.zip" "$stem.zip.blockmap" latest-mac.yml); fi
  (cd dist && shasum -a 256 "${files[@]}")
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
    # Never trace this step, and keep electron-builder's debug output (full commands and config) off.
    set +x
    unset DEBUG
    (
      umask 077
      printf '%s' "$CSC_LINK" | base64 --decode > "$keys/developer-id.p12"
      # Prefer the key as one base64 line: Actions masks single-line secrets most reliably.
      # A multiline PEM secret is still accepted.
      case "$APPLE_API_KEY_P8" in
        -----BEGIN*) printf '%s\n' "$APPLE_API_KEY_P8" ;;
        *) printf '%s' "$APPLE_API_KEY_P8" | base64 --decode ;;
      esac > "$keys/AuthKey.p8"
    )
    # The decoded key lines are not registered secrets until masked.
    while IFS= read -r line || [[ -n $line ]]; do
      line=${line%$'\r'}
      if [[ -n $line && $line != -----* ]]; then printf '::add-mask::%s\n' "$line"; fi
    done < "$keys/AuthKey.p8"
    unset APPLE_API_KEY_P8 line
    export CSC_LINK="$keys/developer-id.p12" APPLE_API_KEY="$keys/AuthKey.p8"
    targets=(--mac dmg zip)
    if [[ $rc == true ]]; then targets=(--mac dmg "-c.extraMetadata.version=${RELEASE_TAG#v}"); fi
    pnpm exec electron-builder "${targets[@]}" --arm64 --publish never -c.forceCodeSigning=true -c.mac.notarize=true -c.dmg.sign=true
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
    tag_check="$(dirname "$0")/../../../.github/scripts/macos_release.py"
    if [[ $rc == true ]]; then
      TAG_OID=$(python3 "$tag_check" bind-rc)
      export TAG_OID
    fi
    # Authenticated listing includes drafts. An API failure must never look like an absent tag.
    draft=$(gh api --paginate "repos/$GITHUB_REPOSITORY/releases" |
      jq -r --arg tag "$RELEASE_TAG" '.[] | select(.tag_name == $tag) | .draft')
    receipt="<!-- verified-set-sha256 $VERIFIED_SET_SHA256 -->"
    flags=(--generate-notes)
    if [[ $rc == true ]]; then
      flags=(--prerelease --latest=false)
      receipt="<!-- verified-set-sha256 $VERIFIED_SET_SHA256 tag-oid ${TAG_OID:?} -->"
    fi
    case "$draft" in
      '') gh release create "$RELEASE_TAG" --draft --verify-tag --target "${GITHUB_SHA:?}" --title "$RELEASE_TAG" "${flags[@]}" \
            --notes "$receipt" || echo "Creation unconfirmed; checking the draft." >&2 ;;
      true) ;;
      false) if [[ $rc == false ]]; then echo "Release $RELEASE_TAG is already published." >&2; exit 1; fi ;;
      *) echo "Ambiguous release state for $RELEASE_TAG." >&2; exit 1 ;;
    esac
    names=$(jq -Rn '[inputs | split("  ")[1]]' <<< "$manifest")
    release_id=null
    snapshot() {
      gh release view "$RELEASE_TAG" --json databaseId,tagName,isDraft,isPrerelease,targetCommitish,assets,body |
        jq -e --argjson names "$names" --argjson id "$release_id" '
          if $id != null and .databaseId != $id then error("Release ID changed during upload.") else . end |
          [.assets[].name] as $found |
          if ($found - $names | length) > 0 or ($found | unique | length) != ($found | length)
          then error("Unexpected or duplicate draft assets. Preserved for inspection.") else . end'
    }
    draft_asset() {
      printf '%s\n' "$1" |
        jq -er --argjson rc "$rc" --arg tag "$RELEASE_TAG" --arg name "$name" --arg sha "${GITHUB_SHA:?}" '
          if .tagName != $tag or (.isDraft != true and ($rc | not)) or .isPrerelease != $rc or .targetCommitish != $sha then error("Release " + $tag + " is published or no longer matches the tag") else . end |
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
    if [[ $rc == true ]]; then release_id=$(jq -er '.databaseId | numbers' <<< "$release"); fi
    while read -r digest name; do
      existing=$(draft_asset "$release")
      if [[ $existing != absent ]]; then verify_digest; fi
    done <<< "$manifest"
    verify_receipt
    while read -r digest name; do
      release=$(snapshot)
      existing=$(draft_asset "$release")
      if [[ $existing == absent ]]; then
        jq -e '.isDraft' <<< "$release" >/dev/null
        verify_receipt
        python3 "$tag_check" verify-tag
        if [[ $rc == true ]]; then
          gh api --method POST -H 'Content-Type: application/octet-stream' --input "dist/$name" \
            "https://uploads.github.com/repos/$GITHUB_REPOSITORY/releases/$release_id/assets?name=$name" >/dev/null ||
            echo "Upload unconfirmed; checking the draft." >&2
        else
          gh release upload "$RELEASE_TAG" "dist/$name" || echo "Upload unconfirmed; checking the draft." >&2
        fi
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
    if [[ $rc == true ]]; then
      if jq -e '.isDraft' <<< "$release" >/dev/null; then
        gh api --method PATCH "repos/$GITHUB_REPOSITORY/releases/$release_id" -F draft=false -F prerelease=true -f make_latest=false >/dev/null ||
          echo "Publication unconfirmed; checking the prerelease." >&2
      fi
      release=$(snapshot)
      jq -e '.isDraft == false' <<< "$release" >/dev/null
      verify_receipt
      read -r digest name <<< "$manifest"
      existing=$(draft_asset "$release")
      verify_digest
      python3 "$tag_check" verify-tag
    fi
    while read -r digest name; do
      echo "Confirmed $name on $RELEASE_TAG: sha256:$digest"
    done <<< "$manifest"
    ;;
  *) echo 'Expected check-tag, sign, verify-architectures, checksums or upload.' >&2; exit 2 ;;
esac
