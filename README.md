<p align="center">
  <img src="docs/assets/effort-mark.svg" width="72" height="72" alt="Effort logo" />
</p>

<h1 align="center">Effort</h1>

<p align="center">
  <strong>Run parallel coding agents. See what needs you.</strong>
</p>

<p align="center">
  <a href="https://github.com/connorbell133/Effort/releases">Download for Apple Silicon</a> ·
  <a href="#quickstart"><strong>Quickstart</strong></a> ·
  <a href="#install-effort-skills">Install skills</a> ·
  <a href="#use-it-from-your-phone">Remote access</a> ·
  <a href="#remote-hosts">Remote hosts</a> ·
  <a href="CONTRIBUTING.md">Contribute</a> ·
  <a href="docs/reference/README.md">Technical reference</a>
</p>

<p align="center">
  <img src="docs/assets/effort-team-lead.png" width="100%" alt="Effort’s Team Lead conversation with Chat and Terminal controls, worker reports, and session details" />
  <br />
  <sub>Team Lead conversation with worker reports and orchestration activity.</sub>
</p>

Run Claude Code and Codex side by side on your Mac. Give a project to an orchestrator, let it delegate work to agents in [Rex](https://www.superlogical.com/rex) terminals, and open the questions, reports, and pull requests that come back to your Inbox.

## Try your first task

Try asking your orchestrator:

> Have a researcher read this repository’s README and setup files. Report the first command a new contributor could get stuck on, the file and line that explain why, and one correction. If the commands work, report what you verified. Leave the checkout untouched.

Open the researcher’s block to follow its conversation. Choose **Terminal** to use the same process on your Mac, then **Chat** to return. When the report arrives, choose **View report** in the Inbox.

## What you get

- Delegate with reusable profiles and give code changes separate Git worktrees. Fork a checkout from a known commit, merge the fork back into its parent locally, catch a checkout up with its base, or abandon one and keep its branch (`rex-effort fork`, `merge-back`, `catch-up`, `abandon`; [Checkouts](docs/reference/checkouts.md)).
- Follow chat, use the worker’s terminal, and inspect its changes from the same conversation. Colocated Jujutsu workspaces open on live Git changes. Turn on **Recorded Jujutsu changes** in the project dashboard to compare a local workspace’s last recorded `@` with its parents.
- Handle agent questions and reports in the Inbox and track PRs against configurable completion checks. Each block has one status (Needs you, Working, Accepted, Unfinished, Done) in the sidebar, the dashboards, the checkout map and the handoff, and the project dashboard's Needs you includes the Team Lead's problems. Codex's **Hooks need review** prompt shows in Needs you with its choices; a Codex block that is only working never does. A burst whose harness stopped on an error (a model it does not run, a lost sign-in: Rex's error state, or the error its last turn ended on in the harness's own Claude or Codex record) shows in Needs you with that error and is not nudged; so does a burst left at a startup question Effort would not answer for you.
- In shared checkouts, supervised Git blocks helpers from switching branches, stashing, resetting or committing. Claude's and Codex's edit hooks stop overlapping file edits before they write and notify the blocks involved.
- See every checkout on the effort dashboard's checkout map: one line per checkout (a fork under the checkout it came from), its branch, uncommitted changes, PR and checks, the agents working there, and what is wrong (missing, two writers, orphan). Each block shows its checkout, branch, and whether it is the writer or a helper there.
- Follow a running effort from an authorized browser on your private network.
- When a burst launch is unconfirmed, **Check request** reads its saved result while the Effort engine is reachable, even during a Rex outage.
- The desktop sends messages, terminal controls, reviews, and cleanup confirmations to the local engine. The engine verifies a local Rex block when the desktop opens or refreshes its native terminal. The desktop then streams terminal input and output directly to Rex. If an engine lacks a required operation, Effort asks you to start or update it.

The CLI decides whether to attach to the running owner, start it, or use a local interface before sending the command. Diagnosis, explicit configuration repair and the `live` observer work with the daemon stopped. An edit hook can reach a compatible owner directly. If the owner cannot confirm an edit check, the hook denies the edit. [Command routing](docs/reference/cli.md#command-routing)

The installed CLI reads live terminal screens with `capture` through a running owner. It sends `key` to the specific block the owner resolved. If confirmation is lost, inspect the dialog before pressing keys again.

Use `rex-effort -e NAME queue start BURST` to start a queued burst manually. With a live Board you can also use `queue move BURST POSITION` or `queue cancel BURST`. The engine checks the entry and its predecessor before acting. [Manual queue actions and compatibility](docs/reference/cli.md#manual-queue-starts)

With the independently installed CLI, `rex-effort portfolio`, `inbox`, `board`, `blocks`, `tickets`, `archived`, and `handoff` use a running local engine when available. The private executable can collect a snapshot while the daemon is stopped. [Snapshot commands and compatibility](docs/reference/cli.md#snapshot-commands)

The independently installed CLI can start the local engine for `send`, `ask`, `done` and `wait` on a configured effort. If a send ends without confirmation, check the target block before sending again. `doctor` runs the private engine executable directly and works with the daemon stopped. When one effort's `state.json` no longer parses, or one of its known keys has the wrong type (`queue` as an object, `notes` as a string), only that effort is affected: its row, its Board and `doctor` (from any effort) name the file, and chats, Sweep and other efforts keep working. `rex-effort -e NAME doctor --repair` moves the damaged file aside as `state.json.damaged-TIME` (it is never deleted) and restores the last good copy, `state.json.prev`. If no good copy exists, it starts the effort's state empty, which forgets its bursts, holds and recorded chats, and says so. The same installation reads and appends notes and reads and updates `project-config` by effort name. `note --clear N` uses the local engine helper.

The installed CLI uses the local owner to preview and start bursts with the caller’s placement, skills and brief. A preview does not consume brief input. The owner also records verdicts, lists and defers queued bursts, and delivers kickoff acknowledgements. [Placement checks and agent helpers](docs/reference/cli.md#placement-checks-and-agent-helpers)

Use `rex-effort -e LABEL init` to register an existing Rex session with the local engine. The [installed CLI guide](docs/reference/cli.md#installed-cli-setup) covers session selection, startup and offline administration.

With a running local engine, the installed CLI can read settings, profiles, prompts and [project details](docs/reference/cli.md#project-inspection) even when Rex is offline. Use `rex-effort -e NAME checkouts` for a live checkout inventory. After Archive, with no Rex session, it lists the worktrees the effort's bursts made from its records, and `rex-effort -e NAME abandon BURST` removes one. The effort's own worktree goes the same way, by its path ([Checkouts](docs/reference/checkouts.md)).

The CLI artifact build consumes a command inventory JSON and an already built client SDK. The engine and desktop application sources are unnecessary for CLI help and for the workflows routed through the installed SDK.

## Quickstart

### 1. Prepare your Mac

Install and open Rex. Check `rex version`, `node --version` (24.x), `pnpm --version`, and `git --version` in the shell you’ll use. Have the absolute path to a local project ready. [Rex installation guide](https://www.superlogical.com/rex/docs/installation)

Choose one harness. For Claude Code, run `claude --version` and `claude auth status --json`. For Codex, run `codex --version` and `codex login status`. Complete any sign-in in the harness’s own terminal or browser.

### 2. Install and open Effort

For the packaged app, download the arm64 DMG from [Releases](https://github.com/connorbell133/Effort/releases), drag **Effort** into **Applications**, eject the image, and open Effort. An installation that predates the updater needs this manual replacement once. After installing the signed release, use **Effort → Check for Updates…** or the notice near sidebar Settings to download a new version and restart when ready. Continue with step 3. For terminal commands, add `/Applications/Effort.app/Contents/Resources/bin` to your PATH. Maintainers can [build and verify a release](docs/macos-release.md).

**To build from source.** Clone Effort into a stable directory where you keep tools.

```sh
git clone https://github.com/connorbell133/Effort.git
cd Effort
pnpm --dir engine/node install --frozen-lockfile
pnpm --dir packages/ui install --frozen-lockfile
pnpm --dir apps/web install --frozen-lockfile
pnpm --dir apps/desktop install --frozen-lockfile
export PATH="$PWD/bin:$PATH"
rex-effort settings --global --problems
pnpm --dir apps/desktop live
```

Keep the app running. To use `rex-effort` in fresh terminals, add the checkout’s absolute `bin` directory to your shell PATH. For recorded Claude chat, [install the Claude plugin](#claude-code) before starting the effort. A block without recorded chat opens in terminal view. The app reads Boards, terminal screens and Rex events only through the Effort engine. While the engine is stopped, it shows that the engine is required and reloads once the engine is back.

Desktop package builds can take a prebuilt engine from `EFFORT_DESKTOP_ENGINE_ARTIFACT`. Set it to the absolute directory containing `engine-artifact.json` when running `pnpm --dir apps/desktop package:mac`. [Packaging and signed rehearsal](docs/macos-release.md)

### 3. Check readiness

In Effort, open **Settings → Setup → Check again**. Look for Rex’s version and **Live Effort link verified**. The settings command above checks configuration references. Check your chosen harness separately if it differs from the global default.

In the Rune preview, opening Setup checks local executable metadata. **Check again** also verifies the GitHub CLI version and active account through the installed desktop app's private read helper. An absent or incompatible helper leaves account readiness unverified. With the installed desktop's private Setup action helper, Check again also checks Linear readiness. The secure key field, confirmed removal and fixed Terminal previews are available directly in Rune.

For PR workflows, run `gh auth login` and verify access to the project repository. A local report can run without GitHub or Linear, even though Setup includes GitHub in its overall readiness check. Configure optional Linear access in the native app. [Setup and Keychain details](docs/reference/setup.md#setup-on-this-mac)

Open **Settings → Setup → View local incident history** to inspect recent renderer errors and desktop hangs on this device. [Local incident history](docs/reference/setup.md#local-incident-history)

Review **Settings → Agents** before launching. The starter Claude and Codex commands bypass approval prompts, and the starter Codex thread has full filesystem access.

### 4. Get one result

Choose **New effort +**, give it a fresh name, enter the absolute path to your project, and select your signed-in harness and model. Open the orchestrator from its live dashboard. Paste the researcher request above and name the harness you want the worker to use.

On **Projects**, choose **Open existing folder** or **Start in an empty folder**. For a new folder, choose its parent, enter a name and confirm the full path with **Create folder and open**. **Add project…** in the sidebar also opens an existing folder. When a checkout or context folder belongs to another working root, Effort shows both paths for confirmation.

Under Bursts, **Open** includes unfinished work, including idle workers. **Working** focuses on workers currently running while keeping decisions, unread reports and the selected conversation reachable. Finished or idle workers remain accessible in the folded list. Under Other sessions, **Make this an effort** registers the exact Rex session and reuses its effort on a repeat request. In the native Rune preview, a registered effort without a project also has **Assign to project…**, which joins it to one of your existing projects and keeps its session, worktrees and history. It first shows which settings change, because workers started later use the project's.

The Team Lead page opens as soon as Effort identifies the project. You can read its available history and draft while the selected agent connects. **Send** becomes available when the live lead and readable conversation match. Switching projects keeps each draft in its window. While the lead opens, the conversation shows the Effort loading screen. A lead Rex reports as still starting is checked again every 1.5 seconds for up to two minutes, and **Stop waiting** appears after 4 seconds. When opening fails, the reason shows once, above **Retry**. **Retry** checks the same folder. **Change agent** on the picker chooses a harness for a new lead on this open. An existing lead keeps its harness. For a terminal-only lead, choose **Open Team Lead terminal**. The desktop attaches its Rex terminal. In a browser, **Type in terminal** submits input to the block shown on screen. If delivery is unconfirmed, Effort saves the submission in this app profile. **Check conversation** refreshes its history. After inspecting the message, **Clear saved delivery** lets you send again.

The right panel (Inbox, Work, Blocks, Bursts) docks beside a chat when the window has room for both. Otherwise it opens over the chat from the header's panel button. It remembers whether you closed it, in every tab of the app, and makes room for larger text by opening over the chat sooner. Its tabs work from the keyboard: Left and Right move between them, and Enter opens one. The sidebar's Search works from the keyboard too: Enter opens the first match, and the arrow keys move through the matches.

A plain folder supports a first conversation. When you want independent Git worktrees, choose **Dashboard → Project setup → Set up Git…** and confirm the empty base commit. Project setup keeps Save disabled, with the reason under the field, until every value is one the engine accepts (a name of 1–128 characters, full folder paths, no folder or Linear project listed twice), saves names, paths and prefixes trimmed and de-duplicated and shows what was saved, and asks before leaving with unsaved edits. A save made elsewhere shows in an open Project setup or Settings page; a form with unsaved edits says so instead of saving over it. The Work panel reports GitHub and Linear availability separately. For an archived or stopped lead, open **Settings → Archived** to read saved chat and **Open current Team Lead** to continue in the current conversation. An effort whose Rex session is gone shows **Session gone** everywhere; its page and sidebar row list its chats read only, with its last handoff, **Archive effort** and a way back to the project. If Rex lost the lead's session (Rex quit or restarted), opening the project reopens the lead in the same effort and it resumes its own conversation, so its board, bursts and reports stay attached. Any agent whose block is gone reopens the same way: **Open in Rex** on its archived chat, or `rex-effort reopen NAME`.

If the Codex daemon no longer holds a running Team Lead's conversation, the page says **Team Lead can’t be reached**, and **How to reconnect** opens what happened and the steps to resume it in the same Rex block. The saved history and draft stay available, and the composer says that messages send once the lead reconnects. A composer that keeps a draft always shows why **Send** is off. The project dashboard's Needs you and the lead's sidebar row list the same status as one of the lead's problems, from the engine's next full refresh. The top of the Team Lead's history loads earlier messages as you scroll, then marks where the conversation starts, or that earlier history isn’t available. Use **Open Team Lead terminal** to work in that block while native chat reconnects. In a browser, submit input with **Type in terminal**.

Use the eye beside **Efforts** to see working orchestrators and bursts across the selected project, plus completions you still need to read. Opening a completion clears its row and keeps the conversation open. Turn the eye off to return to your folders.

A new Codex lead records its daemon thread. A new Claude lead loads Effort’s bundled transcript hook. If a lead needs authentication, choose **Sign in to Codex** or **Sign in to Claude**, finish in Terminal, then choose **Retry**. For a missing built-in harness, the dialog offers **Set up Codex** or **Set up Claude** for the requested executable. When creating a lead, you can choose **Try Codex** or **Try Claude** if that harness is installed. For a saved conversation, sign in to its existing harness and retry. Use the sidebar **+** to create a separate named effort.

In chat, the person's own messages are the only bubbles. A kickoff, a nudge, a notice from Effort, or a message another agent sent with `rex-effort send` shows as a labelled row (**Kickoff from Effort**, **Message from Team Lead**), and a kickoff is folded until you open it. [Sent ledger](docs/reference/engine.md#sent-ledger-who-typed-a-chat-message)

In chat, select **From** on a received card to open the sender’s conversation, or **To** on a sent card to open the recipient’s.
The dashboard and `rex-effort send` share the host's delivery path. If Effort cannot confirm delivery, check the conversation before sending again. [Sending and signals](docs/reference/engine.md#signals-done-and-needs-you)

Open the worker’s conversation, switch to **Terminal** and back, then choose **View report** in the Inbox. You have a working effort when you can open the worker’s report and see evidence from the selected checkout.

### Run the same exercise from a terminal

Use a second shell with the same PATH. Substitute your project directory, use a fresh effort name, and set `harness=claude` if you chose Claude Code.

```sh
project="/absolute/path/to/your-project"
harness=codex
rex-effort new first-effort --repo "$project" --agent "$harness" --json
rex-effort -e first-effort burst "Read the README and setup files. Report a setup gap with file and line evidence, or what you verified. Leave the checkout untouched." \
  --profile researcher --dir "$project" --agent "$harness" --until report --check
```

Inspect the harness, model, checkout, and `unavailable` list. Remove `--check` and repeat only the burst command to start the worker. Follow it on the dashboard or with `rex-effort -e first-effort board --json`, or wait for it with `rex-effort -e first-effort wait BURST-1 --until done`. The `researcher` profile is read-only (`readonly: true`): its `rex-effort done` is refused while the checkout holds changes it made.

## Install Effort skills

To use `rex-effort` from your shell with either the packaged app or a source checkout, follow the PATH instructions in [Quickstart step 2](#2-install-and-open-effort).

### Claude Code

Run these commands inside Claude Code. For a local marketplace, replace `connorbell133/Effort` with the absolute path to your Effort checkout. If the marketplace is already configured, check its source before changing it.

```text
/plugin marketplace add connorbell133/Effort
/plugin install re@rex-effort
```

Open a fresh Claude session and look for `/re:effort-status`. The plugin also registers the Claude transcript hook. [Plugin installation guide](https://code.claude.com/docs/en/plugins/install)

### Codex

Install the standalone skills with GitHub CLI, then open a fresh Codex thread and select `$effort-status` or `$rex-effort`. These direct skills are visible to Effort’s Setup checks. [GitHub CLI skill installation](https://cli.github.com/manual/gh_skill_install)

```sh
gh skill install connorbell133/Effort --all --agent codex --scope user
```

You can also [link the skills from your checkout](docs/reference/setup.md#install-the-cli-and-skills). Codex CLI 0.174.0 can discover the same GitHub marketplace as Claude Code. If you use the plugin route, check for an enabled installation in the CLI and look for the skill in a fresh thread’s `$` picker. Effort’s Setup check looks for direct skills on disk.

```sh
codex plugin marketplace add connorbell133/Effort --ref main
codex plugin add re@rex-effort
codex plugin list --marketplace rex-effort --json
```

### Get help with your first effort

Explicitly invoke `/re:setup-effort` in Claude Code or `$setup-effort` with direct Codex skills. The guide starts with read-only checks and asks before each change or approved batch. Before installing skills, you can paste this into either harness:

> Help me run my first Effort on this Mac. Start with read-only checks. Ask which local project and harness I want to use and whether I want a local report, GitHub PR tracking, or Linear. Tell me what works, what is missing, and the next command. Before installing anything, editing configuration, opening a service, or starting an agent, show me the action and wait for my approval. Direct me to the tool’s own sign-in flow for credentials. If a matching effort already exists, offer to resume it. Finish by showing me the named worker and a report I can open from its Inbox.

## How it works

Effort Core runs as a persistent Node service. Its package under `engine/node/` can build, start, and test on its own. Desktop bundles that engine, and the existing `bin/rex-effort` entry point supports standalone commands and older hosts. Desktop, the CLI, and the browser live under `apps/desktop/`, `apps/cli/`, and `apps/web/`. Electron and the browser share the React renderer in `packages/ui/`. [Engine development](engine/node/README.md)

Desktop and the HTTP gateway share an engine launcher. Desktop uses its bundled engine unless you select a separately installed executable with `REX_EFFORT_ENGINE_EXECUTABLE`. Older desktop installations can still supply an absolute Node script through `REX_EFFORT_ENGINE_ENTRY`. [Engine launcher](docs/reference/engine.md#engine-launcher)

Opening `rex-effort tui` for a registered effort starts or reconnects to the local engine. Quitting the Board leaves the engine running, including nudges and other automation. Plain Rex sessions, external effort config files, and `REX_EFFORT_DIRECT_ENGINE=1` use the standalone Board path. [Terminal Board lifecycle](docs/reference/engine.md#terminal-board-lifecycle)

![Effort connects its desktop and browser clients to a shared engine that coordinates Rex blocks and coding harnesses](docs/assets/architecture.svg)

For an engine installation that will be paired with separate clients, build with `pnpm --dir engine/node build --engine-only`. Build the public CLI separately from the command catalog and the compiled TypeScript SDK.

After an SDK request loses its reply, call `recover()` on the `EngineRecoveryError` to retry a read, check the original receipt or identify what to inspect. Keep the client on the original host and retain the same durable request ID and inputs. For Board reads, supply the current host, effort and revision. Confirm the original scope before a write-shaped repeat. [SDK request recovery](docs/reference/engine.md#sdk-request-recovery)

Local SDK clients can edit scoped settings, project overrides and prompts through the private engine. If a note append loses its reply, recover with the original effort, request ID and text. [Private edits and note recovery](docs/reference/engine.md#private-edits-and-note-recovery)

The independently assembled CLI uses `rex-effort-engine` on PATH for local `serve` and its daemon controls. Set `REX_EFFORT_GATEWAY_ENTRY` to the installed gateway entry for `serve --http` and `serve --password`.

[Command ownership and standalone operation](docs/engine-command-inventory.md)

The host keeps local burst timing and coverage from Rex observations, alongside separate queue delays and ask-to-resume timing. The timing file contains timestamps, states, and opaque local identifiers. [Local work timing](docs/reference/engine.md#local-work-timing)

Rex runs the agents and owns their terminal blocks. Effort’s engine tracks their status, reports, and pull requests. Each effort has an orchestrator. A **burst** delegates a task to a worker with a profile and working directory. Profiles choose the harness, model, prompt, skills, and completion checks. A burst finishes through Effort: `rex-effort pr` opens its pull request, `rex-effort checks` shows what is failing and left, `rex-effort proof post` posts proof, and `rex-effort done` records it only once its checks pass. In a repo with no GitHub remote there is no pull request: a burst finishes on its commits and report, and the Start a burst dialog says so. A burst that changed nothing since it started finishes on its report too. Effort records the effective finish checks and PR intent when it launches a burst. The engine attributes verification and PR evidence to the work round it can confirm. [Finishing and caller-specific Git configuration](docs/reference/bursts.md#finishing). Each worker gets a worktree of its own, or shares a checkout: then writers split it by file area (`burst --in CHECKOUT --owns src/api`) and helpers edit without committing, with Git hooks for that checkout alone refusing what each may not do ([Shared checkouts](docs/reference/checkouts.md#shared-checkouts)). The human owns the merge. What a checkout runs is held, one block at a time: `rex-effort port` leases a free port, `rex-effort service start NAME -- CMD` runs a server in a block of its own with that port in `$PORT`, and `rex-effort hold` claims a database or file exclusively ([Ports, services and holds](docs/reference/checkouts.md#ports-services-and-holds)). The orchestrator records its verdict on each result with `rex-effort accept` or `reject` (a rejection goes back to the worker with what is missing), and `burst --after BLOCK` queues work that starts in that block's checkout once its current work round is accepted. Another burst after the same predecessor waits while a prior launch may already be running. [Accept, reject and queued bursts](docs/reference/bursts.md#accept-reject-and-queued-bursts).

Rex has no hidden sessions, so each session Effort creates (a new effort's lead, the standing `Burst` session, or one reopened after Rex lost it) shows in the Rex app's sidebar. Effort asks each connected Rex app to collapse it to its header line; the effort's Terminal tab and **Open in Rex** still reach it. Set `collapse_in_rex` to `false` in `~/.rex-effort/burst.json` (or an effort's `burst`) to leave new sessions expanded. [Burst config](docs/reference/bursts.md)

A local SDK client can resolve, check and create a burst using its working directory and Rex caller context. The owner checks the selected effort and records the launch under the original request ID. [Caller-aware bursts](docs/reference/engine.md#caller-aware-bursts)

Approved CLI launches using `--from-orchestrator` or `--after` share the engine’s request receipts. If the CLI reports a request ID after a lost reply, inspect the Board and Rex before starting another burst.

Use **Accept work** or **Reject work** on a completion report in the dashboard. The dashboard and CLI use the same verdict checks for the work round. The engine resumes its automatic queue starts after a restart when Rex dispatch had yet to begin. If the host cannot confirm a dispatch, use **Check request** and inspect the Board and Rex before retrying. [Burst write locks](docs/burst-write-locks.md)

The connected dashboard reads launch settings and profiles, checks the burst, and submits it through the running engine. When the dashboard detects before dispatch that an older Node engine lacks an operation, it can use the bundled engine for that operation. If the engine is unavailable or is another implementation, the dashboard shows an error instead: start or update that engine. The `rex-effort` commands remain available from a terminal.

One effort can start another with its kickoff already in place: `rex-effort new CHILD --repo CHECKOUT --kickoff FILE` writes the kickoff into the child's state before its orchestrator starts and records the block it came from. The child reads it with `rex-effort kickoff` and replies with `rex-effort kickoff --ack "goal; first action"`. Proof recordings work the same way: `rex-effort record PR` asks a recorder (as the Board's `R` does), and the recorder answers with `rex-effort recorded PR URL` or `rex-effort record-blocked PR "why"`, recorded in the effort’s action log. [Kickoff](docs/reference/bursts.md#kickoff), [Recorders](docs/reference/board.md#panes-and-keys)

If a recorder command reports an unconfirmed result and prints a request ID, rerun the same command with `--request-id ID` to recover that operation. If its effect is still uncertain, check the recorder’s terminal before starting another request.

Delivery and cleanup accept an explicit effort config path with `-e`. The CLI runs these operations through the local engine process with the invoking shell’s Git and GitHub configuration. For `proof post FILE`, a relative path is resolved from the invoking checkout.

| Settings scope | Where it lives |
| --- | --- |
| Global harnesses, profiles, and voice model | `~/.rex-effort/burst.json` stores your overrides to the [starter defaults](starter/burst.json). |
| Telemetry consent | `~/.rex-effort/telemetry-consent.json` controls separate, off-by-default remote diagnostics and usage permissions on this machine. [Telemetry and privacy](docs/effort-telemetry-privacy.md) |
| Project context wording | `texts.project_context` wraps the project's settings, and `texts.project_fields` holds one template per line of them (`project`, `folder`, `repo`, `prefixes`, `linear_projects`, `jj`, `default`, `profile`, `checkout_policy`, `bootstrap`, `conflict`). They appear in kickoffs, burst briefs and handoffs. An empty template leaves its line out. [Project settings](docs/reference/bursts.md) |
| Proof recording request | `texts.record_request` in burst settings sets the recorder prompt line. An effort's existing `recorder.request` takes precedence. [Recorders](docs/reference/board.md#panes-and-keys) |
| Project name, context folders, profiles, Linear mappings, and checkout bootstrap | Effort stores these by host and checkout root outside the repository. [Project settings](docs/reference/config.md#project-settings-and-dedicated-leads), [Checkout bootstrap](docs/reference/checkouts.md#checkout-bootstrap) |
| Effort ownership, harness overrides, and lifecycle | `~/.rex-effort/efforts/<name>.json` stores effort settings, including `project` and the engine-managed `project_lead`. [All settings](docs/reference/config.md#config-all-keys-optional) |

On the terminal Board, press `3` and Enter on a checkout to use the same checkout actions as the desktop map.

For a configured effort, the local engine serves `holds`, `hold`, `release`, `writer`, `changed` and `checkouts` when it is running. The CLI uses the same commands and output on its own. A waiting `hold --wait` still shows progress in the calling terminal. Claude and Codex edit hooks use the checkout's installed guard and report a refusal if the engine loses an in-flight edit check.

The dashboard’s checkout actions and the CLI use the same host engine when it is available. The CLI can still run fork, checkpoint, merge-back, catch-up and abandon on its own. If a merge-back reports conflicts, choose where to resolve them, commit there, and run merge-back again. A harness switch preserves the original Rex block or records its successor. If the replacement fails before it is confirmed, return to the original block and check its session before retrying.

Sweep and Archive effort show a preview before applying changes. Sweep reports each resource it changed or kept. Archive lists what it leaves on disk (worktrees, local and pushed branches, the effort config); sweep first to remove merged ones. An archived effort keeps its name until its config and state folder are removed. A checkout whose branch, claims, uncommitted paths or ignored files changed is kept for another preview. Archive still applies when a block or burst in its preview closed since (an orchestrator retiring its burst), but a new block or burst, or a burst's own files changing, needs a new preview; the dialog reloads its preview as the effort changes and says any refusal in the dialog. A confirmation waits for another cleanup of the same effort to finish. Sweep updates a main checkout only when its own effort works in it, never one another effort owns or works in, and never one with uncommitted changes (the preview says it is kept and why). Every change in the preview can be unticked. `rex-effort sweep`, `retire` and `archive` show the same preview in a terminal. Their `--yes` commands make and check a fresh plan.

The checkout commands also work in native Jujutsu workspaces. A native fork runs the project’s checkout bootstrap, and a checkpoint in a shared workspace respects the writer’s area. Sweep archives native merged-back forks, and you can keep or abandon orphan checkouts by path. A checkout another effort has, or one a block of another Rex session works in, is never this effort's orphan, and `abandon`, `merge-back` and sweep leave it alone. [Jujutsu checkout commands](docs/reference/checkouts.md#native-jujutsu-workspaces)

**Checkout policy** decides where bursts work. By default (`automatic`) each burst that changes code gets its own worktree from the latest remote default branch, read-only bursts join as helpers, and a new effort starts its orchestrator in a worktree of its own, leaving your main checkout untouched (`rex-effort new … --in-place` keeps the old behaviour). An effort's config, state and branch are named from its name, so names that differ only in case, spaces or punctuation (`qa-s3-a`, `QA-S3-A`) are one effort, and a second one is refused before anything starts. Set it globally, per project or per effort, in **Settings → Agents → Checkout policy** or with `rex-effort config set burst.checkout_policy.mode ask`:

Run `rex-effort scorecard` for a weekly summary of launch, burst work and queue timing, verified work, PR conversion, recovery, UI failures, and command outcomes. The report shows local coverage and can filter by release. With usage consent, `rex-effort scorecard --posthog` publishes a completed device week of aggregate metrics. [Weekly scorecard](docs/reference/scorecard.md#weekly-product-and-release-scorecard)

The dashboard Burst dialog previews the Automatic checkout before you approve it. A burst's branch and worktree are named from its name, lower-cased with punctuation and spaces turned into `-`, so `a.`, `-a` and `A` share one. While that branch or worktree exists, `burst --check`, the dialog and Start refuse a second such name and name the burst that has it, whatever the policy; pick another name. Choose **Run → After…** to queue a burst in the preceding burst’s checkout. The checkout map shows queued work under that checkout.

After the host confirms a burst, the dashboard looks for its queue entry under **Checkouts** or its agent block under **Blocks**. If the matching row is still missing while you’re viewing the dashboard, Effort can record a local incident and read that effort’s Board again once. When the same launch appears, Effort records the recovery.

Effort stores bounded launch timing observations and incident history in the desktop’s local state or in the browser’s storage. The records use times, outcome categories, and randomly generated identifiers. Recent incidents are available under **Settings → Setup → Local incident history**. [Verify visibility incidents](docs/burst-launch-baseline.md#verify-visibility-incidents)

If a burst reply is interrupted, open the effort dashboard on the same app or browser. **Check request** looks up the original request, even if the Board is unavailable or the Rex session is gone. Use **Dismiss after checking** only after inspecting the Board or Rex. Effort saves the request ID on this device without saving the burst text. The desktop app can check the saved request while Rex is disconnected, as long as the Effort engine is running.

| Setting | What it does |
| --- | --- |
| `checkout_policy.mode` | `automatic` (starter), `ask` (a burst that names no checkout waits for your approval of its proposed layout; the orchestrator shows it to you), or `manual` (every burst names its checkout) |
| `checkout_policy.max_checkouts` | The most worktrees this effort's bursts have in use at once: a whole number `0` or more, `0` for no cap; anything else is refused. Starter: `0`, no cap |
| `checkout_policy.protected` | Checkouts no burst may write in. Starter: `["main"]`, each repository's main checkout (its submodules with it); `[]` protects nothing |
| `checkout_policy.pinned` | Checkouts a writing burst reuses, on a new branch from the base, before a new worktree is made: only when no block in any session works there, it is clean, and its HEAD is in the base. Sweep keeps it, detached at the base, once its PR merged, in every effort whose policy lists it (pin globally to cover them all). Starter: none. [Reference](docs/reference/checkouts.md#checkout-policy) |

The **Start a burst** dialog asks the engine the same rules the launch enforces: a checkout it would refuse (a protected one, or one another writer already writes, such as the orchestrator's own) shows why in the dialog, and **Start burst** stays disabled. If a start still fails, the reason stays in the dialog until you dismiss it. The app's refusals name its own choices (a profile, New worktree, a setting) instead of CLI flags; the CLI keeps its flag wording.

Launches targeting the same checkout take turns preparing it. If another launch already holds the checkout, wait for it to finish and then retry. Launches into different worktrees can prepare them concurrently, even when pinned checkouts are configured. [Burst write locks](docs/burst-write-locks.md).

Move a running burst with `rex-effort burst --replace BLOCK --move-to CHECKOUT`. To queue it after another burst and preserve its original checkout and edits, run `rex-effort queue defer BLOCK --after OTHER --preserve-work`.

If Rex could have created a block but its reply was lost, Effort keeps the launch checkout. **Check request** shows the recorded checkout when the host has one. Inspect it and the Board before starting another burst.

Effort Core provides scoped terminal reads and service operations over its local client protocol. The [engine reference](docs/reference/engine.md#terminal-and-service-operations) describes capture and recovery behavior. CLI cleanup previews exact resources before applying a change. [CLI cleanup and reopen](docs/reference/engine.md#cli-cleanup-and-reopen)

The desktop **Changes** tab reads live checkout diffs and archived pull request diffs from the engine on the block’s host. Connected desktops use that host’s Git, Jujutsu and GitHub CLI. [Checkout and pull request diffs](docs/reference/engine.md#checkout-and-pull-request-diffs)

**Run** on a shell command in chat opens a Rex window on the block’s host and leaves your current window focused. The new block appears on that host’s Board. [Running commands in Rex](docs/reference/engine.md#run-windows)

## Use it from your phone

Run Effort on an always-on Mac and connect your devices to the same tailnet. Start the bridge on the host, then expose it using [Tailscale Serve](https://tailscale.com/docs/reference/tailscale-cli/serve):

```sh
rex-effort serve --http
tailscale serve --bg --https=8445 http://127.0.0.1:5199
tailscale serve status
```

Open the HTTPS URL Tailscale reports from an authorized device. You can read chats, reply to agents, start bursts, review changes, and inspect terminal output through that UI. Add the page to your phone’s Home Screen for a standalone window.

`rex-effort serve --http` is the bridge with no desktop app. The desktop app serves the same bridge on the same port while it is open, so run one or the other. A source checkout serves the interface to browsers after `pnpm --dir apps/desktop build`. To keep the host working after you log out of its terminal, install the login services:

```sh
rex-effort serve --install          # the engine: nudges agents and collects status
rex-effort serve --http --install   # the bridge: browsers and other hosts
```

**Keep access private.** Without a password, tailnet access rules alone control who can reach the bridge, and reachable clients can issue commands on the host. To ask for a password as well:

```sh
rex-effort serve --password show    # prints the host’s bridge password, making one if there is none
rex-effort serve --password reset   # a new one: every browser and connection signs in again
rex-effort serve --password off     # back to no password
```

A browser then gets a sign-in page first, and a connection from another Effort carries the password. It takes effect at once, with no restart. Private hosting keeps the runtime and files on your machine; prompts and code sent to Claude or GPT still go to the selected provider.

This setup uses a macOS host and the desktop-hosted bridge.

### Run the gateway separately

Install the gateway and SDK packages, start the engine, and supply a web build with `index.html`. In a checkout, install dependencies in `packages/ui` and `apps/web` before running `pnpm --dir apps/web build`. The gateway connects to the running engine and serves the assets on loopback. Use the same Effort home for its configuration and bridge password.

For a build using only the web, UI, and SDK source packages, follow the [isolated gateway verification](packages/gateway/README.md#verify-an-isolated-build).

```sh
rex-effort-engine serve --daemon    # keep the engine running in a separate terminal
export REX_EFFORT_GATEWAY_ENTRY=/path/to/gateway/node_modules/@effort/gateway/bin/rex-effort-gateway.mjs
export REX_EFFORT_WEB_ROOT=/path/to/web/dist
rex-effort serve --password show
rex-effort serve --http
```

Set `REX_EFFORT_ENGINE_SOCKET` for an engine using a custom socket. The gateway defaults to `serve.sock` in Effort's state directory and the same loopback port setting as the desktop. With only the socket configured, the gateway attaches to the running engine. To also start a local owner, use `rex-effort-gateway --engine-executable /absolute/engine` or set `REX_EFFORT_ENGINE_EXECUTABLE` before running `rex-effort serve --http` with the default socket selection. Stop the gateway independently of the engine. [Engine launcher](docs/reference/engine.md#engine-launcher)

On macOS, keep the configured gateway running at login with `rex-effort serve --http --install`. Run `rex-effort serve --http --uninstall` before removing the gateway. The engine's login service is controlled separately by `rex-effort serve --install`.

The standalone gateway supports the Board, burst submission and recovery, sending messages, recorded chats, and saved scrollback. Open a block link directly after a gateway restart. The gateway resolves the block on the host named in its ID. If Rex is unavailable and the gateway needs the archive inventory to resolve a block, the read needs an explicit effort. The desktop-hosted bridge also provides review actions, attachments, dictation and desktop setup. [Browser and API reads](docs/reference/app.md#http-bridge-phone-and-attachments)

When the desktop or standalone gateway loses the reply to local setup, submit the same selection to check its original request. If the owner still has no matching receipt, check the Board before starting another setup. [Gateway recovery](packages/gateway/README.md#provisioning-recovery)

## Remote hosts

One Effort can show projects from several machines. Each host runs Rex, its own engine, and its own bridge, as in [Use it from your phone](#use-it-from-your-phone). Your app is one more client of each: agents, checkouts, transcripts, and settings stay on the host they belong to.

The owning engine serves saved chats and tool images, including archived conversations while Rex is offline. It also handles local desktop incident history and honors this machine’s telemetry consent. [Engine reference](docs/reference/engine.md)

1. On each host, run `rex-effort serve --http` and `tailscale serve`, and note the HTTPS URL.
2. In the app, open **Settings → Connections**, choose **Add connection**, give the host a short name such as `studio`, and paste its URL. If the host has a bridge password, enter it too.

The host’s projects, efforts, and sessions join the sidebar under its name, with their inbox and notifications. To start a project there, open the sidebar’s project dropdown, choose **Add project…**, pick the host, then pick the checkout from that host’s folders.

On current hosts, the effort dashboard shows when that host last observed its Board. Desktop and browser clients keep the last Board they received while its host reconnects and reload that Board when they miss an update. Other hosts’ Boards stay available. Older hosts continue to work and do not display a Board observation time.

| Setting | What it does |
| --- | --- |
| `hosts` | Connections to other hosts, name → bridge URL, in `~/.rex-effort/burst.json`: `rex-effort config set hosts '{"studio":"https://studio.example.ts.net:8445"}' --global`. Starter: none. [Reference](docs/reference/config.md#remote-hosts) |
| `bridgeNames` | Names besides localhost and `*.ts.net` this host’s bridge answers at, such as `["effort.example.com", "*.pods.example.com"]`, for a host behind your own HTTPS proxy on another private network. Answered only while the host has a bridge password. Starter: none |
| `REX_EFFORT_HTTP_PORT` | The bridge’s port on `127.0.0.1`. Default `5199` |
| `REX_EFFORT_BRIDGE_PASSWORD` | The bridge password from the environment, for a container that is given it; it comes before the one `serve --password` keeps |

**Outside a tailnet.** A host on another private network (a VPN, a cloud network) works the same way with three things of your own: an HTTPS proxy in front of `127.0.0.1:5199` that keeps the request’s Host, that name in the host’s `bridgeNames`, and a bridge password. A connection’s address outside the tailnet must be `https`. Connections’ passwords are kept in `~/.rex-effort/host-passwords.json`, readable by you only, never in `burst.json`.

An effort or block on another host carries the connection’s name after its id, as in `main@studio`. While a host is unreachable, its last known efforts stay listed as not live, a dashboard keeps the last Board it showed, and actions on them say the host is not reachable. A host that runs another Effort version still connects; Settings → Connections says so.

In a browser (`rex-effort serve --http`), Settings → Connections lists that bridge's connections and their state read-only. Connections and their passwords are added and changed in the desktop app on the machine serving the page, and a connection's Setup checks are shown there too.

Rune’s Settings → Connections supports Add, Edit, and Remove when this Mac already has an owner and gateway that support committed connections. Review the change before confirming. If Rune loses the reply, **Check receipt** checks the original change on this Mac. Legacy connection settings stay available through the desktop app without automatic conversion.

What stays on this machine: the native terminal view, **Open in Rex**, setup commands in Terminal, and Linear key management. A remote block’s terminal shows its screen with navigation keys, as in a browser. Dictation transcribes on the machine you speak into.

## Harness and model support

| Harness | Current integration |
| --- | --- |
| **Claude Code** | Chat history through its session hook, model controls, terminal access, and profile skills delivered as a plugin. |
| **Codex** | Chat history, session details, and daemon-backed messaging when its app-server is available; terminal fallback otherwise. |
| **OpenCode** | Starter harness and terminal access. Integrated transcript chat is not implemented; model and effort come from OpenCode’s configuration. |
| **Custom commands** | Configurable CLI launches. Rich chat, model controls, and skill delivery depend on a supported harness adapter. |

Choose models your harness supports and your account can use. Effort is extensible through harnesses and profiles; it does not provide a universal model endpoint. Switching between harness kinds starts a fresh context with a handoff, while retaining recorded history.

## Contributing

Start with [CONTRIBUTING.md](CONTRIBUTING.md) for the development loop, code map, test commands, and what to include in a pull request. GitHub Actions can open the version PR. Merging a desktop version increase into `main` builds a signed draft for a maintainer to test and publish. [Prepare a macOS release](CONTRIBUTING.md#prepare-a-macos-release). Testers can manually install a signed candidate DMG from a public prerelease while installed clients continue receiving stable updates. [Publish a release candidate](docs/macos-release.md#publish-a-release-candidate)

Useful contributions include reproducible setup fixes, harness compatibility, accessibility and mobile improvements, and regression tests for coordination logic. For behavior changes, update the documentation and agent conventions alongside the code.

## Reference and acknowledgments

- [Full technical reference](docs/reference/README.md): CLI commands, settings, signals, recorders, and runtime details.
- [Repository guidance](AGENTS.md).
- [Rex](https://www.superlogical.com/rex) provides the terminal and process infrastructure.
- Parts of the interface are adapted from T3 Code. Retain the [bundled T3 Code license notice](packages/ui/src/components/ui/LICENSE-t3code).

Effort's own code and documentation are licensed under the [MIT License](LICENSE). Third-party material remains subject to its accompanying license notices.
