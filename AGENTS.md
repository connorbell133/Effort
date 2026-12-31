# rex-effort

A cockpit (the Board) and CLI for running a multi-agent effort in one Rex session, for any repo. It infers roles,
folders and PRs from the session itself, and `rex-effort burst` starts agent blocks from a profile, a place and a task.

## Layout

- `bin/rex-effort` is the stable CLI entry. `apps/cli/src/dispatch.ts` routes commands and `apps/cli/src/boardTui.ts` renders the managed terminal Board. `rex/effort.lua` supplies Rex actions and hotkeys.
- `engine/node/src/engine/` runs the Node 24 owner. `engineMain.ts` handles private engine commands, `serve.ts` owns the local socket and background work, and `core.ts` handles Rex calls, config and locked state. `model.ts` projects the Board, portfolio and inbox. `rex_effort/link.lua` provides the Rex event link.
- `launch.ts`, `burst.ts`, `supervisor.ts` and `switch.ts` implement effort launches, profiles, bursts and harness changes. `upkeep.ts` handles archive, retirement, sweep and handoff. The engine's `boardTui.ts` supports explicitly local sessions and config files.
- `engine/protocol/` describes the versioned wire contract. `packages/client-ts/` provides the public SDK used by the clients.
- `packages/ui/` provides the shared renderer and UI contracts. `apps/web/` is the browser entry. `packages/gateway/` serves HTTP and events for `rex-effort serve --http`, qualifies host identities such as `main@studio` and defines public bridge routing.
- `apps/desktop/src/main/` connects the Electron shell to the SDK over the private `serve --connect` relay. `handlers.ts`, `bridgeServer.ts` and `hosts.ts` provide application actions, the desktop bridge and connections to other hosts. `bridge.ts` and `index.ts` attach them to Electron.
- `starter/` — `burst.json` (built-in burst defaults) and `prompts/*.md`.
- `skills/rex-effort/SKILL.md` — the skill agents in an effort load.
- `skills/effort-*` — the orchestrator's slash commands (burst, status, sweep, unstick, handoff, doctor, close). How one
  person works (proof recording, review) is not here: those skills live with the user's own skills.
- `tests/` — Python tests for the release scripts in `.github/scripts/`, and shared fixtures.
- `.claude-plugin/` — Claude Code plugin and marketplace manifests: the plugin is `skills/`, `bin/` and `hooks/` (a `SessionStart` hook that records a block's transcript). Bump `version` in `plugin.json` when skills change.

## Tests

    pnpm --dir engine/node typecheck
    pnpm --dir engine/node test
    pnpm --dir engine/node build && pnpm --dir engine/node smoke
    node --test engine/protocol/node-conformance.test.mjs
    pnpm --dir packages/ui typecheck
    pnpm --dir packages/ui test
    pnpm --dir apps/web typecheck
    pnpm --dir apps/web test
    pnpm --dir apps/desktop typecheck
    pnpm --dir apps/desktop test
    uv run --with lupa python -m unittest discover tests   # lupa runs rex_effort/snap.lua against a fake Rex

Install each package first with `pnpm --dir <package> install --frozen-lockfile`. Run the checks for the packages you
changed; CI retains the required runtime and secret checks on every PR, plus package proofs for shared inputs and all
main/manual runs. The tests are pure logic: no Rex, no `gh`, no `~/.rex-effort`; they run in CI on every PR. A change to
logic comes with a regression test next to the TypeScript module. Keep them machine-independent (temp dirs, mocked Rex).

## CI usage

- Batch related edits into locally tested checkpoints before pushing; keep an open PR's head current at meaningful review boundaries.
- Check the latest commit's existing CI before requesting another run. Rerun failed jobs only for an identified transient infrastructure failure; fix regressions locally and push once.
- Rune and Electron use separate native checks. The shared-input and required status checks remain authoritative; do not bypass them to reduce CI usage.
- Use the existing workflows on standard hosted runners. Review any added workflow trigger, runner type, artifact, retry or matrix expansion for its usage impact.
- Routine CI artifact retention is seven days. Preserve release evidence separately under the existing release process. Review the CI usage warning (200 workflow runs in 24 hours) and account-level billing controls periodically.


## Running it while developing

Build the desktop renderer and its public package dependencies once with `pnpm --dir apps/desktop build`.
Then run the gateway and rebuild watcher from the checkout. Reload http://127.0.0.1:5199 after a renderer change.

    bin/rex-effort serve --http              # HTTP port 5199, set REX_EFFORT_HTTP_PORT to override
    pnpm --dir apps/desktop build:watch     # rebuilds the desktop shell and renderer in apps/desktop/out/

Rebuild the gateway with `pnpm --dir apps/desktop build:gateway` before restarting it after a gateway change.
A checkout's desktop keeps its own profile (`rex-effort-mac-dev`), apart from the installed app's (docs/reference/app.md).
Restart the engine separately after an engine change. Run the gateway and watcher for browser development.
The desktop bridge also listens on the same port, so run one HTTP listener at a time.

## Design rules

- The built-in defaults live in `starter/burst.json`. They are read every run underneath the user's
  `~/.rex-effort/burst.json` and never copied into it: that file holds only what the user changed.
- Anything rex-effort says to an agent is config (`texts`, `nudges`, `conventions`, prompts), not a string in code.
- A new setting goes in the starter (`starter/burst.json`) or the effort `defaults` in `core.ts`, and in the
  README's config tables.
- Rex's names wherever Rex has the thing: session, window, block, label, placed / detached, host, client. Never
  lane, tab or stash. rex-effort's own nouns only where Rex has none (effort, orchestrator, burst, profile, hold,
  folder = a label prefix).
- No per-repo config. Settings are global (`~/.rex-effort`) or per effort (`efforts/<name>.json`, its `burst` key).

## Verification

Unit tests cover the logic. Most behaviour only shows in a live Rex session, so say in the PR what you ran for real
in Rex (Board, burst, detach, nudges) and what you did not.
For a change to how the desktop or browser behaves while the engine is stopped, run
`node apps/desktop/scripts/live-rex-check.mjs` on a Mac (docs/reference/app.md, Live Rex check).

Before any live check on the maintainer's Mac, rebuild and restart the running Effort app from current `main`, so
merged fixes are in the build you test. The maintainer has given standing permission for this: do it without asking.

## Linear

Work is planned in Linear, team `EFT`. Before you create, pick up, update or file a Linear issue, read
`.agents/skills/linear/SKILL.md` (Codex finds it there; `.claude/skills/linear` links to it for Claude Code). It
covers how efforts and bursts map to issues, the statuses, labels and estimates, and how to start work from a ticket
(`rex-effort burst EFT-N`). The skill is for this repository only and is not part of the plugin in `skills/`.

## Docs

- `docs/reference/` is the technical reference, one file per topic. Its `README.md` says which file covers what; read
  only the file your task needs (each starts with a contents list) rather than grepping the whole folder.
- `docs/*.md` outside it are dated decision and baseline records. Leave their paths as they were when written.
- `README.md`, the matching `docs/reference/` file and `skills/rex-effort/SKILL.md` change in the same PR as the
  behaviour they describe.

## Agent setup (Claude Code and Codex)

This file is the one source of instructions: Codex reads it directly and `CLAUDE.md` imports it with `@AGENTS.md`.
Keep it short (Claude Code advises under 200 lines; Codex stops reading project docs at 32 KiB). Put detail in
`docs/reference/` or a skill. Repository-only skills live in `.agents/skills/NAME` (Codex reads them there) and are linked
for Claude Code with `ln -s ../../.agents/skills/NAME .claude/skills/NAME`. Skills that ship to users live in `skills/`.
