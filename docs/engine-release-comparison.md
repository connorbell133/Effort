# Effort Core release comparison

[EFT-144](https://linear.app/connorbell/issue/EFT-144/run-the-release-comparison-and-rollback-drill) repeats the [EFT-114 launch baseline](burst-launch-baseline.md) and checks whether the previous engine can resume work recorded by the candidate.

## Measured results

Each timing group ran ten cycles on the same Debian 13 x86-64 VM with Linux 6.18.64, an AMD EPYC 9V45, four CPUs of quota and 16 GiB of memory. Node was 24.22.3, Git 2.56.1 and Chromium 156.0.8078.79. Each cycle used a new temporary home, state and local Git repository with real worktrees and scripted Rex and supervisor peers. The runs reused Chromium within a group. Cold is the first immediate submission in the cycle and warm is the next one. OS caches could warm normally.

The source revisions were Milestone 1 `5e8ca9d`, the Milestone 6 control `f4fd2a1`, and the Milestone 7 runtime in `bcd3ea0`. The timed Milestone 7 checkout was `b24f32a` with the startup markers added. Its product sources match `bcd3ea0`. The intervening changes corrected a service test and a trace assertion that does not run in the timed batch.

Milliseconds, median / p90. The p90 is the ninth observation when ten observations are sorted.

| Endpoint | Milestone 1 repeat | Milestone 6 control | Milestone 7 |
| --- | ---: | ---: | ---: |
| Cold HTTP response | 3,837 / 3,940 | 3,851 / 4,341 | 3,676 / 3,770 |
| Cold success toast | 3,869 / 3,984 | 3,991 / 4,440 | 3,738 / 3,844 |
| Cold Board row | 591 / 634 | 612 / 981 | 463 / 521 |
| Warm HTTP response | 3,816 / 3,951 | 3,854 / 4,198 | 3,691 / 3,740 |
| Warm success toast | 3,872 / 4,041 | 3,957 / 4,329 | 3,751 / 3,857 |
| Warm Board row | 540 / 563 | 583 / 757 | 457 / 478 |
| Queued HTTP response | 408 / 558 | 359 / 459 | 304 / 380 |
| Queued toast | 433 / 582 | 436 / 527 | 356 / 457 |
| Queue Board row | 955 / 1,100 | 474 / 580 | 363 / 490 |
| Denied HTTP response | 414 / 446 | 462 / 737 | 335 / 399 |
| Failed HTTP response | 1,624 / 1,819 | 1,695 / 2,126 | 1,508 / 1,572 |
| Failed toast | 1,667 / 1,846 | 1,819 / 2,369 | 1,571 / 1,653 |
| Daemon spawn to socket observed | 136 / 168 | 250 / 292 | 174 / 185 |
| HTTP bridge spawn to listen | 190 / 332 | 309 / 552 | 237 / 300 |
| Daemon spawn to first Board HTTP response | 521 / 750 | 840 / 1,179 | 607 / 760 |

The immediate Board row appeared before the toast in 20 of 20 submissions per group. Its median lead was 3,316 ms, 3,363 ms and 3,290 ms respectively. Median queued toast-to-row time fell from 506 ms to 34 ms to 9 ms. The candidate's median first Board response still took 86 ms longer than the Milestone 1 repeat.

HTTP timing comes from Chromium request start and response end. Toast and row timing begins at form submission and ends at the first animation frame with matching DOM content. A row may be below the viewport. The denial case uses a forced HTTP request because the form prevents submission. Startup uses the first polling observation of the daemon socket, the bridge's listen notification and the first HTTP Board containing the fixture block. The socket poll interval is 20 ms. The first Board marker occurs before Chromium navigation. Process traces ran separately.

The original EFT-114 cold HTTP median was 3,576 ms, compared with 3,837 ms in this repeat. Another packaged Electron smoke overlapped part of the Milestone 6 control. Use the fresh baseline for comparison and treat small differences as sensitive to scheduling.

## Behavior and process counts

Standalone immediate and queued commands exited 0 and wrote their launch or queue line to stdout. Denied and failed commands exited 1, wrote the actionable checkout-policy or startup error to stderr and left stdout empty. The fixture checks for a single immediate block, the dependent queue entry and cleanup after failure.

| Separate process trace | Milestone 1 | Milestone 6 | Milestone 7 |
| --- | ---: | ---: | ---: |
| Standalone immediate, all traced processes | 29 | 30 | 30 |
| Standalone queued, all traced processes | 10 | 11 | 11 |
| Standalone denied, all traced processes | 10 | 10 | 10 |
| Standalone failed, all traced processes | 25 | 26 | 26 |
| Browser per-batch mutation CLI | 5 | 0 | 0 |
| Browser per-batch preflight CLI | 12 | 0 | 0 |
| Browser per-batch other CLI including relay | 4 | 4 | 1 |

The additional standalone process in three cases was Perl. For Milestone 7 the browser's one other CLI entry is the startup `serve --connect` relay. Each trace counts successful process invocations in the measured process tree. The bridge count excludes children of the separately running daemon.

The packaged Linux Electron 45.6.1 trace exercised the real preload and IPC path. It produced a toast, Board row and persisted request for one launch. The app trace counted one startup relay and zero intermediary CLI launches. The separate daemon trace contained its one explicit startup. The renderer made zero HTTP bridge requests during the launch. [Cleanup PR and verification](https://github.com/connorbell133/Effort/pull/118)

A host advertising protocol v1 Board without burst creation received zero typed writes. Each request ran its one standalone fallback, producing one block and one queue entry with matching CLI output. [Fixture evidence](https://github.com/connorbell133/Effort/actions/runs/49114007318/job/151080034955)

## Architecture observations and hypotheses

The connected renderer sends requests through Electron IPC or the HTTP bridge to negotiated Effort Core operations. The daemon owns launch preparation, receipts and versioned Board updates. Burst preflight reads a fresh snapshot over the daemon's Rex link when available. A limited wait preserves the direct read path when the link stalls.

Since Milestone 1 the daemon has gained queue recovery before Rex connection setup, more imported modules, typed capability negotiation and more work before publishing the first Board. Each could contribute to startup time. Per-cycle socket bind, Rex readiness and first Board publication timestamps would help isolate their costs.

## Recovery and rollback

The initiating client can disconnect before receiving the result. Launch receipt recovery recorded an uncertain result after engine restart or a lost Rex acknowledgement, and receipt lookup remained usable during a Rex outage. A simulated remote host outage returned HTTP 500 without impairing local lookup. Chromium reload, closed-effort lookup and receipt dismissal also passed. [Fixture evidence](https://github.com/connorbell133/Effort/actions/runs/49114007318/job/151080034955)

The rollback test starts the previous engine, interrupts a candidate CLI write just before its atomic state rename, then starts the candidate and records both a confirmed launch and a launch whose Rex acknowledgement is lost. The earlier client can read both candidate receipts. The drill restores the previous executable against the latest state in place. It checks 15 files byte for byte, including two uncommitted worktree files, plus three queued entries, six receipts, and preserved history and work-round evidence. Scripted Rex still has the active blocks in the expected checkouts.

The ambiguous launch remains uncertain. An explicit repeat with the same request ID updates only the receipt's observation timestamp. Rex created its block once across the entire drill, with zero duplicate blocks. The restored CLI then reorders the queue and adds an audit entry while preserving the existing work. [Rollback evidence](https://github.com/connorbell133/Effort/actions/runs/49114007318/job/151080034955)

## Reproduce

Use Node 24, Git, Perl, pnpm and Chromium. For tracing use Linux with `strace`. Use a detached worktree for each product revision. Overlay the original EFT-114 fixture onto the Milestone 1 source without changing its runtime or lockfile.

~~~sh
baseline=$(mktemp -d)
git worktree add --detach "$baseline" 5e8ca9d773a2da7e780ddc2e8a4b510644b6cd28
git archive 2bb7db3 -- mac-app/scripts/burst-launch.test.mjs \
  mac-app/scripts/fixtures/burst-bridge.mjs mac-app/scripts/fixtures/burst-rex.cjs |
  tar -x -C "$baseline"
~~~

For the old runtimes, add the five startup marker lines from `browserTests` in the [current runner](../mac-app/scripts/burst-launch.test.mjs). Record before daemon and bridge spawn, after bridge listen, and immediately after the first Board response containing the predecessor. Include the resulting `startup` object in each sample. The original runner can reproduce launch timings without this overlay.

Build the three worktrees first. Run the timed groups sequentially. Save each group's JSON to a distinct path and collect traces after timing.

~~~sh
pnpm --dir mac-app install --frozen-lockfile
pnpm --dir mac-app build
export CHROMIUM_PATH="$(command -v chromium)"
node mac-app/scripts/burst-launch.test.mjs --samples=10
node mac-app/scripts/burst-launch.test.mjs --trace
~~~

Run the candidate checks against a separate checkout of the previous production revision. Leave both lockfiles intact.

~~~sh
previous=$(mktemp -d)
git worktree add --detach "$previous" f4fd2a1a0dde458cbae0a728fcd7ca93e796b57d
pnpm --dir "$previous/mac-app" install --frozen-lockfile
node mac-app/scripts/burst-launch.test.mjs --mixed-version --trace
node mac-app/scripts/burst-launch.test.mjs --recovery
node mac-app/scripts/burst-launch.test.mjs --client-recovery
node mac-app/scripts/burst-launch.test.mjs --file-recovery-from="$previous"
~~~

The desktop trace takes an unpacked Linux Electron Builder executable and an available X display. Build it from the same candidate checkout.

~~~sh
pnpm --dir mac-app build
pnpm --dir mac-app exec electron-builder --linux dir --x64 --publish never
node mac-app/scripts/burst-launch.test.mjs --trace \
  --desktop-executable="$PWD/mac-app/dist/linux-unpacked/rex-effort-mac"
~~~

## Rollout criteria

- Preserve standalone CLI action, output and exit-code parity. Keep the older-host compatibility path and zero intermediary CLI launches on a normal connected burst.
- Preserve active work and its receipts through restart, outage and rollback. Investigate an uncertain mutation before trying again.
- Repeat suspected latency regressions in a matched, quiet run. Check first Board and submit-to-visible outcomes separately.
- Exercise a native upgrade and rollback with real Rex and a real harness before public release. Follow the [signed macOS upgrade rehearsal](macos-release.md#rehearse-a-signed-upgrade-before-public-release). The scripted results and ad hoc macOS CI do not measure signed distribution or real provider startup.
