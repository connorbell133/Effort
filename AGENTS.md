# rex-effort

A cockpit (the Board) and CLI for running a multi-agent effort in one Rex session, for any repo. It infers roles,
folders and PRs from the session itself, and `rex-effort burst` starts agent blocks from a profile, a place and a task.

## Layout

- `bin/rex-effort` — stable entry point to the client in `apps/cli/`; `rex/effort.lua` — Rex actions and hotkeys.
- `engine/node/src/engine/` — Node 24 TypeScript runtime. `cli.ts` dispatches commands, `core.ts` handles Rex calls, config and locked state, and `model.ts` projects the board, portfolio and inbox.
- `serve.ts` and `rex_effort/link.lua` — the shared event link, model, GitHub poller and background engine. The app uses `serve --connect`. `boardTui.ts` is the interactive terminal Board.
- `launch.ts`, `burst.ts`, `supervisor.ts` and `switch.ts` — new efforts, profiles, bursts and harness changes. `upkeep.ts` handles archive, retirement, sweep and handoff.
- `apps/desktop/src/main/` — the bridge: `handlers.ts` (what IPC and HTTP serve; no Electron), `bridgeServer.ts` and `headless.ts` (`serve --http`), `hosts.ts` (connections to other hosts), `bridge.ts` and `index.ts` (the desktop app).
- `engine/node/src/shared/effort.ts` — the JSON contract for the app and CLI. `hostIds.ts` names another host's efforts and blocks (`main@studio`).
- `starter/` — `burst.json` (built-in burst defaults) and `prompts/*.md`.
- `skills/rex-effort/SKILL.md` — the skill agents in an effort load.
- `skills/effort-*` — the orchestrator's slash commands (burst, status, sweep, unstick, handoff, doctor, close). How one
  person works (proof recording, review) is not here: those skills live with the user's own skills.
- `tests/` — Python tests for the release scripts in `.github/scripts/`, and shared fixtures.
- `.claude-plugin/` — Claude Code plugin and marketplace manifests: the plugin is `skills/`, `bin/` and `hooks/` (a `SessionStart` hook that records a block's transcript). Bump `version` in `plugin.json` when skills change.

## Tests

    pnpm --dir engine/node typecheck
    pnpm --dir engine/node test
    pnpm --dir apps/desktop typecheck
    pnpm --dir apps/desktop test
    uv run --with lupa python -m unittest discover tests   # lupa runs rex_effort/snap.lua against a fake Rex

The tests are pure logic: no Rex, no `gh`, no `~/.rex-effort`; they run in CI on every PR. A change to logic comes
with a regression test next to the TypeScript module. Keep them machine-independent (temp dirs, mocked Rex).

## Running it while developing

Develop in the browser, not the desktop window. From the checkout, run the bridge and the rebuild watcher, then open
http://127.0.0.1:5199 and reload the page after a change:

    bin/rex-effort serve --http              # the bridge on 5199 (REX_EFFORT_HTTP_PORT changes it)
    node apps/desktop/scripts/build-watch.mjs     # rebuilds apps/desktop/out/ on every change, about 1.5 s

A renderer change needs only a page reload; an engine or main-process change needs the bridge restarted. Asked to
"start the server", start these two, not the Electron app (`pnpm dev`, `pnpm live`). Only one bridge can hold the
port: the desktop app serves it too while open.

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

## Linear

Work is planned in Linear, team `EFT`. Before you create, pick up, update or file a Linear issue, read
`.agents/skills/linear/SKILL.md` (Codex finds it there; `.claude/skills/linear` links to it for Claude Code). It
covers how efforts and bursts map to issues, the statuses, labels and estimates, and how to start work from a ticket
(`rex-effort burst EFT-N`). The skill is for this repository only and is not part of the plugin in `skills/`.

## Docs

`README.md` and `skills/rex-effort/SKILL.md` change in the same PR as the behaviour they describe.
