# Release Effort for Apple Silicon

The desktop version comes from `mac-app/package.json`. An increase on `main` creates an annotated tag such as `v0.1.0` on the landed commit and builds the DMG installer, a ZIP of the same signed app, its ZIP blockmap, and `latest-mac.yml`. The workflow uploads all four files to a draft GitHub Release. A maintainer downloads and tests the draft before publishing it.

## Install and update Effort

Download the signed Apple Silicon DMG, quit Effort when ready, and replace the app in Applications. Installations that predate the updater need this manual replacement once. Use the first official signed DMG to move from a local ad hoc build to the signed release series. The replacement keeps the existing app identity, profile and Rex configuration.

The packaged desktop checks the public stable GitHub release at startup and every four hours. Choose **Effort → Check for Updates…** for an immediate result, including when offline or before the first public release. A newer version appears above sidebar Settings. Choose **Download update** to fetch and verify the ZIP while working. **Restart to update** starts installation only when selected. **Later** hides the notice for that version across open windows. A manual check, newer version or fresh launch makes it available again. Checks continue after downloading. If a newer release appears, choose whether to download it. If the feed is offline, a previously verified ready update remains available and a manual check explains the connection failure. A failed transfer offers **Retry download**. After an installation error, reopen Effort and try again or install the signed DMG. Source, browser and windowless bridge sessions do not run update checks.

## Build a local DMG

On an Apple Silicon Mac with Xcode command-line tools, Node 24 and pnpm 10.26.2, run these commands from the repository root.

```sh
pnpm --dir mac-app install --frozen-lockfile
pnpm --dir mac-app package:mac
(cd mac-app && bash scripts/verify-macos-dmg.sh --local)
```

The image is in `mac-app/dist/`. Its app has an ad hoc signature for local testing. The verifier mounts the image read-only, checks the app and its bundled architectures, exercises the CLI and native dictation binding, checks the embedded GitHub provider, feed version, ZIP SHA-512 and blockmap, verifies the extracted ZIP app against the mounted app’s code directory hash, prints SHA-256 for all four files and ejects the image. An ad hoc package can exercise discovery and download. In-place release acceptance requires two increasing versions signed with a compatible Developer ID identity.

## Configure release credentials

Set these five **repository Actions secrets** in GitHub under **Settings → Secrets and variables → Actions**. Use a Developer ID Application certificate with its private key and an App Store Connect team API key authorized for notarization. The signing step creates temporary files in a private directory and removes them on exit. [Apple notarization workflow](https://developer.apple.com/documentation/security/customizing-the-notarization-workflow)

| Secret | Expected value |
| --- | --- |
| `CSC_LINK` | Base64 of a password-protected binary PKCS#12 (`.p12`) export containing the Developer ID Application certificate and private key. On macOS, `base64 -i DeveloperID.p12 \| pbcopy` copies the encoded file. |
| `CSC_KEY_PASSWORD` | The nonempty password used to encrypt that `.p12`, as plain text. |
| `APPLE_API_KEY_P8` | The complete multiline PEM text from the team's downloaded `AuthKey_<KEY_ID>.p8`, including the BEGIN and END PRIVATE KEY lines. |
| `APPLE_API_KEY_ID` | The App Store Connect key ID for that `.p8`, typically 10 alphanumeric characters. |
| `APPLE_API_ISSUER` | The team's App Store Connect **Issuer ID** in UUID format. |

The release workflow uses GitHub's Apple Silicon `macos-15` runner. electron-builder signs the app and its nested code with Hardened Runtime, submits the app to Apple, staples it, and signs the DMG. The signing step also submits and staples the finished DMG. Verification checks the Developer ID signatures, arm64 executables, stapled tickets and Gatekeeper assessment for both distributed copies of the app before transferring the release files. The tag and draft jobs each get `contents: write` through the built-in token. The package job uses read-only access. [Runner specifications](https://docs.github.com/en/actions/reference/runners/github-hosted-runners) · [electron-builder v26 macOS settings](https://www.electron.build/v26/docs/mac/)

## Cut the first release

1. Once the release automation is on `main`, dispatch **Prepare macOS release** from `main` with version `0.1.0`. This validates the already-prepared `release/v0.1.0` branch and creates or reuses its version-only PR. Future dispatches create the branch when needed. [Prepare a macOS release](../CONTRIBUTING.md#prepare-a-macos-release)
2. Follow the run summary to the PR. Confirm its repo, head branch, base `main`, and one-line change from `0.0.0` to `0.1.0` in `mac-app/package.json`. Approve its CI runs if prompted, wait for green checks, then review and merge.
3. Open the **macOS release** run for the push to `main`. Its read-only first job compares the manifest versions at the push’s before and after commits. Equal versions skip tagging, packaging and signing, including on workflow installation. The comparison works for direct pushes, squash merges, merge commits and pushes containing multiple commits. A decrease, invalid version or non-fast-forward history fails detection. A branch creation starts no release.
4. For a stable numeric increase, that same run creates or validates an annotated tag on the exact after SHA, even if main moves on. It builds and verifies that commit, then creates the draft containing the DMG, ZIP, ZIP blockmap and update manifest. Manual tag pushes do not start this workflow. The signing job runs only after tag and release preflight.
5. Wait for the draft upload to finish, then verify the browser download and smoke-test the app before publishing. [Verification and publication](#verify-the-github-download-and-publish)

## Publish a release candidate

When ready to distribute a public candidate, choose a future stable version and a positive RC number. For example, with stable at `0.1.2`, this command publishes `v0.1.3-rc.1` after verification.

```sh
gh workflow run macos-release.yml --ref main -f rc_version=0.1.3-rc.1
```

The dispatch pins the main commit selected by GitHub, reserves an annotated tag at that SHA, and sets electron-builder's package version for this build only. The package job signs, notarizes, staples and verifies the DMG, including the mounted app's identifier, plist version, embedded package version, runtime and update provider. The upload job checks the verified SHA-256, adds only the DMG to a prerelease draft, and publishes it with `make_latest=false`. The source manifest stays at its stable version. Stable clients continue checking GitHub's latest stable release.

Give testers the direct asset URL, tag, source SHA and DMG SHA-256 from the package log. For the example above the URL is `https://github.com/connorbell133/Effort/releases/download/v0.1.3-rc.1/Effort-0.1.3-rc.1-arm64.dmg`. Compare the downloaded digest using `shasum -a 256`. Install manually in a separate macOS account or test machine because the RC shares the production app identity and profile. Check the version in **About Effort**. Install subsequent RCs manually.

After a transfer or publication failure, rerun only the original **draft** job using the commands below. It reuses the verified Actions artifact and checks the draft receipt, tag object, source SHA and asset digest. A matching published RC succeeds without replacing files. A changed source, mismatched receipt or conflicting asset requires a new RC number. If the artifact for a partial draft has expired, leave it for inspection and dispatch a new number. To ship stable, follow the version PR and stable draft process above.

## Retry a draft upload

Open **Actions → macOS release** and select the original main-push run for the version. Record the four filenames and SHA-256 values from **package → Verify distributed image and bundled runtime**. The logged digests cover the final signed and stapled DMG and the exact update files. Each package attempt saves its own Actions artifact. The draft job downloads that artifact by ID and checks the complete filename-and-digest manifest against the verification step’s digest before it touches the release.

If the transfer failed, open **draft** in that same run and choose **Re-run this job**. From the repository checkout, the equivalent commands are below. Set `run_id` to the number in the original workflow run URL. [GitHub CLI job reruns](https://cli.github.com/manual/gh_run_rerun)

```sh
draft_job=$(gh run view "$run_id" --json jobs --jq '.jobs[] | select(.name == "draft") | .databaseId')
gh run rerun --job "$draft_job"
```

The draft records the landed SHA and the verified manifest digest in an HTML comment in its release notes. Keep the comment while the release is in draft. A full rerun recognizes a complete matching draft and skips signing again. A different tag object type or commit, a mismatched release target, a prerelease, or an existing published release stops preflight. For a partial draft containing only expected assets, retry the original upload job. An unexpected or duplicate asset requires inspection. The workflow preserves it and stops before adding missing files. Leave that draft unpublished and cut a new version if the existing asset set cannot be verified.

Rerunning only **draft** reuses the successful package job's verified bytes while the Actions artifact is retained. Rerunning **package** signs and staples again and can produce different bytes for the same tag. On a draft, an absent asset is uploaded, and each already uploaded file with the same SHA-256 succeeds without a write. A conflicting digest or incomplete asset stops the job and preserves the existing asset.

If digests conflict, read the stored asset digest with `gh release view v0.1.0 --json assets --jq '.assets[] | select(.name == "Effort-0.1.0-arm64.dmg") | .digest'`. Match that value to the originating package attempt's verification log. The signed DMG digest from that **package** attempt is the reference for the browser download. A newer rebuild's checksum or the Actions archive checksum cannot establish the original DMG's provenance. If the draft is missing any file and the original artifact has expired, use a new version. Also use a new version when the stored bytes have unknown provenance or need to change.

Wait for **draft** to finish before publishing. The job checks draft status immediately before an upload and checks the release and asset again afterward. GitHub's upload request has no draft-only precondition. On a mutable release, a person publishing between the check and the request can cause an absent asset to be added after publication. A detected publication fails the job. The workflow rejects unexpected asset names before filling a partial draft. It uploads metadata last and verifies all four digests. It rechecks the reserved tag object before each asset write and at completion. If the tag moves during an upload, the job fails and leaves any accepted bytes in place for inspection. Existing assets are never deleted or replaced by this workflow.

## Verify the GitHub download and publish

1. On an Apple Silicon Mac, sign in to GitHub with access to the draft, open the draft in **Releases**, and download its DMG with a browser. Compare `shasum -a 256 ~/Downloads/Effort-0.1.0-arm64.dmg` with the SHA-256 from the originating **package** verification step and the confirmed draft asset.
2. Open the DMG in Finder, drag **Effort** into **Applications**, eject the image, and launch **/Applications/Effort.app** normally. Confirm macOS accepts the download with Gatekeeper enabled.
3. Have Rex running and sign in to Claude Code or Codex. In Effort, use **Settings → Setup → Check again** to verify the Rex link. Choose **Add project…** and open an existing local checkout.
4. Choose **New effort +**, enter a fresh effort name and the absolute checkout path, select your signed-in harness, and click **Start effort**. Ask it to identify the project's test command. Verify the response and switch to **Terminal** to confirm the block is live.
5. Compare all four draft asset digests with the verification log. Before the first public release, complete the signed rehearsal below.
6. If those checks pass, review the release notes and click **Publish release** in GitHub as a stable release marked latest. This makes the ZIP available to installed clients at their next check. Leave the release in draft while investigating any failure.

## Rehearse a signed upgrade before public release

1. Use a separate **public test repository** and an isolated Mac profile. In the test repository only, set `publish.owner` and `publish.repo` in `mac-app/electron-builder.yml` to that repository's exact owner and name. Keep `provider: github`, `private: false`, and the existing app ID. In the same test-only commit, change the two expected owner/repo string literals in the verifier's `Incorrect public update provider` assertion to those exact values. Retain the assertion and all signature and integrity checks. The production checkout and its verifier continue to require `connorbell133/Effort`.
2. Configure the test repository's signing secrets. Build **both A and a higher B** from commits containing the test provider configuration, using the main-push workflow above and the same Developer ID signing identity for both. The builder embeds the repository before signing. Publish A as the latest stable release **in the test repository**. Keep B in draft.
3. For each downloaded test DMG, mount it read-only and inspect its app. Also extract each corresponding ZIP with `ditto -x -k` into a new temporary directory and inspect the extracted app. Run the following for each of the four bundle paths, with the test repository supplied explicitly.

   ```sh
   test_repo='YOUR-TEST-OWNER/YOUR-TEST-REPO'
   codesign --verify --deep --strict "$bundle"
   xcrun stapler validate "$bundle"
   ruby -ryaml -e 'owner, repo = ARGV.shift.split("/", 2); config = YAML.safe_load(File.read(ARGV.fetch(0))); abort "Unexpected embedded provider" unless config.values_at("provider", "owner", "repo", "private") == ["github", owner, repo, false]' "$test_repo" "$bundle/Contents/Resources/app-update.yml"
   ```

4. Install A from its verified DMG in Applications. Start a Rex block in a test workspace and note its ID. Check from A while B is draft, then while B is published as a prerelease. A should report it is current in both cases. Mark B stable and latest in the test repository. Check from A again, defer B with **Later**, continue working in the same block, check again and download it. Defer restart, then explicitly choose **Restart to update**. Confirm About shows B, Gatekeeper accepts the installed B with `spctl --assess --type execute --verbose=2 /Applications/Effort.app`, the workspace preferences persist, and the same Rex block reconnects. Check again on B, both online and offline.
