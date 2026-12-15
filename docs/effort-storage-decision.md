# Effort Core storage decision

Source audited at `afa5078f2ac229ee97df89135166f71fedad9d6a`. [EFT-128](https://linear.app/connorbell/issue/EFT-128/audit-storage-and-decide-whether-sqlite-is-warranted)

## Decision

**Defer production SQLite for the state ownership milestone.** Keep the existing files authoritative while Effort brings more writers under the host. Keep configuration, prompts, briefs and native harness transcripts in their existing formats.

SQLite WAL is a candidate for atomic lifecycle writes across the queue, actions and receipts. The existing SQLite experiment covers the effort state document alone. It still serializes writers through the effort lock, rebuilds the state document and mirrors it to JSON. Once SQLite commits, a crash can leave the mirror behind. A legacy write to that mirror can erase the newer database state on the next reopen. Reuse the prototype’s schema and recovery tests as research inputs if a later migration is justified. [SQLite prototype](https://github.com/connorbell133/Effort/commit/98966cf)

## Source, package and deployment audit

| Evidence | Observed |
| --- | --- |
| Advertised Git heads | The audit fetched the eight heads advertised by `origin`, including `main` and six other development or proof branches. The SQLite state-store code appeared in one branch, `claude/blissful-pasteur-2fduia` at `a084950462104ed9d89106a3f4e2b48a6980b40c`. It has no open pull request. The prototype and its six tests are in `stateDb.ts` and `stateDb.test.ts`. |
| Audited main and release sources | Effort’s runtime code and dependency manifest at `afa5078` and release tags `v0.1.2` and `v0.1.3` contain no operational SQLite store. The standalone Node CLI imports the TypeScript engine. The desktop’s Electron-as-Node relay, browser bridge and source CLI use the same host engine files. The main lockfile pins Electron 45.6.1. The package recipe ships the engine files as resources and excludes tests. |
| Downloaded release ZIP | GitHub served `Effort-0.1.3-arm64.zip` from draft release `v0.1.3`, targeting `edbf2a589b3fc29bcab5fe5b0af5f720b7540be8`. SHA-256 `95e07215d951075b884050456a3cd18d19dad9bdccff0cfcb3d569cfba1eb69b`. The packaged `bin/rex-effort` and engine `cli.ts`, `core.ts` and `serve.ts` match the tag byte for byte. The ZIP contains Undici’s optional `sqlite-cache-store.js` dependency. Effort imports Undici for the Rex terminal client, and the package contains no Effort SQLite state adapter. |
| Deployment evidence | The GitHub `macos-release` environment recorded deployment `8452048900` for `edbf2a58` as successful. The visible `v0.1.2` and `v0.1.3` releases were drafts with uploaded DMG and ZIP assets. These records establish a completed packaging run and available artifacts. Installed device versions, machine-local settings and tests of the real macOS app are unknown. No remote database deployment was recorded in the repository’s workflows or GitHub deployments. |

[Main package recipe](../mac-app/electron-builder.yml) · [Release source](https://github.com/connorbell133/Effort/tree/edbf2a589b3fc29bcab5fe5b0af5f720b7540be8) · [GitHub release job](https://github.com/connorbell133/Effort/actions/runs/48630958877/job/149454679051) · [Prototype branch](https://github.com/connorbell133/Effort/tree/a084950462104ed9d89106a3f4e2b48a6980b40c)

## Current ownership

Paths use the host’s resolved `REX_EFFORT_HOME` and `REX_EFFORT_STATE` overrides. Each effort’s config may override its state path.

| Data | Writer and commit boundary |
| --- | --- |
| `state.json` | Engine, workers, standalone CLI, Board fallback and transcript hooks share the per-file kernel lock. `updateState` reads and shapes the document, edits it under the lock, and replaces it with a same-directory rename. Readers can observe the previous or replacement document. The main implementation has no file or directory fsync in `writeJson`. |
| Queue, verdicts and work rounds | These records share that state document. Automatic claims and checkout handoff update it under the effort lock. Sends and verdicts also use a per-block work lock so they can invalidate old approvals before sending to a harness. The daemon, Board fallback and standalone paths can participate. |
| `actions.jsonl` and `actions.1.jsonl` | `record` appends under its own lock, rotating the current log at 128 KiB. Readers parse up to two generations, skipping invalid lines. State publication and action append have separate commit points. The log is bounded history. |
| Burst request journal | The host creates `burst-receipts/<request-id>.json` under the state root, takes a lock for the exact request ID, then records the input fingerprint, state location, result and available Rex, thread or checkout identities. Lookup can reconcile the request with saved effort state and Rex observations. Journal and effort state are separate files. |
| Project Lead journal | Each project has a lock and `project-leads/<digest>.json` under the Effort home. It records the identities and phases of provisioning a session and harness thread. |
| Checkout and host claims | Per-checkout and host lock files protect local resources while work is in flight. The file descriptors carry the kernel lock. Durable state holds ownership metadata and queue claims. A local storage transaction cannot commit an external Git, Rex or harness mutation. |
| Config, prompts, briefs and transcripts | User and effort config and prompts stay in their existing files. Briefs and reports remain human-readable files. The host indexes a recorded transcript locator in state, and its harness owns the transcript contents. |

[State and action helpers](../mac-app/src/engine/core.ts) · [Queue and handoff](../mac-app/src/engine/queue.ts) · [Acceptance](../mac-app/src/engine/verdicts.ts) · [Receipt lookup](../mac-app/src/engine/burstReceipts.ts) · [Operation journal](../mac-app/src/engine/operationJournal.ts) · [Launch ownership](../mac-app/src/engine/launch.ts) · [Host storage paths](../mac-app/src/main/effortPaths.ts)

## Controlled measurements

The benchmark uses separate Node processes and fresh temporary state on the same host. Each fixture has equally sized maps of spawned blocks and verdicts and one queue row. A write increments that row, appends one action, and stores a receipt for a unique request ID. An initial read projects both maps, the queue, recent actions and the requested receipt. The processes synchronize before the contended writes. An independent reader verifies the final revision, action count and sample receipt. [Storage benchmark](../mac-app/scripts/benchmark-storage.mjs)

- `json` uses the audited main’s `loadState`, `updateState`, `record` and `operationJournal`.
- `spike-json` and `spike-sqlite` use the experiment’s state read and write functions with its JSON or SQLite setting. Both use audited main’s action and receipt functions for a consistent surrounding workload. The experiment’s JSON implementation does more persistence work than main’s implementation, including backup and fsync.
- `wal` models the same records in SQLite using built-in `node:sqlite`, WAL, `synchronous=FULL`, a five-second busy timeout and a single transaction across all three writes. It loads the same engine modules and serializes the same action and receipt fields. It excludes a production schema, importer, compatibility mirror, export and legacy coordination.

Cold read measures process launch plus the first read. For `spike-sqlite` it includes the initial import from a seeded `state.json`. Reopen read starts another fresh process on the same fixture. The OS page cache stays in normal use. Write latency covers the complete synthetic mutation. Throughput includes all active writers. The storage measurements exclude Rex, harness boot and Git commands. Four writers are a contention case and do not represent Effort’s current launch concurrency cap.

Linux x86-64 container, kernel 6.18.64, AMD EPYC 9V45 with five visible logical CPUs, overlay filesystem, Node 24.22.3, SQLite 3.54.1 and Perl 5.40.1. The JSON state files were approximately 176 KiB and 1.40 MiB. The smaller fixture ran five repetitions of 24 writes per writer. The larger fixture ran three repetitions of 12 writes per writer.

Times are median / p95 milliseconds using nearest rank. Throughput is median completed writes per second across all four writers.

| Rows per map | Backend | First read | Reopen read | One writer | Four writers | Four-writer throughput |
| ---: | --- | ---: | ---: | ---: | ---: | ---: |
| 512 | `json` | 64.71 / 104.04 | 62.88 / 68.38 | 8.95 / 13.44 | 12.90 / 20.56 | 290 |
| 512 | `spike-json` | 65.02 / 72.07 | 71.28 / 95.40 | 10.07 / 12.37 | 16.43 / 24.20 | 223 |
| 512 | `spike-sqlite` | 83.29 / 87.92 | 69.75 / 74.16 | 11.97 / 14.83 | 26.96 / 36.72 | 139 |
| 512 | `wal` | 65.87 / 118.71 | 69.01 / 132.35 | 0.23 / 0.49 | 0.30 / 1.58 | 1,665 |
| 4,096 | `json` | 67.14 / 75.49 | 73.59 / 83.83 | 20.75 / 26.99 | 53.44 / 74.43 | 69 |
| 4,096 | `spike-json` | 79.78 / 80.31 | 72.26 / 82.77 | 25.04 / 33.21 | 79.11 / 165.01 | 45 |
| 4,096 | `spike-sqlite` | 136.89 / 242.77 | 94.54 / 101.12 | 40.58 / 60.37 | 145.14 / 288.75 | 25 |
| 4,096 | `wal` | 83.50 / 98.73 | 81.76 / 90.59 | 0.29 / 1.64 | 0.27 / 9.34 | 1,253 |

The WAL model lowered four-writer p95 from 20.56 to 1.58 ms in the smaller fixture and from 74.43 to 9.34 ms in the larger fixture. The four-writer WAL maximum reached 84.12 ms in the smaller fixture, so the faster median still included occasional writer stalls. Fresh process reads stayed broadly similar for current JSON and the WAL model. The spike’s larger SQLite first read took a median of 136.89 ms while importing JSON. The paired spike modes showed higher contended write p95 with the compatibility mirror enabled. These numbers show the benefit of a single transaction and prepared writes for this workload. The comparison also includes fewer subprocesses and narrower writes.

### Forced process loss and rollback

The benchmark kills a writer after it changes the queue revision and before it appends the action or saves the receipt. On reopen, each file-backed mode showed revision 1, no action and no receipt. The WAL transaction showed revision 0, no action and no receipt. Both could accept an independent subsequent write. The fixture measures process loss on the host. Power-loss durability and recovery on macOS remain unmeasured.

The spike-specific fault test injects `SIGKILL` on entry to the prototype’s JSON copy, after its database transaction committed. Reopening with the spike reads revision 1. Reading with main’s legacy file reader returns revision 0. An unrelated note appended by the legacy writer changes the mirror’s file stamp. The next spike reopen imports that document and returns revision 0 with the added note. The deterministic fault uses the original spike source and injects the kill at its mirror function entry without changing storage behavior before that line.

Existing file rollback retains a format both current and older clients already read. A future SQLite cutover needs a quiesced backup of each configured state path and its history, versioned imports and an export old clients can use, plus a tested boundary for excluding old writers during export and owner transfer. Copying the existing SQLite mirror from the spike after an interrupted update can roll back committed work. Preserve user configuration and human-authored files through either path.

## Reproduce

From this checkout, fetch the recorded spike into a disposable worktree and use Node 24 with built-in SQLite, Perl for the current kernel lock and a local filesystem.

```sh
git fetch origin refs/heads/claude/blissful-pasteur-2fduia
git worktree add --detach /tmp/effort-sqlite-spike a084950462104ed9d89106a3f4e2b48a6980b40c
node --test /tmp/effort-sqlite-spike/mac-app/src/engine/stateDb.test.ts
node mac-app/scripts/benchmark-storage.mjs --prototype /tmp/effort-sqlite-spike --records 512 --operations 24 --repeats 5
node mac-app/scripts/benchmark-storage.mjs --prototype /tmp/effort-sqlite-spike --records 4096 --operations 12 --repeats 3
```

Omit `--prototype` to compare audited main’s JSON path and the WAL model without checking out the old branch. The benchmark prints JSON including host and revision metadata, nearest-rank timing percentiles, throughput and recovery results.

Review active refs and the packaged artifact with `git ls-remote --heads origin`, `gh release view v0.1.3` and `gh api repos/connorbell133/Effort/deployments/8452048900/statuses`. With access to the draft asset, use `gh release download v0.1.3 --pattern 'Effort-0.1.3-arm64.zip'` and inspect `Effort.app/Contents/Resources` with `unzip -Z1`. Compare the plain packaged engine source with `git show edbf2a58:mac-app/src/engine/core.ts`.

## When to revisit

Measure actual host workloads after centralizing writes, including state sizes, mutation rates, and time spent waiting on the effort lock. Revisit SQLite if measured contention affects interactive work or a command needs a transaction that spans current file boundaries. This audit supplies performance and recovery evidence for that decision. It requires no production dependency or state format change.
