# Local worker platform actions

The Open in Rex helper uses the same layout and connected-client selection implementation as the Electron desktop. `open-in-rex.ts` checks the requested host, effort, and exact block against a fresh Board returned by the selected local owner before calling it. A namesake effort or a replacement block cannot pass that check. The existing Rex layout operation then resolves the exact block's session via `rex session inspect BLOCK_ID`; Board's `session` is a display label, not a Rex session ID.

`main.ts` is the one-shot entry. The native caller supplies its already selected local owner relay argv as JSON in `RUNE_WORKER_OWNER`, and passes `host effort block` as three separate arguments. The adapter changes the final relay argument from `--connect` to `--connect-only`, waits up to six seconds for an owner link and six seconds for its Board request, and stops the disposable relay. The only platform action is the existing `openInRex` function, including its partial-effect, permission, and timeout feedback. A response is a single JSON record with `ok` and, on refusal, `message`. A nonzero process exit follows a refusal. Native integration must show this message without guessing whether an earlier layout step succeeded and must never retry automatically.

The preview packages this entry with `node scripts/worker-actions/bundle.mjs "$app/Contents/Resources/worker-actions"` from the Rune root. The resulting `bridge.mjs` runs under the same installed desktop runtime as the terminal helper. The native sidebar, chat, dashboard, and lead controls share `worker_actions::open_rex`, which checks the current local target, serializes activations, and binds feedback to the exact host, effort and block. Remote and sample rows stay disabled with contextual explanations. Each caller retains its own stable control ID and focus restoration target.

## Stop / Retire owner operation

Use the active host's existing `upkeep.preview` with `{ effort, action: "retire", block, exactBlock: true }` and its response's single resource. Engine `upkeepOperation.ts` verifies that `block` still matches after successor resolution; `retirePlanned` refuses the orchestrator and active queue claims. `UpkeepPlan` hashes the resolved effort/action/exact-block scope and resource identity. A preview resource ID is a SHA-256 digest, not a Rex block ID. The native confirmation should send the same parameters plus `expected: [{ id, fingerprint }]` from that scoped preview. An empty selection indicates nothing can retire, and a stale, kept, failed, empty, or mismatching outcome must not report success. A new exact block preview is required following a stale result. The shared native upkeep action receipt should bind effort, action, block, and exact mode, including host and the current Board identity. No direct Rex close or legacy unbound fallback is needed.

## Tests

Run from the checkout root after installing the existing desktop dependencies and building the client SDK and gateway (`pnpm --dir apps/desktop build:client` and `pnpm --dir apps/desktop build:gateway`):

```sh
node --test rune/scripts/worker-actions/*.test.ts apps/desktop/src/main/openInRex.test.ts
```

The tests supply fake Rex runners and a synthetic SDK owner process. They exercise exact owner selection, namesake hosts, stale and replaced blocks, remote disabled behavior, connect-only routing, client availability, permission feedback, and the shared existing layout and cleanup tests. The native `worker_actions::open_rex` tests also exercise the real controls with a fake helper and accessibility tree, including scoped feedback after navigation. No real Rex app or owner is needed.
