# rex-effort

A cockpit (the Board) and CLI for running a multi-agent effort in one Rex session, for any repo. It infers roles,
folders and PRs from the session itself, and `rex-effort burst` starts agent blocks from a profile, a place and a task.

## Layout

- `bin/rex-effort` — stable entry point to the client in `apps/cli/`; `rex/effort.lua` — Rex actions and hotkeys.
- `engine/node/src/engine/` — Node 24 TypeScript runtime. `cli.ts` dispatches commands, `core.ts` handles Rex calls, config and locked state, and `model.ts` projects the board, portfolio and inbox.
- `serve.ts` and `rex_effort/link.lua` — the shared event link, model, GitHub poller and background engine. The app uses `serve --connect`. `boardTui.ts` is the interactive terminal Board.
- `launch.ts`, `burst.ts`, `supervisor.ts` and `switch.ts` — new efforts, profiles, bursts and harness changes. `upkeep.ts` handles archive, retirement, sweep and handoff.
- `engine/protocol/` — the versioned wire contract between the engine and its clients: JSON Schema, fixtures and a conformance test.
- `packages/ui/` — shared React renderer and browser-safe contracts. `apps/web/` — browser entry and `server/headless.ts`, the bridge with no app (`serve --http`). `apps/cli/` — the shell client behind `bin/rex-effort`.
- `apps/desktop/src/main/` — the Electron shell and bridge: `handlers.ts` (what IPC and HTTP serve; no Electron), `bridgeServer.ts`, `hosts.ts` (connections to other hosts), `bridge.ts` and `index.ts`.
- `engine/node/src/shared/effort.ts` — the JSON contract for the app and CLI.
- `packages/gateway/` — host qualification (`main@studio`), named routing, and the public bridge policy used by the desktop and browser.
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
changed; CI runs all of them. The tests are pure logic: no Rex, no `gh`, no `~/.rex-effort`; they run in CI on every PR. A change to logic comes
with a regression test next to the TypeScript module. Keep them machine-independent (temp dirs, mocked Rex).

## Running it while developing

Develop in the browser, not the desktop window. From the checkout, run the bridge and the rebuild watcher, then open
http://127.0.0.1:5199 and reload the page after a change:

    bin/rex-effort serve --http              # the bridge on 5199 (REX_EFFORT_HTTP_PORT changes it)
    pnpm --dir apps/desktop build:watch     # rebuilds apps/desktop/out/ on every change, about 1.5 s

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
