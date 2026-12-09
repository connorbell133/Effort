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

The current CI workflow runs the TypeScript test suite and Python reference tests on Linux. Run typecheck and build locally as well; a green CI result does not establish that the live Mac application works.

For a logic change, add a focused regression test beside its TypeScript module. Keep tests independent of the developer’s machine: use temporary directories and mock Rex and external services. Keep relevant reference parity coverage in `tests/test_logic.py`.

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

A project-wide license has not yet been declared. Maintainers need to select and publish one before an open-source launch. Existing third-party license notices must be preserved.
