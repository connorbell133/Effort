# Effort Core package isolation verification

Milestone 8 moved the runtime to `engine/node/` and established the [language-neutral wire contract](../engine/protocol/README.md). Electron and the browser build the renderer from `apps/web/`. The desktop packages the Node engine artifact and the compatibility entry points remain in `bin/`.

## Matched Milestone 7 comparison

Each revision ran ten cycles on the same Ubuntu x64 Actions runner with Linux 7.0.0-1020-azure, an AMD EPYC 7763 and four logical CPUs. Both runs used Node 24.22.3, Git 2.56.1 and Chromium 158.0.8127.88. Each cycle used real Git worktrees and scripted Rex and supervisor peers. The runs were sequential after both builds finished. Cold and warm describe the first and next immediate submission in a fixture cycle.

The baseline was `b3e05b5`. The extracted engine was built and run from its artifact at `cac9e72`. Later desktop bundle, setup path and test-fixture corrections were checked separately. Compare with this same-run baseline because Milestone 7's original report used a different runner and Chromium build. [Raw timing artifact and job](https://github.com/connorbell133/Effort/actions/runs/49121364777/job/151103191340)

Milliseconds, median / p90.

| Endpoint | Milestone 7 repeat | Extracted engine |
| --- | ---: | ---: |
| Daemon spawn to socket | 309 / 351 | 307 / 330 |
| Bridge spawn to listen | 405 / 471 | 408 / 419 |
| Daemon spawn to first Board | 1,060 / 1,214 | 1,046 / 1,084 |
| Cold HTTP response | 3,899 / 3,940 | 3,890 / 3,944 |
| Cold Board row | 698 / 731 | 694 / 746 |
| Cold success toast | 4,010 / 4,192 | 4,047 / 4,093 |
| Warm HTTP response | 3,878 / 3,906 | 3,879 / 3,929 |
| Warm Board row | 666 / 727 | 700 / 744 |
| Warm success toast | 4,062 / 4,095 | 4,037 / 4,057 |
| Queued HTTP response | 411 / 423 | 411 / 425 |
| Queued toast | 520 / 537 | 520 / 552 |
| Queued Board row | 532 / 556 | 537 / 554 |
| Denied HTTP response | 416 / 439 | 411 / 434 |
| Failed HTTP response | 1,665 / 1,816 | 1,649 / 1,678 |
| Failed toast | 1,772 / 1,983 | 1,784 / 1,825 |

Median cold launch response was 9 ms faster and the queued response median was unchanged. First Board startup improved by 14 ms at the median. The warm Board row lagged by 34 ms at the median. Ten observations on one runner characterize these fixtures and leave normal scheduling variation in the comparison.

## Verification

Standalone CLI process totals matched the Milestone 7 trace. Immediate, queued, denied, and failed outcomes used 30, 11, 10, and 26 traced processes with exit codes 0, 0, 1, and 1 respectively. The traces ran separately from the timing comparison.

- In its smoke check, the engine artifact ran from outside the checkout, loaded its own defaults, wrote a local trace, and answered protocol discovery.
- Chromium and packaged Electron each recorded one startup relay and zero intermediary CLI launches. Electron showed the launch toast and Board row through real preload and IPC.
- The previous installation read the current receipts and recovered work after rollback. The combined fixture preserved 15 files, three queue entries, six receipts and two uncommitted worktree files. The uncertain launch retained its scoped receipt, with one Rex creation and zero duplicates. The restored CLI reordered the queue afterward.
- The older version 1 host used one standalone invocation per immediate or queued request. Remote outage, process restart, lost acknowledgement, and Chromium reload checks passed. [Packaged and recovery evidence](https://github.com/connorbell133/Effort/actions/runs/49121927760/job/151104958887)

The native check used Linux Electron and scripted Rex. The macOS preflight builds an ad hoc DMG. Signed distribution and real harness startup require a separate release rehearsal.

## Reproduction

Build each source revision in a separate worktree. Use the [Milestone 7 fixture instructions](engine-release-comparison.md#reproduce) for the baseline worktree. From the current checkout, run the extracted artifact and client fixtures with the same installed Chromium, Git and Node versions.

~~~sh
pnpm --dir engine/node install --frozen-lockfile
pnpm --dir apps/web install --frozen-lockfile
pnpm --dir apps/desktop install --frozen-lockfile
pnpm --dir engine/node build
pnpm --dir engine/node smoke
pnpm --dir apps/desktop build
export CHROMIUM_PATH="$(command -v chromium)"
export EFFORT_BURST_ENGINE_ENTRY="$PWD/engine/node/dist/bin/rex-effort-engine"
node apps/desktop/scripts/burst-launch.test.mjs --samples=10
node apps/desktop/scripts/burst-launch.test.mjs --trace
node apps/desktop/scripts/burst-launch.test.mjs --recovery
node apps/desktop/scripts/burst-launch.test.mjs --file-recovery-from=/path/to/milestone-7-worktree
~~~

Keep the two timed runs sequential and collect process traces afterward. For the native trace, package the desktop and pass its unpacked Linux executable as `--desktop-executable` with `--trace` on a machine with an X display. The packed fixture owns its separate daemon.

For the forward same-path upgrade check, set `EFFORT_PREVIOUS_RESOURCES` and `EFFORT_CANDIDATE_RESOURCES` to the two unpacked application Resources trees and run `node apps/desktop/scripts/burst-launch.test.mjs --live-package-upgrade`. It retains the prior daemon while replacing the package and checks a fresh settings read, preflight and one burst. The rollback drill above stops the owner before restoring the previous executable.
