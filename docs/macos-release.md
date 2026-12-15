# Release Effort for Apple Silicon

The desktop version comes from `apps/desktop/package.json`. An increase on `main` creates an annotated tag such as `v0.1.0` on the landed commit and builds the DMG installer, a ZIP of the same signed app, its ZIP blockmap, and `latest-mac.yml`. The workflow uploads all four files to a draft GitHub Release. A maintainer downloads and tests the draft before publishing it.

## Install and update Effort

Download the signed Apple Silicon DMG, quit Effort when ready, and replace the app in Applications. Installations that predate the updater need this manual replacement once. Use the first official signed DMG to move from a local ad hoc build to the signed release series. The replacement keeps the existing app identity, profile and Rex configuration.

The packaged desktop checks the public stable GitHub release at startup and every four hours. Choose **Effort → Check for Updates…** for an immediate result, including when offline or before the first public release. A newer version appears above sidebar Settings. Choose **Download update** to fetch and verify the ZIP while working. **Restart to update** starts installation only when selected. **Later** hides the notice for that version across open windows. A manual check, newer version or fresh launch makes it available again. Checks continue after downloading. If a newer release appears, choose whether to download it. If the feed is offline, a previously verified ready update remains available and a manual check explains the connection failure. A failed transfer offers **Retry download**. After an installation error, reopen Effort and try again or install the signed DMG. Source, browser and windowless bridge sessions do not run update checks.

## Build a local DMG

On an Apple Silicon Mac with Xcode command-line tools, Node 24 and pnpm 10.26.2, run these commands from the repository root.

```sh
pnpm --dir apps/web install --frozen-lockfile
pnpm --dir apps/desktop install --frozen-lockfile
pnpm --dir apps/desktop package:mac
(cd apps/desktop && bash scripts/verify-macos-dmg.sh --local)
```

The image is in `apps/desktop/dist/`. Its app has an ad hoc signature for local testing. The verifier mounts the image read-only, checks the app and its bundled architectures, exercises the CLI and native dictation binding, checks the embedded GitHub provider, feed version, ZIP SHA-512 and blockmap, verifies the extracted ZIP app against the mounted app’s code directory hash, prints SHA-256 for all four files and ejects the image. An ad hoc package can exercise discovery and download. In-place release acceptance requires two increasing versions signed with a compatible Developer ID identity.

## Configure release credentials

The stable signing step reads these five Actions secrets. Existing installations use repository scope. Use a Developer ID Application certificate with its private key and an App Store Connect team API key authorized for notarization. The signing step creates temporary files in a private directory and removes them on exit. [Apple notarization workflow](https://developer.apple.com/documentation/security/customizing-the-notarization-workflow)

| Secret | Expected value |
| --- | --- |
| `CSC_LINK` | Base64 of a password-protected binary PKCS#12 (`.p12`) export containing the Developer ID Application certificate and private key. On macOS, `base64 -i DeveloperID.p12 \| pbcopy` copies the encoded file. |
| `CSC_KEY_PASSWORD` | The nonempty password used to encrypt that `.p12`, as plain text. |
| `APPLE_API_KEY_P8` | Base64 of the team's downloaded `AuthKey_<KEY_ID>.p8`, as one line. The signing step still accepts the multiline PEM text, but GitHub masks single-line secrets more reliably. |
| `APPLE_API_KEY_ID` | The App Store Connect key ID for that `.p8`, typically 10 alphanumeric characters. |
| `APPLE_API_ISSUER` | The team's App Store Connect **Issuer ID** in UUID format. |

Set each value straight from its file or a prompt, so it never passes through the clipboard or shell history. Run these on the Mac that holds the files, and drop `--env macos-release` and the `RC_` prefix for the stable names.

```sh
repo=connorbell133/Effort
base64 -i DeveloperID.p12 | gh secret set RC_CSC_LINK --env macos-release --repo "$repo"
base64 -i AuthKey_KEYID.p8 | gh secret set RC_APPLE_API_KEY_P8 --env macos-release --repo "$repo"
gh secret set RC_CSC_KEY_PASSWORD --env macos-release --repo "$repo"   # prompts without echoing
gh secret set RC_APPLE_API_KEY_ID --env macos-release --repo "$repo"
gh secret set RC_APPLE_API_ISSUER --env macos-release --repo "$repo"
```

Only the sign step receives the values. It does not trace commands, clears electron-builder's `DEBUG` output, and registers each decoded line of the API key with `::add-mask::` before any tool runs. Uploaded artifacts hold only the signed DMG, ZIP and update manifest. [Using secrets in GitHub Actions](https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/use-secrets)

The release workflow uses GitHub's Apple Silicon `macos-15` runner. electron-builder signs the app and its nested code with Hardened Runtime, submits the app to Apple, staples it, and signs the DMG. The signing step also submits and staples the finished DMG. Verification checks the Developer ID signatures, arm64 executables, stapled tickets and Gatekeeper assessment for both distributed copies of the app before transferring the release files. The tag and draft jobs each get `contents: write` through the built-in token. The package job uses read-only access. [Runner specifications](https://docs.github.com/en/actions/reference/runners/github-hosted-runners) · [electron-builder v26 macOS settings](https://www.electron.build/v26/docs/mac/)

## Cut the first release

1. Once the release automation is on `main`, dispatch **Prepare macOS release** from `main` with version `0.1.0`. This validates the already-prepared `release/v0.1.0` branch and creates or reuses its version-only PR. Future dispatches create the branch when needed. [Prepare a macOS release](../CONTRIBUTING.md#prepare-a-macos-release)
2. Follow the run summary to the PR. Confirm its repo, head branch, base `main`, and one-line change from `0.0.0` to `0.1.0` in `apps/desktop/package.json`. Approve its CI runs if prompted, wait for green checks, then review and merge.
3. Open the **macOS release** run for the push to `main`. Its read-only first job compares the manifest versions at the push’s before and after commits. Equal versions skip tagging, packaging and signing, including on workflow installation. The comparison works for direct pushes, squash merges, merge commits and pushes containing multiple commits. A decrease, invalid version or non-fast-forward history fails detection. A branch creation starts no release.
4. For a stable numeric increase, that same run creates or validates an annotated tag on the exact after SHA, even if main moves on. It builds and verifies that commit, then creates the draft containing the DMG, ZIP, ZIP blockmap and update manifest. Manual tag pushes do not start this workflow. The signing job runs only after tag and release preflight.
5. Wait for the draft upload to finish, then verify the browser download and smoke-test the app before publishing. [Verification and publication](#verify-the-github-download-and-publish)

## Publish a release candidate

Before the first dispatch, the maintainer must provision the `macos-release` environment in **Settings → Environments**. Choose **Selected branches and tags** with exactly one branch rule named `main` and no tag rules. In that environment only, provision the five signing inputs above with the prefix `RC_` (for example, `RC_CSC_LINK`). The RC step selects those distinct names. Missing inputs stop signing. Verify the branch rule and environment secret **names** using these read-only commands.

```sh
repo=connorbell133/Effort
gh api "repos/$repo/environments/macos-release" --jq .deployment_branch_policy
gh api "repos/$repo/environments/macos-release/deployment-branch-policies" --jq '.branch_policies[] | [.type,.name]'
gh secret list --env macos-release --repo "$repo"
gh secret list --repo "$repo"
```

Protecting main and checking its SHA constrain the reviewed workflow. While the five unprefixed inputs exist at repository scope, writers who can change workflow code remain trusted with the stable signing identity. For a main-only boundary across both paths, provision the unprefixed stable inputs in the same protected environment, verify their names and a separately authorized stable signing run, then retire their repository copies. Confirm the RC names exist only in the environment and check for organization secrets granting equivalent access. The existing stable workflow can continue using its repository inputs during that cutover. [GitHub environment protection](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments)

Choose a future stable version and a positive candidate number. For example, while stable is `0.1.2`, this command starts a public candidate.

```sh
gh workflow run macos-release.yml --ref main -f rc_version=0.1.3-rc.1
```

GitHub pins main's SHA at dispatch. The workflow verifies the signing environment's branch policy and confirms that SHA is still in main's history. Before packaging, a create-only protected tag such as `v0.1.3-rc.1-allocation` reserves the number for the original Actions run and its first attempt. A fresh dispatch finding that reservation cannot sign the same number again, even if the original run ended between artifact upload and release creation. electron-builder sets the version only in the package. The verifier checks the mounted app's identity, plist and embedded versions, signature, tickets, runtime and update provider. After the signed DMG has a verified Actions artifact, the upload job creates an annotated tag on the source SHA recording the run ID, artifact ID and verified filename-and-SHA-256 manifest digest. Keep update/deletion protection enabled for both tag names. Only the release tag gets a download URL.

Give testers the tag, source SHA, DMG SHA-256 from the original **package** job and the direct asset link, for example `https://github.com/connorbell133/Effort/releases/download/v0.1.3-rc.1/Effort-0.1.3-rc.1-arm64.dmg`. Verify the download with `shasum -a 256`. Test in a separate macOS account or machine because the RC shares the stable app identity and profile. Install each RC manually and check **About Effort**. Only the DMG is attached to the prerelease, published with `make_latest=false`.

### Recover a candidate upload

After an interrupted transfer or publication, use the original **workflow_dispatch** run. Read its ID, artifact ID and digest from the annotated tag (`git fetch origin refs/tags/v0.1.3-rc.1 && git cat-file -p FETCH_HEAD`), or read the original run ID from the protected `-allocation` tag if the release tag is missing. If the package job succeeded, retry only its dependent draft job. If the package failed or the verified artifact is unavailable, use a new number. Confirm its **package** log's one DMG digest, then rerun its **draft** job.

```sh
draft_job=$(gh run view "$run_id" --json jobs --jq '.jobs[] | select(.name == "draft") | .databaseId')
gh run rerun --job "$draft_job"
```

The job downloads the immutable original artifact by ID and verifies the manifest against the independent package output and protected tag. It can restore a missing draft using only those bytes. A new dispatch verifies a complete public RC against the protected tag and skips signing. Missing or conflicting release data stops it before another build. If original artifact recovery fails or the tag conflicts, investigate and use a fresh RC number.

Give the workflow exclusive control of its draft until publication and readback finish. Asset upload and publication use the pinned release ID. GitHub's release PATCH has no documented condition on asset digests. An intervening maintainer edit can therefore become public before readback detects it. If final verification fails after publication, stop distribution, alert testers, inspect the release ID and original package digest, and issue a fresh RC number for corrected bytes. [GitHub update-release API](https://docs.github.com/en/rest/releases/releases#update-a-release)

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

For the first release with the isolated engine, rehearse the forward app replacement at the same installation path while the old daemon stays running. Check fresh worker operations and preserved receipts. The new bundle carries compatibility links for the old runtime paths. Before rolling back to a package that predates the isolated engine, gracefully stop the owning daemon and verify it releases its local socket. Restart against the existing state after the app swap. Use **Check request** to reconcile any uncertain launch before trying again.

Run the file storage drill to check shared host state with both executable revisions. The signed rehearsal below checks app installation and reconnects an existing Rex block. [File storage upgrade and rollback drill](burst-launch-baseline.md#file-storage-upgrade-and-rollback-drill).

1. Use a separate **public test repository** and an isolated Mac profile. In the test repository only, set `publish.owner` and `publish.repo` in `apps/desktop/electron-builder.yml` to that repository's exact owner and name. Keep `provider: github`, `private: false`, and the existing app ID. In the same test-only commit, change the two expected owner/repo string literals in the verifier's `Incorrect public update provider` assertion to those exact values. Retain the assertion and all signature and integrity checks. The production checkout and its verifier continue to require `connorbell133/Effort`.
2. Configure the test repository's signing secrets. Build **both A and a higher B** from commits containing the test provider configuration, using the main-push workflow above and the same Developer ID signing identity for both. The builder embeds the repository before signing. Publish A as the latest stable release **in the test repository**. Keep B in draft.
3. For each downloaded test DMG, mount it read-only and inspect its app. Also extract each corresponding ZIP with `ditto -x -k` into a new temporary directory and inspect the extracted app. Run the following for each of the four bundle paths, with the test repository supplied explicitly.

   ```sh
   test_repo='YOUR-TEST-OWNER/YOUR-TEST-REPO'
   codesign --verify --deep --strict "$bundle"
   xcrun stapler validate "$bundle"
   ruby -ryaml -e 'owner, repo = ARGV.shift.split("/", 2); config = YAML.safe_load(File.read(ARGV.fetch(0))); abort "Unexpected embedded provider" unless config.values_at("provider", "owner", "repo", "private") == ["github", owner, repo, false]' "$test_repo" "$bundle/Contents/Resources/app-update.yml"
   ```

4. Install A from its verified DMG in Applications. Start a Rex block in a test workspace and note its ID. Check from A while B is draft, then while B is published as a prerelease. A should report it is current in both cases. Mark B stable and latest in the test repository. Check from A again, defer B with **Later**, continue working in the same block, check again and download it. Defer restart, then explicitly choose **Restart to update**. Confirm About shows B, Gatekeeper accepts the installed B with `spctl --assess --type execute --verbose=2 /Applications/Effort.app`, the workspace preferences persist, and the same Rex block reconnects. Check again on B, both online and offline.

## Signed upgrade verification record

**14 December 2026 · Hold.** EFT-200 remains open. The available rehearsal environment ran Linux x86-64, and the Mac packaging evidence used an ad hoc signed app and scripted Rex. The signed upgrade needs the authorized previous and candidate builds and an isolated Apple Silicon Mac with working Rex and a signed-in harness. [EFT-200](https://linear.app/connorbell/issue/EFT-200/rehearse-a-signed-mac-upgrade-and-rollback-with-a-live-agent) · [Mounted macOS packaging evidence](https://github.com/connorbell133/Effort/actions/runs/49196647107/job/151344138756)

| Trial | Previous build | Candidate build | Evidence |
| --- | --- | --- | --- |
| Linux package and state fixtures | Milestone 8 source `a994ca5bb717c9481df67f7d15ec6cd0f13cd87c` for client compatibility | Fixture-specific revisions and archive digests | Scripted Rex and temporary Git exercised shared ownership, receipt recovery and state preservation. [Installed client acceptance](installed-client-acceptance.md) |
| Mounted Mac package preflight | — | Ad hoc package from the EFT-192 preflight for PR #189 | The image mounted and passed the packaging verifier. [Build and run details](https://github.com/connorbell133/Effort/pull/189) |
| Authorized signed forward replacement and rollback | Build ID, source SHA and signed archive digest pending | Build ID, source SHA and signed archive digest pending | Live Mac rehearsal pending. |

Complete the signed record after the combined artifact rehearsal in [EFT-199](installed-client-acceptance.md). Record sanitized evidence for these observations on the isolated Mac.

- Verify both authorized packages against their originating build records. Capture build IDs, full source SHAs, signed archive SHA-256 digests, signature and notarization checks, and the macOS and Rex versions.
- Record the pre-upgrade owner PID, live block, request and work round identities, queued entries, and checksums of disposable uncommitted work. Keep the prior owner running through the forward replacement. Verify settings, Board, the live block, a real harness first turn, queued and immediate launches, and the installed headless entry point. Confirm one Rex creation for the test request.
- Stop the owner and confirm it releases the socket before restoring the prior executable against the current state. Compare the same identities and file checksums after downgrade. Resolve any uncertain receipt against the original request before submitting again.
- Link sanitized evidence, note deviations and record a go or hold recommendation for the rehearsal. Distribution approval is a separate decision.
