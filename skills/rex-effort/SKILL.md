---
name: rex-effort
description: Run multi-agent efforts in Rex with rex-effort - one Rex session per effort, an Orchestrator window, agent blocks detached into folders, serve as the engine and an optional Board cockpit, burst, handoff, the NEEDS YOU, DONE and RECORD conventions. Use when you are the orchestrator or an agent in a rex-effort session, when asked about a block ("how does X work in block Y"), to kick off or burst agents for an effort, or to launch another effort from a configured Mac.
---

# rex-effort

A Rex session = one effort. Tool: `rex-effort` (see the README in the source checkout).
Config `~/.rex-effort/efforts/<name>.json` (`"session"` = Rex session label, `"session_id"` = its Rex id, which Effort follows through renames); state `~/.local/state/rex-effort/<name>/`.
`doctor` and explicit configuration repair work with the daemon stopped. The installed `touched --check` hook asks a compatible local owner for an edit decision. An unconfirmed edit check denies the edit.
Check you are in one: `rex-effort config` (resolves the current session). After a compaction or a fresh start, run `rex-effort handoff` first.

Use Rex's terms with users: **session** (the effort), **window**, **block** (a terminal pane;
id `block:…`), **placed** / **detached** (in a window / running in no window), **label**.

For an Apple Silicon DMG installation, move Effort to `/Applications` before starting a session. Its bundled CLI is
`/Applications/Effort.app/Contents/Resources/bin/rex-effort`. Use that path when the CLI is absent from PATH.
For an installation that predates in-app updates, replace it once with the signed release DMG. The packaged app checks
for stable updates at startup and every four hours. Use **Effort → Check for Updates…** or the sidebar notice by Settings.
Choose **Download update**, then **Restart to update** when ready. **Later** defers that version until the next launch,
a newer version, or a manual check.

For a desktop release, run **Prepare macOS release** on `main` and review the version PR linked in its summary.
Landing the version bump builds a signed draft. A maintainer tests the download before publishing it.
For an authorized public RC, dispatch **macOS release** on `main` with a future version such as `0.1.3-rc.1`.
Testers install the prerelease DMG manually. After a partial upload, retry the original **draft** job.

## Reading live terminals from a source checkout

Use `rex-effort live sessions`, then `rex-effort live blocks SESSION_ID` and `rex-effort live capture BLOCK_ID`.
The native conversation’s Terminal view scales the full Rex grid while observing. A focused terminal can resize an unowned grid. Choose full IDs from the lists. `rex-effort live watch` streams events without acting on efforts.
The CLI and terminal Board use Node 24. For a registered effort, `rex-effort tui` starts or reconnects to the local engine. Quitting the Board leaves the daemon running, including nudges and automatic actions. Plain Rex sessions, external effort config files, and `REX_EFFORT_DIRECT_ENGINE=1` use the standalone Board path. A standalone Board can act while no service holds its automation lease.
The Mac app starts or reconnects to Effort Core automatically. Set `REX_EFFORT_ENGINE_EXECUTABLE` to select a separate engine executable. `REX_EFFORT_ENGINE_ENTRY` still accepts an absolute Node script. Its default page (`/`) is a compact project picker from the real portfolio;
selecting a project opens its dedicated team lead conversation, and unowned sessions stay under Other sessions.
Home never auto-selects the last project or starts a lead. New effort + and the sidebar + open the creation form at `/new`
on desktop and mobile. Activity never redirects either page. Direct effort and chat links still open the selected work.
Burst, signals, transcript hooks and other effort commands use the same CLI as before.
The connected dashboard loads launch settings and profiles and submits bursts through the running engine. When the
dashboard detects before dispatch that an older Node engine lacks an operation, it can use the bundled engine. If the
engine is unavailable or is another implementation, the dashboard shows an error: start or update that engine. The Mac
app reads Boards, terminal screens and Rex events only through the engine, never Rex directly: while the engine is
stopped it shows that the engine is required and reloads when the engine returns.
A trusted local SDK caller can use `burst.caller.resolve` with its working directory and Rex context, then pass
the resolved selection to `burst.caller.check` or `burst.caller.create`. Supply brief text and a durable request
ID for creation. Check the original receipt if the reply is lost.

When using the private SDK, choose global or effort scope explicitly and use the project operation for project overrides.
If an SDK request loses its reply, call `recover()` on the `EngineRecoveryError`. Keep the client on the original
host and retain the durable request ID and exact inputs. For Board reads, pass
`{ board: { host, effort, revision, retiredEpochs } }` with the current observation.
Return `true` from `confirmRepeat` only after inspecting the original scope and intervening work. A same-ID
repeat of a terminal, service, lease or note request can perform the write if the host has no recorded intent.
Check pending or missing receipts before starting a new mutation. For uncertain external effects or long-running
work, inspect the original target or status. Work can continue after a disconnect.
The desktop and browser dashboard show each current host’s last Board observation. After a gap or reconnect, the dashboard retains the last Board it received and reloads it from that host. The observation age increases while the host is unavailable.
In the Mac app, a live orchestrator or agent without recorded chat history shows its Rex terminal. Its composer still sends to the block. On the local desktop, Chat / Terminal switches to the existing block without placing it. The local engine verifies the session and block when opening or refreshing the native terminal. If the engine asks for an update, reconnect to an engine that supports native attachment. Selecting Terminal puts keyboard focus in the fitted block. Shift+Tab returns to the controls. Open in Rex selects it externally and may move a detached block into the Block window.

Use `burst --dir` for an existing Jujutsu workspace. Each workspace has its own one-writer check.
Secondary workspaces share their primary project. Changes uses live Git in colocated workspaces.
**Run** on a shell command in desktop chat opens a new Rex window on the block's host without taking focus.
If the result is uncertain, check that host's Board before starting another run.
The desktop Changes tab reads checkout or archived PR diffs from the owning host’s engine. For a connected host,
qualify both the effort and block with that connection. Update the owner if its engine does not support `block.diff`.
To read a workspace’s recorded `@` patch, enable **Recorded Jujutsu changes** in its project dashboard, then select **Recorded @** in Changes. Saved edits appear there after jj snapshots them.

## Project ownership and dedicated leads

The native sidebar groups known projects by host and canonical checkout root, including worktrees. New efforts save
`project: {host, root}`; legacy live efforts infer it from the orchestrator cwd. Same-named folders stay distinct.
Only an explicit project selection, sidebar action or `rex-effort -e EFFORT project-lead --host local --json` creates a dedicated lead.
The Mac Projects picker offers **Open existing folder** and **Start in an empty folder** during discovery. For a new folder, choose a parent and confirm the displayed full path before creation. The sidebar’s **Add project…** opens a local folder. Confirm the working root if the selected directory resolves elsewhere. To inspect the owner and saved lead without opening it, use `rex-effort project-lead --repo /absolute/folder --inspect --json`. To open it, omit `--inspect`.
The identified project shows its own draft and available Team Lead history while the configured agent connects. **Change agent** on the picker applies to this opening. **Retry** retains the folder. Send requires the same live block, recorded harness session and readable transcript. Switching projects, opening Dashboard or stopping the wait leaves the draft in its window. A plain folder can host a conversation. For parallel worktrees, **Dashboard → Project setup → Set up Git…** asks before creating an empty base commit. Work shows unavailable, disconnected and unmapped integrations in the panel.
If the current Codex daemon no longer holds the Team Lead's thread, the page says "Team Lead can’t be reached", and **How to reconnect** gives the steps to resume it in the same Rex block. The project dashboard and the lead's sidebar row show it as a problem too. **Open Team Lead terminal** keeps that block accessible, including **Type in terminal** in a browser.
Use the sidebar’s Team lead and Dashboard links to switch project pages. The Team Lead header’s adjacent copy icon copies the full Rex block ID (`block:<uuid>`), with no identifier shown in the header.
The project selector above Search shows one project's Team lead leaf first, Dashboard leaf second, then independently
foldable Efforts and Bursts groups, including empty groups. There is no project folder level. Switching projects opens
their lead; deep links, reload and Back sync the selector. The chooser opens below the selector and includes Other sessions and Archived.
Effort titles open their orchestrators; each effort's fold keeps its bursts. Project Bursts shows direct lead bursts
and descendants only. **Mark all read** beside a Bursts count clears unread completions for that group on this
device, including bursts hidden by filters. Completions detected from a printed `DONE:` marker stay read across
refresh and recording. The lead's Dashboard keeps services and other lead blocks reachable.
The eye beside **Efforts** (**Show active efforts only**; **Show all efforts** while it is on) keeps the efforts that are working, need you, have problems or have an unread report, opened so their bursts show; the **Bursts** group stays. Reading the last report of an otherwise quiet effort hides it. Each project remembers its eye setting and the normal hierarchy keeps its folds.

The bursts **Open** filter includes idle and unfinished work. **Working** focuses on observed running workers and keeps the selected conversation, decisions and unread reports reachable. Other bursts remain in the fold. A current verified DONE remains completed after reading its notification; later work can invalidate it.
Each **Completed** group starts collapsed and remembers its own disclosure setting across navigation and parent folds.
Tiny muted Bot, parallelogram, lightning and terminal marks identify the lead, real efforts, bursts and plain sessions respectively;
group labels have no glyph.
Burst rows keep lightning on the left and show their registered effective harness quietly before status; full names
are available in row tooltips/accessibility labels and the chat model picker, without inferring from profile names.
Burst PR numbers and indicators in the Mac app show green for merge-ready, orange for queued or running CI, red
for failed CI or requested changes, and purple for merged. Closed PRs and unconfirmed readiness use a neutral
color. Read the status in the tooltip or accessible label.
For an existing lead, `rex-effort -e EFFORT project-lead --host local --json` resolves the current Rex session
and block under the project lock. A verified older Codex lead reuses the thread recorded against its own block.
When Rex lost the lead's session, the command reopens it in the same effort, resuming its recorded conversation. When the lead was archived, exited, or its block disappeared, the command creates one replacement.
A closed block’s saved chat is available under **Settings → Archived**. Choose **Open current Team Lead** when
Effort can identify the owning project. Otherwise, open the project from the sidebar. While a new lead is still
starting, the Team Lead page checks the same block again every 1.5 seconds for up to two minutes, then shows Retry. A live lead whose identity cannot be verified reports the Rex session to inspect.
An effort whose Rex session is gone shows **Session gone** in the sidebar, the project dashboard and its own page.
Its page and sidebar row list its recorded chats read only (the orchestrator's first), with its last handoff,
**Archive effort** and **Back to project**. `rex-effort archived` lists the same chats.
Rex has no hidden sessions, so a session Effort creates (a new lead, the standing `Burst` session, or a reopen after
Rex lost it) is collapsed to its header line in each connected Rex app's sidebar; the Terminal tab and **Open in Rex**
still reach it. `collapse_in_rex: false` in `burst.json` (or an effort's `burst`) leaves new sessions expanded.

**Add project…** uses the harness in the project’s default burst profile, also when opened from an existing effort:
that effort’s `agent_cmd` never decides the lead’s harness. A replacement keeps the harness its previous lead started
with, and a lead that failed to start is replaced once the project’s harness differs from the failed one. Pass `--agent codex` or `--agent claude` to either form of `project-lead` to choose
the harness for a new or replacement lead. A healthy existing lead keeps its harness. With `--json`, a known
startup failure writes a recovery code and message to stderr and exits nonzero.

Codex leads start or reconnect to the configured daemon, check whether its provider requires sign-in, and record
the new thread and rollout on the Rex block. Claude leads using the built-in harness load the bundled transcript
hook. A terminal-only lead opens in its existing Rex block. Normal chat uses the recorded conversation. An unconfirmed submission stays with its exact project, block and harness session across app restarts. Check the history before explicitly clearing its delivery notice. For older live leads, recover only their own verified thread and
rollout through the transcript recorder. Preserve prior history when recording a new session.
The lead coordinates bursts and reports through its own normal effort; its role comes from `texts.project_lead` and
persists in harness switches and regenerated handoffs. Do not edit ownership metadata to promote legacy efforts.

For a request to create a separate effort on a known project, use the known checkout, host, and applicable defaults.
Ask only about a blocker and create the effort as soon as the goal and first useful milestone are clear. Use
`rex-effort burst` in the current effort for ordinary worker tasks.

Label the original human request separately from scope, milestones, acceptance evidence, and constraints you add
as Team Lead. Quote the human only when their wording is available and label paraphrases or inferences. Include
your explicit source host, effort name, and full Rex block ID from `rex-effort -e SOURCE board --json`. Write the
kickoff to a file and run `rex-effort new CHILD --repo CHECKOUT --kickoff KICKOFF_FILE --json` in your own block. The
kickoff (a file, or the text itself; one word is a file name, so a mistyped one is refused, not used as the text) is written to `briefs/team-lead-kickoff.md` beside the child's `state` file before
its orchestrator starts, its source effort and block (yours; `--from BLOCK` names another block of your effort) are
recorded in the child's state, and the child's first message names the kickoff path (`texts.new_orchestrator_kickoff`).
There is no race: nothing has to be sent after launch. Keep the handoff pending until the child replies with its goal
and first action.

As the child, read any supplied absolute kickoff path first; `rex-effort kickoff` prints this effort's kickoff and its
source at any time (`--json` for `{path, text, source, at, acked}`). Otherwise use any explicit kickoff text. With
neither, run `rex-effort -e "SESSION_LABEL" kickoff` and `config` before asking for the objective. Reply with the goal
and first action using `rex-effort kickoff --ack "GOAL; FIRST ACTION"`: it is sent to the recorded source block
(`texts.kickoff_ack`, a recorded `send` in both efforts) and noted in the child's state. A kickoff with no recorded
source (written by hand, or `new` run outside an effort) is answered with `rex-effort -e SOURCE send SOURCE_BLOCK_ID "…"`
to the explicitly identified source. Preserve attribution in acknowledgments,
worker briefs, and reports. Attribute parent coordination to the parent even when it arrives with the user role.
Honor newer human steering and work already under way. If the delegated kickoff is missing or unreadable,
request it from the explicit source if available and wait for the handoff.
Use only your own kickoff or handoff and explicitly supplied source details to recover the assignment.
A manual effort without an objective waits for the human.

Read shared settings with `rex-effort -e EFFORT project-config --json`; update with
`project-config --update '{"name":"Project","burst.profiles.backend.model":"gpt-6.2-astra"}' --json`.
Changes use dotted config keys and JSON/plain string values; `null` resets. `folders` is a nonempty array of
`{path, repo?, prefixes?}` on the project host; `linear_projects` is an array of `{id, name?}`. Send array values
as JSON strings. Folder prefixes are nonexclusive ticket context, never a restriction on which tickets can be used.
The original host/root remains the identity after adding folders. Context and mappings reach launches, briefs and handoffs.
The Board/CLI queries the mapped Linear project IDs with pagination; five-minute cached results retain unmatched issues.
Team keys and exact ticket prefixes suggest context folders without filtering ownership. No credentials belong in project settings.
Listing available remote Linear projects and synchronization are unsupported.
Existing non-global config set/patch/unset for `burst.profiles` and `burst.default` routes to the project.
Setting/profile sources report `project`; reset inherits global/built-in, never a hidden old effort override.
Legacy effort files remain intact. Compatible legacy profile values are shared; conflicting values appear as
`conflicts` in project-config and block profile resolution until the project explicitly sets or resets each key.
Effort tickets, lifecycle, checks, harness definitions and wording stay effort-owned. Unknown/offline legacy ownership
retains the prior effort configuration until the actual orchestrator checkout is available.

## Setup and credentials

For first-run onboarding, explicitly invoke `/re:setup-effort` in Claude Code or `$setup-effort` with direct
Codex skills. The guide checks readiness and asks before changing anything. It verifies a first launch by opening
a real report from the new effort. Use `effort-doctor` for an already configured effort.

The app's Settings → Setup and the checklist above sidebar Settings check this Mac before an effort exists. Use
**Check again** after fixing installation, authentication or Keychain access. Checks do not install, log in, start
agents or restart Rex. Custom harness commands remain unverified; only the global default profile is checked.
GitHub authentication does not prove repository permissions. Harness/plugin and Linear setup are optional.
Completed rows show green circle checks with version/identity/connection proof; incomplete required rows are red,
optional rows yellow. Compact rows have a terminal action; the sidebar shows only failed/unverified checks, while
Settings shows all checks and proof, with loading/stale/failure indications alongside retained results. Guide progress keeps the last successful result during refresh/failure without refresh or stale notices. Initial checks
show unknown progress; required connection invalidation still removes verified connection health. The small Setup guide progress card keeps its popup within the sidebar width. Native macOS actions preview their command in the system
terminal and wait for Enter before running it; browser/mobile copies it. Return to Effort and Check again afterward.
Dismiss hides only optional issue reminders on this device, including their guide workload and warning indicator; it never completes a
check or runs setup. Required checks stay visible. Settings → Setup keeps every status/proof row and offers Show
reminder to undo dismissal. Rechecks and reloads retain dismissal for that target; Claude and Codex stay separate.
These fixed actions do not need an effort or a working Rex server. Never paste a Linear key into a terminal action.

Enter Linear keys in the native macOS app's password input and **Save key**; a read-only identity check precedes
replacement. Saved keys live in Keychain, scoped by the canonical global Effort home, and take precedence over the
inherited `LINEAR_API_KEY` for CLI and engine. Never put a key into config, prompts, commands, URLs or reports.
**Remove saved key** does not revoke it and may reveal an environment fallback. Browser/mobile shows status only;
other platforms use the environment. Saving while disconnected works; engine refresh stays pending until reconnect.

## Browser gateway

On a desktop installation, `rex-effort serve --http` starts the built-in browser bridge on loopback. The separate
`rex-effort-gateway` executable can attach to an owner started with `rex-effort-engine serve --daemon`.
To select it with the CLI, set `REX_EFFORT_GATEWAY_ENTRY` to its installed `rex-effort-gateway.mjs`, set
`REX_EFFORT_WEB_ROOT` to the web build containing `index.html`, and set `REX_EFFORT_ENGINE_SOCKET` when
the engine uses a custom socket. `rex-effort serve --password show` uses the same local bridge password as the
desktop. For the default socket, set `REX_EFFORT_ENGINE_EXECUTABLE` to let the gateway start an owner.
Pass `--engine-executable /absolute/engine` directly to `rex-effort-gateway` with any socket selection. The
`--engine` option takes a Node script at an absolute path. Stopping the gateway leaves the engine running.

On macOS, `rex-effort serve --http --install` registers the selected gateway as the browser login job.
`rex-effort serve --http --uninstall` removes that job. Use `rex-effort serve --install` for the engine.

The standalone gateway serves the Board, burst receipt lookup, message sending, recorded chats and saved scrollback.
A block link opens directly on its named host after a gateway restart. When Rex's archive inventory is unavailable,
pass both the effort and block as the first argument to the standalone gateway's `transcriptSlice` or `capture` route.
Use the same host suffix on both IDs, for example `{"effort":"main@studio","block":"block:agent@studio"}`.
Ask `GET /bridge/info` which named routes are available after sign-in. The desktop bridge provides review actions,
file and attachment access, dictation and native setup. Desktop reads saved live and archived transcripts from the owning
engine and reloads observed blocks after reconnect. Local diagnostics follow the engine’s telemetry consent.

If local setup loses its reply, repeat the same selection to check the original receipt. The standalone
gateway retains the request for the configured engine socket across gateway restarts. If the gateway
cannot confirm the request, inspect the Board before starting another setup.

## Switching harnesses

Use the model picker beside Send or `rex-effort switch BLOCK --agent codex --model MODEL`.
A working block requires `--interrupt`. The chat keeps its earlier recorded sessions. The new agent begins with its
handoff. New agents keep the same Rex block ID. On the first switch of an older agent, use the successor ID printed
by the CLI for raw Rex commands. The old ID continues to open its chat and works in rex-effort commands.
If a supervised harness exits, press Enter in its block to restart it.

Claude Code invokes the orchestrator skills as `/re:effort-handoff`, `/re:effort-status`, etc. In Codex type `$` and
pick the corresponding effort skill. The README shows how to link `skills/effort-*` into `~/.agents/skills`.

## Roles (inferred, no registration)
- **Orchestrator**: the one block labeled by config `orchestrator`. Receives kickoffs: "Work through XXX-NNN and all its subtickets."
- **Agent**: any block running Claude Code / Codex. Folder = basename of its git checkout (worktrees resolve to the main repo).
- **Recorder**: block name matches config `recorder.match` (default `^recorder`).
- **Service**: a block running a non-shell process (dev servers).
- **Board / Block windows**: the cockpit; never touch them.

## Orchestrator: delegate, don't build
- Assign substantive implementation, investigation, reviews and fixes to real `rex-effort burst` agent blocks in this session.
  Do not do that work inline or substitute in-process subagents. The orchestrator breaks down the objective, chooses profiles,
  briefs workers, coordinates dependencies, monitors progress, accepts evidence, integrates results and handles decisions.
- Keep routine coordination simple: inspect status and reports, capture blocks, send focused instructions and record decisions
  in notes. Brief workers with scope, dependencies, acceptance evidence and the requested finish mode. Wait for dependencies
  before starting work that relies on their results.
- Inspect reports, diffs and verification evidence before accepting results. Delegate substantive reviews and any fixes,
  including integration fixes, to bursts; a DONE notice alone is not acceptance. Record your judgement: `rex-effort accept
  BLOCK ["what you checked"]`, or `rex-effort reject BLOCK "what is missing"`, which sends the block what is missing.
  When a verdict is refused because the work round or checkout changed, inspect the current report and Board before retrying.
  The command only records the verdict; deciding is yours. Never merge a PR.
- Work that must build on another block's result: `rex-effort burst "task" --after BLOCK` queues it. It starts once you
  `accept` BLOCK, in BLOCK's checkout and on its branch (BLOCK hands that checkout over and becomes a helper there).
  Sent BLOCK more work after accepting it? Review and accept the new round once it is done. This also applies when delivery is uncertain.
  Nothing starts while BLOCK is still working either: the burst stays queued and the engine starts it once BLOCK stops.
  Several bursts after one block start one after another, each once the previous is accepted. `rex-effort queue` lists
  the queue; `queue move NAME N`, `queue cancel NAME`, `queue start NAME` (now). If a start may have reached Rex, other starts after the same predecessor wait even if reordered. Check the Board and
  Rex before cancelling. Treat an older starting entry without a claim as uncertain even after its timer expires.
  Automatic release after cancelling an uncertain start needs fresh acceptance. An older verdict without a recorded round also
  needs fresh acceptance for automatic release. Changed your mind about a burst that has
  not started its work (no commits, no changes)? `rex-effort queue defer BLOCK --after OTHER` closes it and queues the
  same burst (brief, profile, skills, level, holds). The engine starts queued bursts; with no engine, `accept` starts them itself.
  If Rex has not confirmed the close, the deferred entry waits for its archive record. Check the Board and Rex.
  After an engine restart, its automatic starts resume when Rex dispatch had yet to begin.
- If the dashboard cannot confirm a burst launch, use **Check request** before retrying. The Effort engine can read the
  saved launch result while Rex is disconnected. Live block evidence may be unavailable until Rex reconnects.
- When desktop delivery, review, or cleanup asks for a compatible engine, start or update the selected engine. Check the original block after an uncertain delivery before sending again.
- When a worker is blocked or evidence is incomplete, recover it with a focused instruction, reassign the work to a burst in
  an isolated checkout, or report the blocker and decision needed. Do not silently take over the worker's task.
- New efforts, harness switches and regenerated handoffs carry this role from `burst.texts.orchestrator`; it is guidance,
  not a runtime restriction on the agent's tools.
- "New session / new agent for a task" means a block in **this** session: `rex-effort burst`, never `rex-effort new`.
- `rex-effort burst --name DEMO-123 -p <profile> --repo <repo> --brief <file>` (new worktree `<worktrees>/<repo>-<name>`) or
  `rex-effort burst -p <profile> --dir <checkout> "one line"`. A profile is who (harness, model, prompt, skills, finish mode: `report`,
  `pr`, `green`, `standing`); `rex-effort profiles` lists them. Built-in harnesses: `claude`, `claude-lean`, `codex`, `opencode`
  (each with a `kind`, which the Board's `harness` and the Mac app's chat follow; a Codex burst starts its thread in
  Codex's app-server daemon and runs `codex resume <thread>`, so its chat's rollout file is recorded exactly and the
  app sends to it over the daemon, not by typing; with the daemon down it starts as before and its rollout is found by
  the brief its first message names, so keep `{brief}` in `texts.read`). It starts the agent on the brief plus a conventions footer, detaches the
  block into its folder and records it. Name = ticket id when there is one (PRs map to it); without `--name` it is `BURST-n`. A name is 64 characters at most, has no slash and needs an ASCII letter or
  digit: its branch is the name lower-cased with accents dropped (`Ünï 🚀` → `uni`). Names that differ only in case,
  spaces or punctuation (`a.`, `-a`) share a branch and worktree, so a second one is refused (`--check` says so): name it differently.
  A ticket id alone (`rex-effort burst DEMO-123 --repo <repo>`) takes the brief from the ticket itself: its markdown brief in `tickets_dir`, else Linear (images saved beside the brief).
  Profiles inherit global defaults (`~/.rex-effort/burst.json`; prompts in `~/.rex-effort/prompts`, or `$REX_EFFORT_HOME/prompts` when set, skills by name or path). Known projects own burst profiles/defaults in `~/.rex-effort/projects/`; all member efforts and the lead share them. Other burst settings stay per effort.
  Use the profile's harness, model and skills unless the human says otherwise; `--skill` / `--without-skill` change one run, never
  the profile. A skill the harness cannot find by itself (Codex and OpenCode read `.agents/skills` and `~/.agents/skills`, not
  `~/.claude/skills`) stops the burst or switch with the fix; `burst --check` / `switch --check` show it without starting anything.
  Never link or copy a skill into a harness folder to get past it: ask the human.
  The Mac burst dialog checks skills in the selected location. With Repo and Directory blank, it resolves the profile’s place and directory from the selected effort’s orchestrator checkout. Enter an absolute location if that checkout is unavailable.
  After the host confirms a launch, look for its queue entry in **Checkouts** or its agent block in **Blocks**. If
  the row is missing in the focused dashboard, Effort can record a display incident and refresh that Board once for
  the same launch. Effort records late confirmation when the matching row appears. It keeps bounded local timing and
  incident summaries on the desktop or in the browser, using times, outcome categories, and generated identifiers.
  See **Settings → Setup → Local incident history** for recent incidents.
  If the app loses a burst reply, use **Check request** on that effort's dashboard to recover the original submission. The control is also available if the Board is unavailable or Rex is disconnected while the Effort engine is running. Dismiss the notice only after checking the Board or Rex.
  In the Mac app, Settings → Setup applies across projects on this Mac. Settings → Agents → Global defaults edits shared harness and profile defaults; This effort edits effort harness overrides (harness commands and flags change only in the Mac app or with `rex-effort config set`, not from a browser). For project profile overrides, select the project in the sidebar and open Dashboard → Burst profiles. Project profiles choose available harnesses; project-local harness definitions are unsupported. Harness default lets the harness choose. Value source indicators show inheritance; resetting a field removes its override and restores inheritance.
  Settings → Connections in a browser lists the serving bridge's connections read-only: add or change a connection or its password, and read its Setup, in the desktop app on that machine.
  Rune’s Settings → Connections offers Add, Edit, and Remove on this Mac when its local owner and gateway support committed connections. Confirm the change after review. If the reply is lost, use **Check receipt** on the original change before making another edit.
  Settings → Voice sets the dictation model across efforts on the Mac hosting Effort. Whisper small.en is the default; Refresh models lists locally installed Ollama models with audio input. If the selected model is unavailable, refresh the list or choose Whisper in Settings.
  Change it with `rex-effort config set burst.profiles.<p>.<key> <value>` (`--global` for every effort); an unknown key or a value of the wrong type is refused with what is expected, and nothing is written. A profile's `prompt` is a file name in the prompts folder, its `dir` absolute or under `~/`, and its `skills` name each skill once: the engine refuses anything else, with the reason. `rex-effort settings` lists every setting, where its value comes from, and what is broken (e.g. a model or effort on a harness that takes none, as opencode's TUI: `burst` warns, the burst runs on opencode's own). `--agent codex` on a profile with a Claude model runs Codex's default model, and `burst` says so: pass `--model gpt-…` for another.
- A burst is finished when its finish checks pass (PR open, checks green, report written, proof current), not when it prints DONE;
  the engine nudges idle unfinished bursts and raises them as asks after `nudge_max` nudges. `rex-effort blocks` shows `LEFT` for them. A burst whose harness stopped on an error (its Claude or Codex record ends on one) is an ask with that error instead, and is not nudged; fix what it names and send it the task again. A burst whose harness stopped at a startup question Effort would not answer (a trust or other picker whose choice it can't match) is an ask too: answer it in that block's terminal (`rex-effort key BLOCK down enter`). A burst the orchestrator accepted (`rex-effort accept`) is finished whatever its checks say, and is not nudged, until new work makes the acceptance stale.
  A burst in a checkout with no GitHub origin finishes on its commits and report (its PR checks are dropped). So does
  a burst that changed nothing (no commit and no file change of its own since it started). When the
  human takes a burst's local commit as the handoff ("no PR"), accept it. Effort records the effective checks and PR intent
  at launch and tracks verified outcomes per work round.
- A `readonly` profile (the starter `researcher`) may not change its checkout: `rex-effort done` is refused while the
  checkout holds changes it made. Revert only your own edits, file by file (never checkout, restore, reset or stash), and
  put them in the report for a writer; a change that is not yours goes in `rex-effort ask`.
- Writers split a checkout by file area. `--in CHECKOUT` (a path, or a block working there) or `--dir` into a checkout
  another block works in is refused unless the new block joins as a helper (`--as helper` or `--shared`: edits, never
  commits, switches branch, stashes or resets) or gets an area no writer there has (`--owns src/api`, repeatable;
  the orchestrator writes all of its checkout until given an area). Else use `--repo` for a worktree of its own.
  `rex-effort writer CHECKOUT BLOCK [--owns AREA]` moves or splits the writer role (overlapping writers become
  helpers); tell the blocks concerned. Supervised Git refuses a helper’s rebase or pull before it runs. The worktree’s Git hooks refuse a helper’s commit and a writer’s commit
  outside its area and a stash, and report a branch switch, a reset, or a writer's merge or rebase to you (`CHECKOUT name: …`); Claude and Codex edits outside
  an area, or of a file another block has uncommitted work in, are refused before they write. `CHANGED TWICE` means two blocks changed one uncommitted file: decide who keeps it.
  In a block: `rex-effort changed` lists the paths you changed (what rex-effort saw, your area, your commits) for
  your report. `rex-effort checkouts` lists every checkout of the effort's repositories: branch, what a burst
  made it from, its writer and helpers, uncommitted changes, PR, and orphans (a worktree with no block and no PR, never one another effort or Rex session has).
  `blocks --json` gives each block's `checkout` and `checkout_role` (`writer` or `helper`). `rex-effort board` ends with
  the same checkouts as a map (a fork under its parent, the rest under the main checkout; ● working, ▲ needs you,
  ! unfinished, ○ idle, ✓ done or accepted, a helper in parentheses), which the human also sees on the dashboard and the terminal Board's page 3. Holds are exclusive: `rex-effort hold ITEM…` claims a thing (`db:x`, a file) for your own block (`$REX_BLOCK`; `hold BLOCK ITEM…` or `--for` for another) and is refused while another block holds it (`--wait` waits); `burst --holds db:x` claims at start. Need a server? `rex-effort port` leases a free port (held as `port:N`), and `rex-effort service start NAME -- CMD` runs CMD in a service block in your checkout with that port in `$PORT` (CMD is one shell line: quote it whole, `-- 'npm start --port $PORT'`); `rex-effort retire NAME` stops it and frees the port. A block's holds are released when it is retired. A new worktree (`burst --repo`, a fork, a new effort's own checkout) gets the project's checkout bootstrap (`bootstrap.copy` files such as `.env`, then `bootstrap.setup`); `burst` and the brief say what was copied and whether setup passed.
- If a launch reports that another launch is preparing the checkout, wait for that launch to finish before retrying. Independent worktree destinations can prepare concurrently, even when pinned checkouts are configured.
- If Rex could have created a block but its reply was lost, Effort keeps the launch checkout. Use **Check request** to find its recorded path, then inspect it and the Board before retrying.
- Checkouts change only through rex-effort, so it knows each one's parent and base. **Never run `git worktree add` /
  `remove`, or switch branches (`git checkout BRANCH`, `git switch`) in a checkout yourself.** A checkout made outside
  Effort still shows in `checkouts`, marked `not made by Effort`, but has no parent or base to merge back to.
  The host engine runs these checkout commands for the dashboard and CLI when available. The CLI can run them independently during service repair. `rex-effort handoff` records the Rex session, current block IDs and their predecessors so work can resume in the right checkout after a harness switch.
  - `rex-effort fork NAME [--from CHECKOUT | --base REF]` makes a new worktree and branch from a known commit; `burst
    --fork[=FROM] "task"` makes the fork and starts the burst in it (finish mode `report`: no PR for a fork). CHECKOUT
    is a path, a fork's name or a block working there; default yours. A parent with uncommitted changes and a working
    writer: its writer is asked to checkpoint, and the fork waits `fork_checkpoint_seconds`, then starts from the last
    commit and lists the files left out (in the output and the fork's brief). An idle or absent writer: refused, with
    the choice `--from-last-commit` or a checkpoint first (`--ask-writer` asks anyway). Helpers in the parent are told.
    A fork's name is free again once it merged back and is gone. `--fork` takes FROM only with `=`, and not `--base`.
  - `rex-effort checkpoint "what this state is"` commits your checkout as a safe point to fork from. When a message
    asks you for one, run it at your next safe point (it builds, nothing half-done) and carry on. Writers only;
    refused while a merge is in progress (resolve and commit it first).
  - `rex-effort merge-back NAME` merges a fork's branch into its parent's branch locally (never a PR). Conflicts are
    listed first and nothing changes; `--resolve fork` (the fork's agent resolves) or `--resolve parent` (the
    parent's writer resolves) starts the merge, then run merge-back again. The fork's worktree and branch go once
    nothing would be lost; every agent in the parent is told which paths changed. When you open the PR for a checkout,
    list its `merged_forks` (`checkouts --json`). Merge-backs into one parent run one at a time. A fork made from a
    fork that merged back first merges into that fork's parent.
  - `rex-effort catch-up [CHECKOUT]` merges what its base gained (a fork: its parent's branch; a burst: the branch it
    was made from) and says how far it moved.
  - `rex-effort abandon NAME [--force]` removes a fork's or burst's worktree and keeps its branch (uncommitted work
    committed to it first); refused while a block works there or a merge is in progress. Ignored files (`.env.local`,
    a local database) are not kept: they go with the worktree, here and when merge-back or sweep removes a fork, and
    the output names them. `fork NEW --base BRANCH` brings the work back, with the old fork's parent to merge into.
    A worktree with submodules only goes with `abandon NAME --force`: push commits made inside the submodules first.
    A burst that has closed (sweep forgot it, or Archive closed the effort) still made its worktree: `checkouts` names
    it and `abandon BURST` removes it, also with no Rex session after Archive. Once another effort works there, or has
    made a new worktree at that path, it is that effort's and `abandon` refuses it. After Archive the effort's own
    worktree is no longer its orchestrator's: `abandon PATH` removes it the same way.
- In a shared checkout, use supervised Git and leave paths another block is editing alone. The Claude plugin refuses overlapping edits and the orchestrator and both blocks get a notice.
- Use `changed [BLOCK]` for edit evidence and `checkouts` for writer areas. Claude and Codex use the checkout's installed guard. If an edit is refused because Effort could not confirm the guard, wait for the host to reconnect before retrying.
- In a non-colocated Jujutsu workspace, use the same checkout commands. A fork starts from a snapshot and runs the project’s checkout bootstrap. A checkpoint saves the caller’s area and lists what it left in place. Catch-up rebases, merge-back squashes, and abandon bookmarks the change before forgetting the workspace. Restoring an abandoned bookmark keeps the original parent and includes the recovered work in merge-back.
- Sweep previews native merged-back fork cleanup. It parks the directory and keeps a bookmark. For an orphan, choose to leave it in place or run `rex-effort abandon ABSOLUTE_PATH` after checking its revision and changes. A checkout shown as another effort's is that effort's to clean up: `abandon` refuses it.
- **Checkout policy** (burst.json `checkout_policy`, per project or per effort; your first message says which is in effect):
  `automatic` (default): a burst that changes code gets a new worktree and branch from the latest remote default branch
  (fetched first; `--base REF` to start elsewhere), read-only profiles join a checkout as helpers. `ask`: a burst that names
  no checkout is refused with its proposed layout: tell the human in plain words which checkout each block works in, who
  writes and who only reads, and what it starts from, wait for their yes, then run it again with `--approved` (never add
  `--approved` yourself without it). `manual`: every burst names its checkout (`--repo` or `--dir`). In every mode no burst
  writes in a protected checkout (default: each repository's main checkout, its submodules included) and `max_checkouts` caps the worktrees bursts
  make. A second writer of a checkout's area (such as a writer burst in the orchestrator's own checkout) is refused too.
  A refusal says why and what is allowed. `rex-effort burst … --check` gives the `layout` before you start one:
  checkout, `writer` or `helper`, base commit, who else is there, and `refused` / `refusal` by the same rules `burst`
  enforces, so a check that passes is not refused at launch by the policy. The dashboard Burst dialog shows the proposed
  checkout before approval and can queue the burst after another; it shows a refusal and keeps Start disabled, and a
  start that still fails keeps its reason in the dialog until the human dismisses it.
- A new effort (`rex-effort new NAME --repo CHECKOUT`) under the automatic policy starts its orchestrator in a worktree of
  its own, branch named after the effort, from the latest remote default branch (`--base REF` for another; `--in-place` to
  start in CHECKOUT itself). The project's main checkout is left untouched, and the effort still belongs to its project.
- List blocks: `rex-effort blocks` (role, state, DONE/ASK, ticket or task, PR, holds, now). Read one: `rex-effort capture <block> [-n 200]` (scrollback included). Type into one: `rex-effort send <block> '<text>'`; it refuses while
  someone's unsent text sits at the block's prompt (`--queue` waits for it, `--force` overrides: only when the human said so).
  When Effort cannot confirm delivery, check the target conversation before sending again.
  The recipient's chat shows your message as from you (its block), not from the person; Effort's own kickoffs and
  nudges show as from Effort. Run `send` from your own block so it is named.
  Wait for one instead of polling `capture`: `rex-effort wait <block> [--until idle|done|ask] [--timeout S]` (exit 124 on timeout).
  Answer a dialog on its screen: `rex-effort key <block> down enter` (enter, esc, up, down, tab, y, n, 1, ctrl+c, …).
  If a key press is unconfirmed, inspect the dialog before repeating it. The installed CLI needs a running engine to read a screen.
  `<block>` = a block name (unique substring works), the full block id the user copies from the Board, or its last 6+ characters (the Board's `block id` column). Raw `rex` needs the full label (`demo/sample-task`) or block id.
- To answer "how does X work in block Y": capture the block and read its brief/report first. Send it a focused question if
  more investigation is needed, or start a researcher burst; do not take over substantive investigation inline.
- PR titles/branches must contain the ticket id (config `ticket` regex).

For an interactive artifact, link a self-contained HTML file in the checkout or include an HTML code fence. The app previews inline scripts, styles and embedded assets.

## Every agent: conventions the Board reads
- Need the human? Run `rex-effort ask "<one-sentence question>"` in your block, then end your turn. It lands in the user's Inbox (Mac + Rex iOS) and stands until a reply comes or you work again. Don't use it for status updates.
  Local timing measures how long an observed ask waits until Rex sees the burst working again. An observation gap leaves that duration unknown.
- Finished? Write your report, then run `rex-effort done <report path or one line>`. The app's default Active Inbox includes read and unread notifications. An outlined Mark read/Mark unread button in a separate action footer changes read status only; separate Archive/Restore buttons change archive state only. Read status and View report remain in the metadata row. Compact filters select All/Unread/Read, Active/Archived/All, and All types/Completion/Question/Merge. Viewing a linked report in its owning block's File tab, or opening its conversation, still marks its completion read without archiving; repeated report/file-chip opens still select File. Opening Inbox or changing filters marks nothing read. Read and archive preferences persist independently on that device; existing read state is never migrated to archive. Completion read state retains per-block visit semantics, and sidebar completion counts include all unread reports regardless of archive state. The Inbox tab counts every nonarchived notification, regardless of read/type filters. Reading or archiving a question/merge notification never answers it or handles its PR; those decisions remain actionable until resolved. Archive preferences include host/effort, event generation (completion time, question signal/activity time or PR head/update time) and notification content, so new events revive. Legacy rows without reliable generation stay visible with Archive unavailable; completion read controls require a block identity. Notification archives are separate from archived blocks/efforts and never delete reports. Unmet finish checks alone are not a human ask. Both reach the orchestrator once (`DONE name: …`), so it need not poll `capture`. They are records in the effort's action log, not lines on your screen: a wrapped or scrolled line loses nothing. (A printed `NEEDS YOU:` / `DONE:` line is still read as a fallback, for agents that do not run the commands.)
- Finishing a burst: commit, then `rex-effort pr` (never raw `git push` / `gh pr create`: it pushes your own branch, puts
  your name or ticket in the title and uses your recorded base; after an amend or rebase of pushed commits, `rex-effort pr --force`), `rex-effort checks --wait` to see failing jobs and
  what is left, `rex-effort proof post FILE|URL` for proof, then `rex-effort done` with no argument: it records your
  report only once nothing is left, and otherwise prints what is.
  Proof files are read relative to the directory where you run `rex-effort proof post`. If the push times out or the
  engine loses its reply, check the current branch and PR before retrying. The remote may already have accepted the write.
  In a checkout with no GitHub origin there is no PR: its `pr`, `green` and `proof` checks are dropped, so commit, write
  your report and run `rex-effort done`. Do not add a remote or ask for one. If your task was to look and change
  nothing, and you changed nothing, there is no PR either: write your report and run `rex-effort done`.
- Proof video: `rex-effort record PR [--recorder NAME]` (PR is `N` or `owner/repo#N`, without a leading `#`) sends a recorder
  `RECORD #<pr> <worktree> <tickets>` by default and records the request, exactly as the Board's `R` and auto-record do.
  The request line comes from `texts.record_request` unless the effort defines `recorder.request`. As a
  recorder, answer with `rex-effort recorded 12 <url>` or `rex-effort record-blocked 12 "<why>"` (the number without `#`) in your block:
  they are recorded in the action log like `done` / `ask`. If the reply is unconfirmed, run the same command with the printed `--request-id ID` to recover that operation. A printed `RECORDED #<pr> <url>` / `RECORDER BLOCKED ...`
  line is still read off the screen as a fallback.
  Recorders boot the PR's worktree themselves (own isolated server per PR, repo untouched) when config `recorder.setup` is `self` (default);
  with `orchestrator`, the Board asks the orchestrator (`texts.record_via_orchestrator`) to point the shared dev server at
  the worktree and then run `rex-effort record PR --recorder NAME`, which holds the recorder (`proof:owner/repo#N`) until it
  answers (with the command or its printed marker) and refuses a second PR meanwhile. New recorder: `rex-effort recorder-add` (a burst of the `recorder` profile).
- **Never merge a PR** (CLI, API or script). Merge is the user's only gate; ready = open, not draft, CI green, approved, proof current.
- Don't close or relabel other blocks; finished agent blocks are retired from the Board (archives scrollback first).
  Every block rex-effort closes stays in the effort's archive (`rex-effort archived`): its transcript, saved screen,
  report and PRs, readable in the Mac app.
- `rex-effort archive` keeps the effort's worktrees, their local and pushed branches and its config file, and lists each
  in its preview and result. Sweep first to remove merged ones. An archived effort's name stays taken until its config
  and state folder are removed (which deletes its archived chats). A confirmed archive still applies when a block or
  burst in its preview has closed since; a new block or burst, or a burst's own files changing, needs a new preview.
  It waits for another cleanup of the effort (your own `retire`) to finish first.

## Commands

An engine-only installation starts the owner with `rex-effort-engine serve --daemon`. Install the public `rex-effort` CLI separately if you use its workflow commands.

For a separately assembled CLI, put `rex-effort-engine` on PATH for local `serve` controls. Set `REX_EFFORT_GATEWAY_ENTRY` to the installed gateway entry for `serve --http` and `serve --password`.

Use `rex-effort -e LABEL init` to register an existing live Rex session. If the reply is lost, keep the request ID and check for the configuration before trying again. With the engine running, use `-e NAME settings`, `-e NAME profiles --json` and `-e NAME prompt ui.md` for inspection even if Rex is offline. `-e NAME checkouts` needs a live connection.

Outside Rex, `rex-effort -e NAME project-lead --inspect`, `--provider` and `--git-state` read saved
project details through a running local engine. They do not open a lead or initialize Git.

The installed CLI previews and launches bursts through the owner using the caller's directory, block,
and skills. A check skips brief input. The CLI reads `--brief FILE` or `--brief -` before submitting the
launch. Keep `rex-effort-engine` on PATH for launches, the supervisor and the ambient `transcript` and
`touched` hooks.

For a configured effort, `queue start NAME` requests a manual start through the engine and overrides the normal acceptance wait. If the reply is lost, check the Board and Rex before retrying. Use `queue move NAME POSITION` or `queue cancel NAME` with a live Board. Refresh it after a stale selection or lost reply. Leave automatic queue claims to the owner.

The owner handles queue listing and deferral, acceptance, rejection and kickoff acknowledgements. If the CLI reports a lost launch reply, keep its request ID and check the Board and Rex before starting the burst again.

The CLI reads `portfolio`, `inbox`, `board`, `blocks`, `tickets`, `archived`, and `handoff` from a running engine when available. These commands also work through local engine helpers with the daemon stopped. Portfolio is global. For the other reads, select an effort with `-e NAME` or run inside its Rex session. Use `handoff --json` for a closed session. An explicit config path keeps the chosen file and state.

For `ask` and `done`, stay in the Rex block where the work originated. A queued `send` or `wait` timeout exits 124. After a disconnect, look at the target before sending again. The installed CLI runs `doctor` offline using `rex-effort-engine`. Use `-e NAME` for notes and project edits without a live Rex connection. Read back an edit after losing its reply. `note --clear N` uses the local engine helper. Use the same CLI for offline config, prompt edits, full profile listings, scorecards and project setup.

Check the target block before repeating a terminal or service action after a disconnect. A typed engine mutation can return an uncertain receipt even when Rex applied the effect.
| | |
|---|---|
| `rex-effort new NAME --repo PATH [--base REF \| --in-place] [--agent HARNESS] [--model M] [--effort-level L] [--kickoff FILE\|TEXT [--from BLOCK]]` | new session + config + Orchestrator (with `--kickoff`, its kickoff and source in its state before it starts), a Board only with `board_window` (serve is the engine; also Rex action "Effort: New Effort…", and the Mac app's + in the sidebar) |
| `rex-effort burst "task" [-p PROFILE] [--name N] --repo\|--dir … [--base REF] [--brief F] [--parent BLOCK] [--approved] [--check]` | new agent block from a profile, briefed and detached; its parent is the block that ran it (none for the orchestrator). `--check` starts nothing and prints its layout; `--approved` records the human's approval under the ask Checkout policy |
| `rex-effort profiles` | burst profiles, harnesses and finish modes (`--json` for the Mac app, as `settings`, `sweep`, `retire`) |
| `rex-effort handoff` / `note "…"` / `holds` | state after losing context / add a note / ports and holds (`hold [BLOCK] ITEM… [--wait]`, `release`, `port`, `service start NAME -- CMD`) |
| `rex-effort init` / `open` | adopt the current session / add a Board window (optional: a viewer while serve runs) |
| `rex-effort serve --install` | keep the engine running with the Mac app closed (a launchd agent); `doctor` says when nothing acts for an effort |
| `rex-effort detach` / `place` | detach the blocks this effort started into folders / place each back in its own window |
| `rex-effort blocks` / `capture` / `send` | list / read / type into blocks (`send` refuses over unsent typed text: `--queue`, `--force`) |
| `rex-effort wait BLOCK [--until idle\|done\|ask] [--timeout S]` | block until the block is idle, done or asks; exit 124 on timeout |
| `rex-effort key BLOCK KEY…` | press keys in a block (enter, esc, up, down, tab, y, n, …) to answer a dialog |
| `rex-effort burst --replace BLOCK --move-to CHECKOUT` | continue a burst in CHECKOUT, notify occupants in both checkouts, and keep the old work in place |
| `rex-effort queue defer BLOCK --after OTHER --preserve-work` | queue a running burst after OTHER, preserving its original checkout, branch, brief and report |
| `rex-effort burst --replace BLOCK ["next"]` | retire BLOCK and start its successor in the same checkout, briefed with its brief, the path of its report so far, branch and what is left; it keeps BLOCK's holds (`--holds ""` drops them, `--holds X` sets others) |
| `rex-effort burst … --brief -` | read the brief from stdin (empty stdin and no prompt: refused) |
| `rex-effort tickets [PARENT] [--json]` | the effort's tickets or PARENT's subtickets: status, PRs, and the burst on each |
| `rex-effort checkouts [--json]` | every checkout: branch, base, writer, helpers, uncommitted changes, PR, orphans; for a shared one each writer's area, files changed twice and outside an area |
| Terminal Board: `3`, then Enter on a checkout | open the same checkout actions as the desktop map |
| `rex-effort writer CHECKOUT BLOCK [--owns AREA]` | make BLOCK a writer there (in AREA, default all of it); writers it overlaps become helpers |
| `rex-effort changed [BLOCK] [--json]` | the paths a block changed (default: the calling block), and how rex-effort knows |
| `rex-effort pr [--draft] [--force] [--title T]` | in a burst's block: push the branch it was started on and open (or update) its PR on its recorded base, titled with its name or ticket; refused for a helper or the wrong branch |
| `rex-effort checks [--wait]` | in a burst's block: its PR's checks with failing jobs' log tails, then exactly what the engine judges left |
| `rex-effort proof post FILE\|URL [--pr N]` | post proof of the PR's head commit, from a checkout at that commit, in the format the proof check reads (`proof_marker` must be in it) |
| `rex-effort accept BLOCK [note]` / `reject BLOCK "what is missing"` | record the orchestrator's verdict on a block's work (`blocks` shows `ACC` / `REJ`); a rejection is sent to the block; accepting starts what was queued after it |
| `rex-effort burst "task" --after BLOCK` / `queue [cancel\|move\|start\|defer]` | queue a burst to start in BLOCK's checkout once BLOCK is accepted / list, reorder, cancel or start queued bursts, or defer a burst that has not started |
| `rex-effort fork NAME [--from CHECKOUT \| --base REF]` / `burst --fork[=FROM]` | a new worktree and branch from a known commit of a checkout (its parent) |
| `rex-effort checkpoint "what"` / `catch-up [CHECKOUT]` | commit your checkout as a safe point / merge what its base gained |
| `rex-effort merge-back NAME [--resolve fork\|parent]` / `abandon NAME` | merge a fork into its parent locally (never a PR) / remove its worktree, keep its branch |
| `rex-effort board` / `inbox` | plain-text board (what the user sees) / merge-ready PRs, asks, DONEs as JSON |
| `rex-effort retire [--yes]` | close idle agent blocks whose PRs are all merged/closed |
| `rex-effort retire BLOCK` | close exactly that block now and archive it (any but the orchestrator) |
| `rex-effort kickoff [--ack "goal; first action"]` | this effort's kickoff and its source; `--ack` replies to the source block |
| `rex-effort record PR [--recorder NAME]` | ask a recorder for proof of a PR (the Board's `R`) |
| `rex-effort recorded PR URL` / `record-blocked PR "why"` | a recorder's answer, recorded in the action log |
| `rex-effort reopen NAME` | an agent whose block or session is gone resumes its recorded conversation in a new block (name or any block ID it ran in) |
| `rex-effort archived` | the effort's closed blocks, newest first |
| `rex-effort archive [--yes]` | end the effort (alias `close`): final handoff, archive every block, kill the session (orchestrator: the human says so first) |
| `rex-effort scorecard [--week DATE] [--release VERSION] [--json]` | read the device’s weekly product and release aggregates, including burst work timing and observation coverage |
| `rex-effort doctor` | what is broken in this effort, each with its fix; exit 1 when something is (`--json`: `{"problems": [...]}`, exit 0). `--repair` restores a damaged state file's last good copy |
| `rex-effort sweep [--yes]` | retire, plus remove each merged PR's worktree and local branch, and each merged-back fork's, when nothing is lost (a pinned checkout stays, detached at the base), free the holds of blocks that are gone, and update the main checkouts this effort works in (never another effort's, never one with uncommitted changes) |
| `rex-effort portfolio` | working/blocked counts across all sessions (`--json`: every effort, live or not, then live sessions with no effort config, for the Mac app) |
| `rex-effort board --json` | the effort home as JSON for the Mac app: blocks (with parent, transcript), inbox, PRs, tickets |
| `rex-effort serve` | one long-lived Rex link for the Mac app (JSON lines on stdin / stdout, README); the app starts it, never run it by hand |

If cleanup loses its reply, run the command without `--yes` to preview the remaining resources. Check the original block in Rex before retrying an explicit `retire BLOCK` or `reopen`.

After a partial sweep, inspect the kept resources, then run a new preview before retrying. Sweep checks again for
checkout identity, active work, and changes to tracked, untracked, and ignored files before it removes anything.

`burst`, `send`, `retire`, `sweep --yes`, `archive --yes`, `note`, `new`, `done`, `ask`, `accept`, `reject` and `queue` record each action in the effort's action log
(`<state>/actions.jsonl`, with the time and your block): the Mac app shows each as a card on the tool call that ran it
(not yet `accept`, `reject` and `queue`).
In chat, **From** opens the recorded sender and **To** opens the recipient. Each link names the conversation and effort. Older incoming sends without a recorded sender show **Sender unknown**.
Nothing is printed for it, so filter, redirect or wrap their output as you like. Fields per action: the README's Action log.

Hotkeys: ⌥⌘A what needs me, ⌥⌘S Board (reopens it if closed; or `rex-effort open`). The Board window's label carries live counts: ⟳ working, ✋ blocked, ✉ needs you.


For a configured effort, the SDK-backed CLI uses the local engine for holds, checkout actions, service startup, port leases, harness switches, and terminal placement. After an unconfirmed hold or service request, check the Board or run `rex-effort holds` before retrying.


The CLI artifact build uses an explicit command inventory and built SDK. When testing an installed CLI, verify the help and the typed workflow against that artifact's `bin/rex-effort` and a separate engine socket.

For desktop packaging verification with a prebuilt engine, set `EFFORT_DESKTOP_ENGINE_ARTIFACT` to the directory containing its manifest. Set `EFFORT_DESKTOP_CLI_ARTIFACT` to include a separately built CLI under `Contents/Resources/cli`. Use the existing package verification and signed rehearsal procedures for the resulting bundle.
