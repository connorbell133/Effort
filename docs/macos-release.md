# Release Effort for Apple Silicon

The desktop version comes from `mac-app/package.json`. A tag such as `v0.1.0` builds `Effort-0.1.0-arm64.dmg` and uploads it to a draft GitHub Release. A maintainer downloads and tests the draft before publishing it.

## Build a local DMG

On an Apple Silicon Mac with Xcode command-line tools, Node 24 and pnpm 10.26.2, run these commands from the repository root.

```sh
pnpm --dir mac-app install --frozen-lockfile
pnpm --dir mac-app package:mac
(cd mac-app && bash scripts/verify-macos-dmg.sh --local)
```

The image is in `mac-app/dist/`. Its app has an ad hoc signature for local testing. The verifier mounts the image read-only, checks the app and its bundled architectures, exercises the CLI and native dictation binding, prints the SHA-256, and ejects the image.

## Configure release credentials

Set these five **repository Actions secrets** in GitHub under **Settings → Secrets and variables → Actions**. Use a Developer ID Application certificate with its private key and an App Store Connect team API key authorized for notarization. The signing step creates temporary files in a private directory and removes them on exit. [Apple notarization workflow](https://developer.apple.com/documentation/security/customizing-the-notarization-workflow)

| Secret | Expected value |
| --- | --- |
| `CSC_LINK` | Base64 of a password-protected binary PKCS#12 (`.p12`) export containing the Developer ID Application certificate and private key. On macOS, `base64 -i DeveloperID.p12 \| pbcopy` copies the encoded file. |
| `CSC_KEY_PASSWORD` | The nonempty password used to encrypt that `.p12`, as plain text. |
| `APPLE_API_KEY_P8` | The complete multiline PEM text from the team's downloaded `AuthKey_<KEY_ID>.p8`, including the BEGIN and END PRIVATE KEY lines. |
| `APPLE_API_KEY_ID` | The App Store Connect key ID for that `.p8`, typically 10 alphanumeric characters. |
| `APPLE_API_ISSUER` | The team's App Store Connect **Issuer ID** in UUID format. |

The tag workflow uses GitHub's Apple Silicon `macos-15` runner. electron-builder signs the app and its nested code with Hardened Runtime, submits the app to Apple, staples it, and signs the DMG. The signing step also submits and staples the finished DMG. Verification checks the Developer ID signatures, arm64 executables, stapled tickets and Gatekeeper assessment before transferring the DMG. Only the draft-upload job gets `contents: write`, through the built-in token. [Runner specifications](https://docs.github.com/en/actions/reference/runners/github-hosted-runners) · [electron-builder v26 macOS settings](https://www.electron.build/v26/docs/mac/)

## Cut the first release

After the pipeline is merged, start from a fresh checkout. The first desktop bump is from `0.0.0` to `0.1.0`. Use the normal reviewed PR process for the version change.

```sh
git clone https://github.com/connorbell133/Effort.git
cd Effort
git switch -c release/v0.1.0
(cd mac-app && npm version 0.1.0 --no-git-tag-version --ignore-scripts)
git add mac-app/package.json
git commit -m "Bump Effort for macOS to 0.1.0"
pnpm --dir mac-app install --frozen-lockfile
pnpm --dir mac-app typecheck
pnpm --dir mac-app test
uv run --with 'textual>=8,<9' python -m unittest discover tests
pnpm --dir mac-app package:mac
(cd mac-app && bash scripts/verify-macos-dmg.sh --local)
git push -u origin release/v0.1.0
gh pr create --base main --fill
```

Once the version PR is merged, tag the reviewed release commit. If main has advanced beyond the intended release, switch to the reviewed merge SHA before tagging.

```sh
git switch main
git pull --ff-only origin main
git log -1 --oneline
test "$(node -p "require('./mac-app/package.json').version")" = 0.1.0 &&
  git tag -a v0.1.0 -m "Effort 0.1.0" &&
  git push origin refs/tags/v0.1.0
```

## Retry a draft upload

Open **Actions → macOS release** and select the original run for the tag. Record the DMG filename and SHA-256 from **package → Verify distributed image and bundled runtime**. This hashes the signed and stapled DMG itself. Each package attempt saves its own Actions artifact. The draft job downloads that artifact by ID and checks the DMG against the verification step's SHA-256 before it touches the release.

If the transfer failed, open **draft** in that same run and choose **Re-run this job**. From the repository checkout, the equivalent commands are below. Set `run_id` to the number in the original workflow run URL. [GitHub CLI job reruns](https://cli.github.com/manual/gh_run_rerun)

```sh
draft_job=$(gh run view "$run_id" --json jobs --jq '.jobs[] | select(.name == "draft") | .databaseId')
gh run rerun --job "$draft_job"
```

Rerunning only **draft** reuses the successful package job's verified bytes while the Actions artifact is retained. Rerunning **package** signs and staples again and can produce different bytes for the same tag. On a draft, an absent asset is uploaded, and an already uploaded DMG with the same SHA-256 succeeds without a write. A conflicting digest or incomplete asset stops the job and preserves the existing asset.

If digests conflict, read the stored asset digest with `gh release view v0.1.0 --json assets --jq '.assets[] | select(.name == "Effort-0.1.0-arm64.dmg") | .digest'`. Match that value to the originating package attempt's verification log. The signed DMG digest from that **package** attempt is the reference for the browser download. A newer rebuild's checksum or the Actions archive checksum cannot establish the original DMG's provenance. If the draft is missing its DMG and the original artifact has expired, use a new version. Also use a new version when the stored bytes have unknown provenance or need to change.

Wait for **draft** to finish before publishing. The job checks draft status immediately before an upload and checks the release and asset again afterward. GitHub's upload request has no draft-only precondition. On a mutable release, a person publishing between the check and the request can cause an absent asset to be added after publication. A detected publication fails the job. Existing assets are never deleted or replaced by this workflow.

## Verify the GitHub download and publish

1. On an Apple Silicon Mac, sign in to GitHub with access to the draft, open the draft in **Releases**, and download its DMG with a browser. Compare `shasum -a 256 ~/Downloads/Effort-0.1.0-arm64.dmg` with the SHA-256 from the originating **package** verification step and the confirmed draft asset.
2. Open the DMG in Finder, drag **Effort** into **Applications**, eject the image, and launch **/Applications/Effort.app** normally. Confirm macOS accepts the download with Gatekeeper enabled.
3. Have Rex running and sign in to Claude Code or Codex. In Effort, use **Settings → Setup → Check again** to verify the Rex link. Choose **Add project…** and open an existing local checkout.
4. Choose **New effort +**, enter a fresh effort name and the absolute checkout path, select your signed-in harness, and click **Start effort**. Ask it to identify the project's test command. Verify the response and switch to **Terminal** to confirm the block is live.
5. If those checks pass, review the release notes and click **Publish release** in GitHub. Leave the release in draft while investigating any failure.
