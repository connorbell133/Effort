# Installed client acceptance

EFT-199 exercises packaged Electron, a Chromium browser through the installed gateway, and the installed CLI against one engine owner. The fixture uses a disposable Git repository, scripted Rex and harness, and synthetic state.

The candidate needs the independent engine, CLI, desktop, gateway and web artifacts from EFT-198. EFT-197 supplies the desktop assembly. EFT-195 and EFT-196 supply the clean CLI and web/gateway lanes. EFT-186 supplies independent protocol peer checks.

## Artifact manifest

Stage the five artifacts outside the source checkout. The manifest has `version: 1`, `mode: "isolated"`, and an `artifacts` object keyed by `engine`, `cli`, `desktop`, `gateway` and `web`. For each component supply an installation `root`, an `entry` relative to that root, original `archive`, its full source `revision` and archive `sha256`. Root and archive paths may be relative to the manifest. The engine, CLI and gateway entries are Node launchers. The desktop entry is the packaged Electron executable and the web entry is `index.html`.

Use the revisions and archive checksums from the artifact jobs. The harness verifies archive hashes and checks the resolved entry strictly within its installation root. Preserve the build job's extraction manifest to establish provenance. The acceptance JSON omits machine paths.

For the [Milestone 8 installed build](engine-package-isolation.md), select `mode: "milestone-8"`. Use its packaged CLI launcher for `gateway`, retaining the packaged bridge assets alongside it. The older entries may share an installed root and archive. The Milestone 8 bundle's headless launcher also needs the [EFT-159 packaged resource aliases](https://github.com/connorbell133/Effort/pull/127) for `undici` and `transcribe-cpp`. Stage the relative links in Resources, pointing at the modules already included under `app/node_modules`. Keep the Milestone 8 executable and source bytes intact and include the links in the staged archive checksum.

## Run

Use Linux with Xvfb, Chromium, Node 24, Git and strace. The recovery mode uses the scripted Rex link controls from EFT-182. Install desktop test dependencies with the frozen lockfile and set `CHROMIUM_PATH` to the installed Chromium or Chrome executable.

```sh
pnpm --dir apps/desktop install --frozen-lockfile
node --test apps/desktop/scripts/installed-artifact-manifest.test.mjs
xvfb-run -a node apps/desktop/scripts/burst-launch.test.mjs --installed-artifacts=/path/to/candidate.json --installed-recovery --trace
xvfb-run -a node apps/desktop/scripts/burst-launch.test.mjs --installed-artifacts=/path/to/candidate.json --installed-baseline=/path/to/m8.json --samples=10
xvfb-run -a node apps/desktop/scripts/burst-launch.test.mjs --installed-artifacts=/path/to/candidate.json --installed-baseline=/path/to/m8.json --installed-skew
```

The trace run checks the owner, matching Board and receipts, the installed CLI hook, queue state, CLI exit codes and absent intermediary CLI bursts. Recovery exercises a stale Board patch, changed approval, a dropped reply, Rex outage, client exit, engine restart and rejection before dispatch to an incompatible peer.

The serial timing run measures cold desktop confirmation, warm Chromium confirmation, and the queued CLI command and Chromium row. Compare each phase on the same surface and runner. Reports give sample sizes, medians and p95. Collect strace counts independently from formal timings. The trace captures each process's first successful exec for the engine, desktop, gateway and queued CLI during the connected launch phase. Chromium runs as an independent browser process tree, outside these counts. To compare process counts across versions, add the same baseline manifest to a separate `--trace` run.

The skew run crosses the two client layouts with the opposite engine builds. Attach results from exact artifacts before closing EFT-199. The Linux fixture and signed macOS rehearsal provide separate evidence.

## Preliminary measurements

The 2026-12-13 untraced Linux run used ten fresh fixtures per layout on the same runner, with the baseline sampled first. Both layouts used a ready engine before the first desktop submission. UI times start at form submission and end at the first visible row or success toast. Queue times start at CLI invocation. These samples measure client confirmation and exclude engine startup.

| Measurement | Milestone 8 median / p95 | Candidate median / p95 |
| --- | --- | --- |
| First desktop launch, Board row | 475 / 683 ms | 461 / 553 ms |
| First desktop launch, confirmation | 3705 / 3915 ms | 3671 / 3842 ms |
| Warm browser launch, Board row | 492 / 547 ms | 473 / 533 ms |
| Warm browser launch, confirmation | 3771 / 3827 ms | 3785 / 3833 ms |
| Queued CLI launch, browser row | 599 / 660 ms | 601 / 675 ms |
| Queued CLI launch, command exit | 583 / 627 ms | 574 / 664 ms |

All 20 fixtures observed two started receipts and one queued receipt. The queued command and transcript hook exited zero in every fixture. The earlier paired strace run counted 18 versus 1 gateway process execs. The engine, desktop and queued CLI counts were 245, 24 and 2 in both layouts. The candidate used one private desktop relay and zero public CLI invocations from desktop and gateway. [Untraced timing logs and archive digests](https://github.com/connorbell133/Effort/actions/runs/49155029132/job/151210458745) · [Paired trace and recovery](https://github.com/connorbell133/Effort/actions/runs/49147325596/job/151185928947) · [Bidirectional version skew](https://github.com/connorbell133/Effort/actions/runs/49146582326/job/151183565331)

The candidate desktop and compatibility CLI came from `3228348`. The engine, gateway and web came from `58bf64f8`. The CLI was copied from the desktop distribution for this run. Repeat the matrix with the final independent packages and their EFT-198 manifests before closing EFT-199. These are fixture measurements from one Linux runner. The maximum is the p95 with ten samples.
