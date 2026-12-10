# Contributing to Effort

Effort coordinates real agent processes, checkouts, and pull requests. A good contribution makes that workflow easier to understand and reliable to operate.

For a bug, [open an issue](https://github.com/connorbell133/Effort/issues) with the steps to reproduce it, expected behavior, actual behavior, and relevant versions. Include whether it happened in Electron, the browser, the CLI, or the terminal Board. Remove credentials and private project content from logs and screenshots.

For a substantial change, describe the problem and intended behavior in an issue before investing in a large implementation.

## Development setup

You need read access to the private Effort repository. Use macOS, Node.js 24, pnpm, and Rex for the live application. Install and authenticate the harness you intend to exercise. GitHub CLI authentication is needed for PR workflows.

From the repository root:

```sh
pnpm --dir mac-app install --frozen-lockfile
export PATH="$PWD/bin:$PATH"
pnpm --dir mac-app dev
```

`dev` runs the Electron development app with live reload. `live` builds and runs the production renderer with rebuilds on source changes. `build` builds once; `start` previews that build.

Use a separate test effort, test checkout, settings directory, and bridge port for experiments that affect agents or state. Avoid running cleanup, retirement, or launch tests against your active working session.

## Checks before a pull request

From the repository root:

```sh
pnpm --dir mac-app typecheck
pnpm --dir mac-app test
pnpm --dir mac-app build

uv run --with 'textual>=8,<9' python -m unittest discover tests
```

Python, uv, and Textual are needed for the legacy reference tests, not the TypeScript runtime.

CI runs the frozen pnpm install, typecheck, build, full TypeScript suite, and Python reference suite on Linux. Exercise live Mac and Rex behavior separately when it changes.

For a logic change, add a focused regression test beside its TypeScript module. Keep tests independent of the developer’s machine: use temporary directories and mock Rex and external services. Keep relevant reference parity coverage in `tests/test_logic.py`.

### Local secret scanning

Install [Gitleaks 8.27.2](https://github.com/gitleaks/gitleaks/releases/tag/v8.27.2) for your platform and put `gitleaks` on `PATH`. From the repository root, install the pre-commit hook into the path Git actually uses.

```sh
hook=$(git rev-parse --git-path hooks/pre-commit) &&
  mkdir -p "$(dirname "$hook")" &&
  (set -C; cat hooks/gitleaks-pre-commit > "$hook") &&
  chmod +x "$hook"
```

If a hook already exists, keep it and add `./hooks/gitleaks-pre-commit || exit $?` before its successful exit. The install leaves Git's hook configuration and other hooks intact. A hook copied to a shared hooks directory applies to every checkout that uses that directory.

The hook scans staged changes and suppresses credential values. Run `sh tests/gitleaks-hook.sh` to check clean commits, unstaged changes, and staged-secret rejection in a temporary repository.

### Maintainer setup for public release

In repository **Settings → Branches**, configure protection for `main`. Require pull requests and require the GitHub Actions status checks named `runtime`, `reference`, and `gitleaks`. The `test` workflow runs those jobs on pull requests and pushes to `main`. Gitleaks scans the commits in the event range and uses all reachable history when the previous commit is unavailable. [GitHub branch protection documentation](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches)

When the repository becomes public, open **Settings → Advanced Security**. Verify that **Secret Protection** and **Secret scanning** alerts are enabled, then enable repository **Push protection** if it is off. Review alerts under the repository’s **Security** tab. [GitHub security settings documentation](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/managing-security-and-analysis-settings-for-your-repository)

## Prepare a macOS release

Open **Actions → Prepare macOS release → Run workflow**, select `main`, and enter the new desktop version, for example `0.1.0`. From a checkout of this repository, the CLI equivalent is:

```sh
gh workflow run prepare-macos-release.yml --ref main -f version=0.1.0
```

Open the run summary and follow its compare link. For `0.1.0`, the head is `release/v0.1.0` and the base is `main`. Review the one-line version change in `mac-app/package.json`, open the PR (or follow the existing PR), wait for CI, and merge it after review. Run one version proposal through merge at a time. Retrying the same version reuses a matching branch. If branch history, its diff, or the package baseline differs, inspect the existing PR against current main. An unrelated manifest edit on main can prevent automatic reuse. Keep using the PR if its diff changes only the requested version and it merges cleanly with passing checks.

Before writing the compare link, the workflow rechecks both branch tips and whether the release tag exists. If main advanced during the run, dispatch again from main. If the tag appeared or the version branch changed, inspect the refs before retrying. The summary records the two verified SHAs. The link follows live branches, so later pushes or tag creation can invalidate that check. Confirm the PR diff and tag availability again before release.

The workflow uses the built-in token with only `contents: write`. A maintainer opens the PR so normal pull request CI runs with the repository’s current Actions settings. GitHub puts CI triggered by a token-created or token-updated PR in an approval-required state. [GitHub token behavior](https://docs.github.com/en/actions/concepts/security/github_token)

Once the tag-driven **macOS release** workflow is present in the reviewed merge commit, tag that exact commit. Replace `PR_NUMBER` with the merged version PR number.

```sh
release_sha=$(gh pr view PR_NUMBER --json mergeCommit --jq '.mergeCommit.oid // empty') &&
  test -n "$release_sha" &&
  git fetch origin main &&
  git merge-base --is-ancestor "$release_sha" FETCH_HEAD &&
  test "$(git show "${release_sha}:mac-app/package.json" | jq -r .version)" = 0.1.0 &&
  git tag -a v0.1.0 "$release_sha" -m "Effort 0.1.0" &&
  git push origin refs/tags/v0.1.0
```

The tag starts the separate build. Verify the downloaded assets from the draft release before publishing it manually.

## Verify the real flow

For behavior involving Rex, exercise the changed flow in an isolated live session. A UI change should be checked in its actual page, including narrow layouts and light/dark appearance when affected.

After building, `node mac-app/scripts/check-runtime.mjs` checks runtime behavior against a private Rex server.

In the PR, say exactly what you ran and what remains unverified. For example, testing a chat view does not establish that a burst, harness switch, or reconnect works.

## Code map

| Area | Location |
| --- | --- |
| CLI entry point | `bin/rex-effort` |
| Engine, model, config, launches, supervision | `mac-app/src/engine/` |
| Electron bridge and harness readers | `mac-app/src/main/` |
| React interface | `mac-app/src/renderer/` |
| Shared app and CLI contract | `mac-app/src/shared/effort.ts` |
| Rex scripting and terminal integration | `rex/`, `rex_effort/*.lua` |
| Built-in profiles, prompts, and finish modes | `starter/` |
| Agent and orchestrator instructions | `skills/` |
| Python parity reference | `rex_effort/*.py`, `tests/` |

Read [AGENTS.md](AGENTS.md) before changing behavior.

## Project conventions

- Use Rex’s terms: **session**, **window**, **block**, **label**, **placed**, **detached**, **host**, and **client**. A folder is a block-label prefix.
- Keep settings in global, project, or effort state outside the repository. Project settings are keyed by host and canonical checkout root.
- Keep built-in defaults in `starter/burst.json` or the effort defaults in `core.ts`. Personal files contain overrides, rather than copies of every default.
- Put messages to agents in configured text, nudges, conventions, or prompt files.
- Document new settings in the [README configuration table](README.md#how-it-works) and [reference](docs/reference.md). Update `skills/rex-effort/SKILL.md` in the same PR as behavior it describes.
- Bump the plugin version in `.claude-plugin/plugin.json` when skills change.
- Preserve third-party attribution, including the T3 Code license notice.

## Pull request notes

Explain the concrete problem, the resulting behavior, and the validation. Include screenshots for visible UI changes and name any platform or harness limits.

A useful description is short and specific:

```text
Problem
What triggers the issue and what users see today.

Change
What users see or can do after this change.

Validation
Tests and live flows exercised, plus anything still unverified.
```

Keep changes focused so reviewers can follow state transitions and failure paths. Never include personal effort state, credentials, transcripts, or provider keys in a PR.

## Licensing

Effort's own code and documentation are licensed under the [MIT License](LICENSE). Preserve the applicable license notices when contributing third-party material.
