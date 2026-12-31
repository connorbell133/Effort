# Installed client acceptance

EFT-199 exercises packaged Electron, a Chromium browser through the installed gateway, and the standalone CLI against one engine owner. The fixture uses a disposable Git repository, scripted Rex, a synthetic harness, and temporary state. The desktop uses its packaged preload and native IPC. The SessionStart check invokes the transcript launcher declared by the installed engine and verifies the persisted transcript for the fixture block.

The candidate needs the independent engine, CLI, desktop, gateway and web artifacts from EFT-198. EFT-197 supplies the desktop assembly. EFT-195 and EFT-196 supply the clean CLI and web/gateway lanes. EFT-186 supplies independent protocol peer checks.

## Artifact manifest

Stage the five artifacts outside the source checkout. The manifest has `version: 1`, `mode: "isolated"`, and an `artifacts` object keyed by `engine`, `cli`, `desktop`, `gateway` and `web`. For each component supply an installation `root`, an `entry` relative to that root, original `archive`, its full source `revision` and archive `sha256`. Root and archive paths may be relative to the manifest. The engine, CLI and gateway entries are Node launchers. The desktop entry is the packaged Electron executable and the web entry is `index.html`.

Verify each payload against the `sha256` in the producer's `artifact.json`, then extract those bytes into fresh, nonnested roots. Record the producer artifact ID and run ID when available. Use the inner payload checksum from `artifact.json` as the manifest checksum. For the npm gateway package, strip its `package/` prefix if extracting it directly and install the verified SDK dependency within the gateway root. The harness verifies archive hashes and checks each resolved entry within its installation root. Keep the producer metadata and extraction record with the run output to establish provenance. The acceptance JSON omits machine paths.

For Milestone 8, build the historical Linux Electron package at `a994ca5bb717c9481df67f7d15ec6cd0f13cd87c` and select `mode: "milestone-8"`. The entries may share one installed root and archive. Use `rex-effort-mac` for the unpacked desktop, `resources/engine/node/bin/rex-effort` for the engine, `resources/bin/rex-effort` for the CLI and gateway, and `resources/app/out/renderer/index.html` for the web. In the staged package, link `resources/node_modules/undici` to `../app/node_modules/undici` and `resources/node_modules/transcribe-cpp` to `../app/node_modules/transcribe-cpp`. Archive the staged bundle with those links and the original executable and source bytes intact. [Milestone 8 package notes](engine-package-isolation.md) · [EFT-159 resource aliases](https://github.com/connorbell133/Effort/pull/127) · [Historical rehearsal build](https://github.com/connorbell133/Effort/blob/424fdaf4f4a94aa56528175873886cb82dd9aa8b/.github/workflows/eft-199-rehearsal.yml)

## CI run

Run **Installed client acceptance** with the full candidate revision and the producer run IDs for **test**, **Client SDK** and **UI package**. Dispatch **Client SDK** and **UI package** on the exact candidate ref for this separate manual rehearsal. Ordinary PR and main runs already invoke both as reusable jobs within **test**. For a Rune-only or documentation-only PR, dispatch **test** on the candidate ref to produce the full package set if this rehearsal is needed. Routine artifacts expire after seven days; rerun the exact producers if the inputs have expired. Verify the full checked-out SHA of each producer before starting acceptance and supply its run attempt if it differs from the first attempt. The workflow checks each inner archive against its producer metadata and checks the CLI's recorded SDK inputs and the gateway's recorded engine and SDK inputs. It builds the Linux desktop with only the verified package inputs and desktop sources available, then installs the candidate artifacts in separate directories. The resulting manifest marks `desktopAssembly` as `"isolated"`, which enables the trace assertion for zero public CLI invocations by desktop and gateway. The main test workflow also produces a native artifact from the same run's inputs and checks it with both bundled and separately installed engine layouts. The pinned M8 build runs in the acceptance job for both version directions and matched timing.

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

## Independent peer (EFT-231)

The recovery job also runs the same installed desktop, gateway with Chromium, CLI and Claude edit hook against the independent Python peer in `engine/protocol/peers/peer.py`. Run it locally with the candidate manifest:

```sh
export CHROMIUM_PATH=/path/to/chromium
xvfb-run -a node apps/desktop/scripts/installed-peer.mjs /path/to/candidate.json peer.json
```

The clients select the peer the way they select any separate engine: `REX_EFFORT_ENGINE_EXECUTABLE` for the desktop and CLI, and `--engine-executable` for the gateway. The executable is `installed-peer-owner.py`, staged with a copy of the public contract. It handles `serve --connect` and `serve --connect-only`, starts the peer on demand and relays bytes without reading them. Any other command is a private engine helper the peer does not have, so the launcher records and refuses it. The proof requires zero such invocations.

The run covers:

- Discovery: concurrent relays and an attach-only relay share one owner, `--connect-only` starts nothing, and the peer advertises its ten operations with `implementation: "effort-python-peer"`. Unsupported operations, an unsupported version, invalid parameters and another effort are refused with their codes.
- A fresh gateway: scoped live and archived screen reads resolve before the Board is visited, and the installed web Board renders. An operation the peer lacks fails with `Unsupported engine operation`.
- The installed CLI reads the Board and fails on an operation the peer lacks. The installed hook allows one edit and denies another from the peer's answer, and denies when the peer's answer is malformed.
- The packaged desktop lists the portfolio, renders the sidebar and refuses an operation the peer lacks with the engine-required message.
- A browser burst whose reply the peer drops. A deliberate restart replaces the owner under the startup lock, so reconnecting clients wait for it instead of starting a competing owner. The new owner starts with Rex down and the committed receipt. The browser finds the original receipt, the Board has a new epoch with the launched block, the desktop shows it, and the peer records one `burst.create` dispatch.

The recovery job uploads the report as `peer.json` with its other proof files. It records both engines' advertised operations (the Node engine's from its own ping), every refusal, owner PIDs and starts, the peer's per-operation dispositions, helper invocations and the receipt identity. The peer proves interchangeability only for the operations it advertises. Rex is not used: the peer serves the public corpus. Git is real. No agent harness runs.

The published seed Board omits its optional `queue`. The installed CLI treats a Board without a queue as one it cannot read and takes its local path, so the staged copy of the corpus adds an empty queue.

## Same-revision Linux rehearsal

On 14 December 2026 UTC, the candidate engine, CLI, gateway, web and Electron desktop all came from source `14c97d0b4452b921412feb0e47fd1c028ffd31e0`. The Linux x64 rehearsal used Node 24.22.3, Electron 45.6.1 with Linux archive SHA-256 `c0970f342bf3d1483195437015f1bb0d319478f6c3d210d538ed21e4222f6a3c` verified, Chromium 156.0.8078.79, real Git, scripted Rex and a synthetic harness. The desktop was built without sibling engine, CLI or web source using the verified UI, SDK, gateway, engine and CLI packages. Its bundled engine and CLI manifests matched the separately extracted packages byte for byte. An unavailable offline pnpm metadata entry required reusing dependencies from an earlier isolated desktop build with byte-identical package and lock files. The candidate's public package links resolved to the newly extracted inputs. Git confirmed that published revision `08ae102bc8234f39f403e0b0d8aa69fe95d5b50f` has the same tree, `cb1a6a73248dfc56defded4a1c27802068637517`, and the source trees compare byte for byte. [Reproducible source](https://github.com/connorbell133/Effort/commit/08ae102bc8234f39f403e0b0d8aa69fe95d5b50f)

| Component | Archive | SHA-256 |
| --- | --- | --- |
| Engine | `effort-engine.tar.gz` | `de0cd585ff2cbcc603802fd7c1b6e0af9246e939d3a1165f44617a3fed16accd` |
| CLI | `effort-cli.tgz` | `f30e7807a4ba30572b984b27e2b3514a63efd932533929452247c6ca9ea96e97` |
| Desktop | `effort-desktop-linux.tar.gz` | `cf6df852eedfa19c8eaf3edbbcb1f5d15720e1310a10048dcd0871c962186cb1` |
| Gateway | `effort-gateway-0.1.0.tgz` | `207151c1eca458555ec52027fd75538ed59c54fe90b813e61486e59ec56753d6` |
| Web | `effort-web.tar.gz` | `7ede7d9d30bc4c8bf1ba75a396d49305ba0667b1affa9135897f33dba4039d4b` |
| SDK input | `effort-client-ts-0.1.0.tgz` | `681d8ddc39e8eba2139727f83b22fa52e1a0e8e1af8cacd15e9053650abf55cc` |
| UI input | `effort-ui-0.1.3.tgz` | `3da9569ef7d172f924eec3c9a9e6f1532ac2ac14ea77c1f9eea30c7dc5decad4` |

The installed CLI artifact suite passed all seven tests. Recovery returned two started receipts and one each queued, denied and uncertain. The queued CLI and transcript hook exited zero. The denied and failed launches exited one. A new probe observed the same owner after every client closed. The fixture rejected a stale Board revision, recovered the original dropped reply after reload, read its receipt during a Rex outage and preserved work after an engine restart. Rex reported zero duplicate creations. The recovery trace counted 245 engine, 22 desktop, 1 gateway and 1 queued CLI first execs. The desktop used one private relay. The desktop and gateway invoked the public CLI zero times.

In the two-way skew run, the current desktop and browser each launched work on the M8 owner. Its v1 advertised operations omit `caller.resolve`. The current CLI refused effort-scoped Board and burst with exit one, while `portfolio --json` and the installed transcript hook exited zero. The fallback trap recorded zero private helper invocations. The M8 desktop and browser each launched work on the 14c97d0 owner and the M8 CLI queued one dependent burst. Its queue command and hook exited zero. The synthetic protocol-999 peer received three discovery pings and zero mutation frames, and state, audit, Rex events and worktrees retained their original contents.

The paired untraced fixture used ten new efforts per layout, with M8 first, and verified two starts and one queued request in every trial. The measured engine was ready before submission. First desktop and warm browser times describe distinct surfaces. The queue sample starts at CLI invocation. Other builds shared the Linux host during the run. The wall-clock differences reflect those conditions as well as changes in the software and packages. With ten trials, the nearest-rank p95 is the maximum. Values are in milliseconds.

| Measurement | M8 median / p95 | 14c97d0 median / p95 |
| --- | ---: | ---: |
| First desktop submission, Board row | 1126 / 1989 | 539 / 982 |
| First desktop submission, confirmation | 5077 / 6618 | 4144 / 4725 |
| Warm browser submission, Board row | 1453 / 2108 | 611 / 1421 |
| Warm browser submission, confirmation | 5228 / 6346 | 4130 / 4826 |
| Queued CLI invocation, browser row | 1490 / 4206 | 695 / 1152 |
| Queued CLI invocation, command exit | 1390 / 4083 | 622 / 1110 |

The paired trace used one additional fixture per layout and counted the first exec of each traced process. Gateway startup and the queued CLI used fewer execs in the candidate. The trace measured engine, desktop, gateway and queued CLI work. Chromium ran outside the traced process trees.

| Traced scope | M8 first execs | 14c97d0 first execs |
| --- | ---: | ---: |
| Engine | 247 | 247 |
| Desktop | 19 | 22 |
| Gateway | 11 | 1 |
| Queued CLI | 2 | 1 |

The M8 desktop invoked the historical public CLI 1 times and its gateway invoked it 2 times. The candidate desktop used one private relay and neither desktop nor gateway ran the public CLI.

The local runner revision was `05e0312070c5a9135fb7154239be4a51f0e4de50`. To reproduce the trial, use the candidate archives above and the M8 `a994ca5` archive described below with the four commands in the Run section. Add `--trace` to the recovery command to collect recovery process counts separately from timing. The source SHA and archive hashes identify this local run. The CI workflow provides the equivalent producer-based rehearsal with workflow IDs. Hosted CI using the final merged artifacts, an authorized signed Mac installation and a real harness first turn still need their own evidence. [Run](#run) · [CI run](#ci-run) · [Signed Mac verification record](macos-release.md#signed-upgrade-verification-record)

| Proof of local run | SHA-256 |
| --- | --- |
| Artifact manifest | `5ef7576a9b1765018c28f0d4011b0b3ef2fc429e99df71131aae5dbdc18902ee` |
| Traced recovery | `a11cf12a57586d178cf64b21ed76e24d4b92d2500f2bad2aabe43c96e1ba3106` |
| Both version directions and future-version refusal | `bb57cd70a4482e82c1ba898eaebf5fb451ce335c2ec37cfdc8eeb71bb11058d9` |
| Untraced timing, 10 trials per layout | `0d9152e7d208a5ca5911e6db227dce733f4bf2cd73df6257b9f2313c4dbb4193` |
| Paired process trace | `7bfe441d4269a209e400108dad8a5409e5b7ffaf512a2c194ed4b7421e2f5d50` |

## Earlier local Linux evidence

The local trials used the following archive bytes. The engine and standalone CLI were built independently. The Linux desktop used the existing compatibility package with bundled resources and connected through a private relay to the separately installed engine. The `isolated` manifest establishes separate installation roots. These earlier measurements describe the compatibility desktop.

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
