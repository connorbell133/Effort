# Installed client acceptance

EFT-199 exercises packaged Electron, a Chromium browser through the installed gateway, and the standalone CLI against one engine owner. The fixture uses a disposable Git repository, scripted Rex, a synthetic harness, and temporary state. The desktop uses its packaged preload and native IPC. The SessionStart check invokes the transcript launcher declared by the installed engine and verifies the persisted transcript for the fixture block.

The candidate needs the independent engine, CLI, desktop, gateway and web artifacts from EFT-198. EFT-197 supplies the desktop assembly. EFT-195 and EFT-196 supply the clean CLI and web/gateway lanes. EFT-186 supplies independent protocol peer checks.

## Artifact manifest

Stage the five artifacts outside the source checkout. The manifest has `version: 1`, `mode: "isolated"`, and an `artifacts` object keyed by `engine`, `cli`, `desktop`, `gateway` and `web`. For each component supply an installation `root`, an `entry` relative to that root, original `archive`, its full source `revision` and archive `sha256`. Root and archive paths may be relative to the manifest. The engine, CLI and gateway entries are Node launchers. The desktop entry is the packaged Electron executable and the web entry is `index.html`.

Verify each payload against the `sha256` in the producer's `artifact.json`, then extract those bytes into fresh, nonnested roots. Record the producer artifact ID and run ID when available. Use the inner payload checksum from `artifact.json` as the manifest checksum. For the npm gateway package, strip its `package/` prefix if extracting it directly and install the verified SDK dependency within the gateway root. The harness verifies archive hashes and checks each resolved entry within its installation root. Keep the producer metadata and extraction record with the run output to establish provenance. The acceptance JSON omits machine paths.

For Milestone 8, build the historical Linux Electron package at `a994ca5bb717c9481df67f7d15ec6cd0f13cd87c` and select `mode: "milestone-8"`. The entries may share one installed root and archive. Use `rex-effort-mac` for the unpacked desktop, `resources/engine/node/bin/rex-effort` for the engine, `resources/bin/rex-effort` for the CLI and gateway, and `resources/app/out/renderer/index.html` for the web. In the staged package, link `resources/node_modules/undici` to `../app/node_modules/undici` and `resources/node_modules/transcribe-cpp` to `../app/node_modules/transcribe-cpp`. Archive the staged bundle with those links and the original executable and source bytes intact. [Milestone 8 package notes](engine-package-isolation.md) · [EFT-159 resource aliases](https://github.com/connorbell133/Effort/pull/127) · [Historical rehearsal build](https://github.com/connorbell133/Effort/blob/424fdaf4f4a94aa56528175873886cb82dd9aa8b/.github/workflows/eft-199-rehearsal.yml)

## CI run

Run **Installed client acceptance** with the full candidate revision and the producer run IDs for **test**, **Client SDK** and **UI package**. Each producer can also be dispatched on the candidate ref when its regular change filter did not run. Verify the full checked-out SHA of each producer before starting acceptance and supply its run attempt if it differs from the first attempt. The workflow checks each inner archive against its producer metadata and checks the CLI's recorded SDK inputs. It builds the Linux desktop with only the verified package inputs and desktop sources available, then installs the candidate artifacts in separate directories. The resulting manifest marks `desktopAssembly` as `"isolated"`, which enables the trace assertion for zero public CLI invocations by desktop and gateway. The pinned M8 build runs in the same job for both version directions and matched timing.

A successful run uploads `recovery.json`, `version-skew.json`, `timing.json`, `process-counts.json` and `provenance.json`. The candidate and baseline archive digests are recorded in the JSON. The fixture uses scripted Rex and temporary Git state. Signed macOS behavior remains a separate rehearsal.

## Run

Use Linux with Node 24, Git, Chromium or Chrome, and an X display such as Xvfb. Install strace for process counts. The recovery mode uses the scripted Rex link controls from EFT-182. Install the fixture dependencies with the frozen lockfile and set `CHROMIUM_PATH` to the installed browser executable.

```sh
pnpm --dir engine/node install --frozen-lockfile
pnpm --dir apps/desktop install --frozen-lockfile
node --test apps/desktop/scripts/installed-artifact-manifest.test.mjs apps/desktop/scripts/installed-proof-support.test.mjs
export CHROMIUM_PATH=/path/to/chromium
xvfb-run -a node apps/desktop/scripts/burst-launch.test.mjs \
  --installed-artifacts=/path/to/candidate.json --installed-recovery
xvfb-run -a node apps/desktop/scripts/burst-launch.test.mjs \
  --installed-artifacts=/path/to/candidate.json --installed-baseline=/path/to/m8.json --installed-skew-only
xvfb-run -a node apps/desktop/scripts/burst-launch.test.mjs \
  --installed-artifacts=/path/to/candidate.json --installed-baseline=/path/to/m8.json --samples=10
xvfb-run -a node apps/desktop/scripts/burst-launch.test.mjs \
  --installed-artifacts=/path/to/candidate.json --installed-baseline=/path/to/m8.json --trace
```

The recovery run covers a stale Board patch, changed approval, a dropped reply, Rex outage, client exit and engine restart. The fixture closes the desktop, browser, gateway and diagnostic socket. Scripted Rex must observe a new snapshot before a fresh probe reconnects to verify the original owner PID, the updated Board and the same queued receipt.

The serial timing run measures the first desktop launch, a warm Chromium launch, and a standalone CLI queue command and its visible Chromium row. Both fixtures start with the engine ready. UI times begin at form submission and end at the first visible row or confirmation toast. Queue times begin at CLI invocation. Keep the runner, surfaces and fixture comparable. The separate trace run counts the first successful exec in each traced process during the connected launch phase. Its scopes are the engine, desktop, gateway and queued CLI. The Chromium process tree runs outside the trace.

`--installed-skew-only` runs the two cross-version combinations and a synthetic future-version refusal. `--installed-skew` also runs the same-version baseline and candidate. The cross-version result reports successful launches and refused commands according to the owner's advertised operations.

## Local Linux evidence

The local trials used the following archive bytes. The engine and standalone CLI were built independently. The Linux desktop used the existing compatibility package with bundled resources and connected through a private relay to the separately installed engine. The `isolated` manifest establishes separate installation roots. Desktop assembly from producer artifacts, a signed and notarized macOS installation, and a real Rex harness first turn still require verification.

| Archive | Source revision | Inner SHA-256 |
| --- | --- | --- |
| M8 `m8-desktop.tar.gz` | `a994ca5bb717c9481df67f7d15ec6cd0f13cd87c` | `2037823afb2fa28625c266ae526b183353134cfe683a96648c061a4bff07ec8c` |
| Engine `engine.tgz` | `697f103c8f1160c1031651ffb0eb3e54f5e52807` | `033b7c03c647da8b01dedda092ccb1b055d1acfa55b188e4bae03b0b5909f4a1` |
| CLI `cli.tgz` | `697f103c8f1160c1031651ffb0eb3e54f5e52807` | `d00b2b97864612f12cbeeebe4a357bdc7474fc046768582c41975a077aa9dae3` |
| Desktop `desktop.tar.gz` | `a04872e6fc0a05d922bf4434739bf2ab99251623` | `08a38987eb4975b0fe6ed08218b60be16f48ba870e83becbb7a57f6059d62649` |
| Gateway `effort-gateway-0.1.0.tgz` | `c20d8bdbec956683942973bf8dfb7955aae0541f` | `a80ca126a5adf57ae835e285af77e3dadc2f7f282f9274c9872adfc39da50f20` |
| Web `effort-web.tar.gz` | `c20d8bdbec956683942973bf8dfb7955aae0541f` | `8ac9226f75b97e4cff8bc41081d385a1d02221629fdcb52078ffc0ab1bf6ca40` |

The integrated fixture at `0c3bf75` exited zero in both the installed recovery and skew runs. Recovery produced two started receipts, one queued, one denied, and one uncertain. The queued CLI and private transcript hook exited zero. The protected and harness-failure launches exited one. The browser recovered the original request after reload. Receipt lookup remained available through a scripted Rex outage, and the restarted owner recovered state with zero duplicate Rex creations.

| Client and owner combination | Observed behavior |
| --- | --- |
| M8 packaged Electron, browser and historical CLI on the current owner | Native and browser launches started with matching Boards, the dependent CLI burst queued, and the transcript hook exited zero. |
| Current packaged Electron and browser on the M8 owner | Both launched successfully and agreed on Board and receipt identities. |
| Current standalone CLI on the M8 owner | `portfolio --json` succeeded. Dependent `burst` and effort-scoped `board --json` exited one with `Unsupported engine operation`. The M8 owner advertised `burst.create` in wire v1 and lacked `caller.resolve`. Queue, spawned blocks, audit and Rex events remained unchanged after the refused commands. |
| Current standalone CLI and gateway on a synthetic protocol-999 owner | The CLI exited one. The gateway returned HTTP 200 with a `failed` launch receipt. The peer received only discovery pings. State, audit, Rex events and worktrees were unchanged. |

The matched local timing run at fixture revision `d7738f3` used ten fresh trials per layout, with the M8 baseline first. Each of the 20 trials produced two started receipts and one queued receipt. The queued CLI and the transcript hook exited zero in every trial. Values are in milliseconds. With ten trials, p95 is the maximum.

| Measurement | M8 median / p95 | Candidate median / p95 |
| --- | --- | --- |
| First desktop launch, Board row | 446 / 615 | 442 / 512 |
| First desktop launch, confirmation | 3698 / 3870 | 3672 / 3752 |
| Warm browser launch, Board row | 494 / 585 | 502 / 553 |
| Warm browser launch, confirmation | 3787 / 3869 | 3771 / 3857 |
| Queued CLI launch, browser row | 539 / 751 | 528 / 592 |
| Queued CLI launch, command exit | 514 / 718 | 502 / 561 |

The separate paired trace counted 247 / 249 engine execs, 19 / 19 desktop execs, 11 / 1 gateway execs and 2 / 1 queued CLI execs for M8 and the candidate. The M8 desktop invoked the historical public CLI once, and its gateway invoked it twice. The candidate desktop and gateway made zero public CLI invocations, and the desktop used one private relay. These measurements describe one Linux runner and the exact local archive set above.

## Historical CI measurements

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

The candidate desktop and compatibility CLI came from `3228348`. The engine, gateway and web came from `58bf64f8`. The CLI was copied from the desktop distribution for this run. The historical skew result applies to those compatibility clients. Repeat the installed checks with the final independent releases and their EFT-198 manifests before using them as release evidence.
