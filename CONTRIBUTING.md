# Contributing to Effort

Effort coordinates real agent processes, checkouts, and pull requests. A good contribution makes that workflow easier to understand and reliable to operate.

For a bug, [open an issue](https://github.com/connorbell133/Effort/issues) with the steps to reproduce it, expected behavior, actual behavior, and relevant versions. Include whether it happened in Electron, the browser, the CLI, or the terminal Board. Remove credentials and private project content from logs and screenshots.

For a substantial change, describe the problem and intended behavior in an issue before investing in a large implementation.

## Development setup

You need read access to the private Effort repository. Use macOS, Node.js 24, pnpm, and Rex for the live application. Install and authenticate the harness you intend to exercise. GitHub CLI authentication is needed for PR workflows.

From the repository root:

```sh
pnpm --dir engine/node install --frozen-lockfile
pnpm --dir packages/ui install --frozen-lockfile
pnpm --dir apps/web install --frozen-lockfile
pnpm --dir apps/desktop install --frozen-lockfile
export PATH="$PWD/bin:$PATH"
pnpm --dir apps/desktop dev
```

`dev` runs the Electron development app with live reload. `live` builds and runs the production renderer with rebuilds on source changes. `build` builds once; `start` previews that build.

Use a separate test effort, test checkout, settings directory, and bridge port for experiments that affect agents or state. Avoid running cleanup, retirement, or launch tests against your active working session.

## Checks before a pull request

From the repository root:

Run the checks listed under **Tests** in [AGENTS.md](AGENTS.md#tests) for the packages you changed, and build the
desktop app once with `pnpm --dir apps/desktop build`. That list matches CI and is kept in one place for people and agents.

Python and uv are needed only for the release-script tests, not the TypeScript runtime.

CI runs the frozen pnpm install, typecheck, build, full TypeScript suite, and release-script tests on Linux. Exercise live Mac and Rex behavior separately when it changes.

The **macOS preflight gate** workflow runs for mergeable PRs on open, reopen, head updates and edits (including a change of base). GitHub may first require a writer to approve the workflow run. A Linux job compares the full PR diff. Changes confined to the root README, CONTRIBUTING or AGENTS guide, Markdown under `docs/`, and PNG or SVG files directly under `docs/assets/` skip the Apple Silicon runner. All other changes, including version PRs, RC workflows, shared runtime code and bundled skills, run the TypeScript suite and build an ad hoc DMG and ZIP from the exact PR head. The gate requires successful package verification whenever that build is selected. Maintainers can require the gate from the GitHub Actions app after the workflow lands on main and both paths have passed on GitHub.

For a logic change, add a focused regression test beside its TypeScript module. Keep tests independent of the developer’s machine: use temporary directories and mock Rex and external services.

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

The run summary links to the open version PR. For `0.1.0`, the workflow validates and reuses the already-prepared `release/v0.1.0` branch and opens its PR against `main` if needed. A retry checks the branch history and the entire diff, the current main and branch tips, and tag availability. If validation fails, inspect the existing refs and PR before continuing. Run one version proposal through merge at a time.

Keep the repository’s default workflow token read-only. Under **Settings → Actions → General → Workflow permissions**, enable **Allow GitHub Actions to create and approve pull requests**. Only the prepare job requests both `contents: write` and `pull-requests: write`. A writer opens the linked PR and compares its current head SHA (`gh pr view NUMBER --json headRefOid --jq .headRefOid`) with the SHA in the prepare run summary. Review the full diff for that SHA and confirm only the intended desktop version changed. With the head still matching, select **Approve workflows to run** when GitHub displays the banner in the PR merge box. This starts CI for the bot-created PR. Before merging, recheck the head SHA and confirm the runtime, reference, gitleaks and macOS preflight checks passed for that revision, including the Apple Silicon package job. If the head changes, review the new revision and its approval banner and checks again. A missing run or a green check on an earlier SHA leaves the current version unverified. [GitHub token behavior](https://docs.github.com/en/actions/concepts/security/github_token)

The push to `main` automatically tags the landed commit, signs and verifies the installer and updater files, and uploads a draft. Follow the download and smoke-test instructions before publishing the stable release. [macOS release guide](docs/macos-release.md#verify-the-github-download-and-publish)

## Verify the real flow

For behavior involving Rex, exercise the changed flow in an isolated live session. A UI change should be checked in its actual page, including narrow layouts and light/dark appearance when affected.

After building, `node apps/desktop/scripts/check-runtime.mjs` checks runtime behavior against a private Rex server.

In the PR, say exactly what you ran and what remains unverified. For example, testing a chat view does not establish that a burst, harness switch, or reconnect works.

## Code map

| Area | Location |
| --- | --- |
| CLI entry point | `bin/rex-effort` |
| Engine, model, config, launches, supervision | `engine/node/src/engine/` |
| Bridge handlers, HTTP bridge, host connections, harness readers | `apps/desktop/src/main/` (`handlers.ts`, `bridgeServer.ts`, `hosts.ts` and `headless.ts` load no Electron; `bridge.ts` and `index.ts` are the desktop app) |
| React interface and public assets | `packages/ui/` |
| Browser and Electron entry points | `apps/web/src/bootstrap.ts` and `apps/desktop/renderer/src/bootstrap.ts` |
| Shared app and CLI contract | `engine/node/src/shared/effort.ts` |
| Rex scripting and terminal integration | `rex/`, `rex_effort/*.lua` |
| Built-in profiles, prompts, and finish modes | `starter/` |
| Agent and orchestrator instructions | `skills/` |
| Release scripts and their tests | `.github/scripts/`, `tests/` |

Read [AGENTS.md](AGENTS.md) before changing behavior.

## Project conventions

- Use Rex’s terms: **session**, **window**, **block**, **label**, **placed**, **detached**, **host**, and **client**. A folder is a block-label prefix.
- Keep settings in global, project, or effort state outside the repository. Project settings are keyed by host and canonical checkout root.
- Keep built-in defaults in `starter/burst.json` or the effort defaults in `core.ts`. Personal files contain overrides, rather than copies of every default.
- Put messages to agents in configured text, nudges, conventions, or prompt files.
- Document new settings in the [README configuration table](README.md#how-it-works) and the [reference](docs/reference/config.md#config-all-keys-optional). Update `skills/rex-effort/SKILL.md` in the same PR as behavior it describes.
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
