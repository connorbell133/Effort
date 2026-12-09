<p align="center">
  <img src="docs/assets/effort-mark.svg" width="72" alt="Effort" />
</p>

<h1 align="center">Effort</h1>

<p align="center">
  <strong>Run parallel coding agents. See what needs you.</strong><br />
  Delegate work to Claude Code and Codex. Keep every agent within reach of its real terminal.<br />
  Follow the work from your Mac or a browser on your private network.
</p>

<p align="center">
  <a href="#quickstart">Quickstart</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#use-it-from-your-phone">Remote access</a> ·
  <a href="CONTRIBUTING.md">Contribute</a> ·
  <a href="docs/reference.md">Technical reference</a>
</p>

![Effort dashboard showing the orchestrator and an example pull request](docs/assets/effort-dashboard.png)

<p align="center"><sub>The Effort dashboard with sample project data.</sub></p>

Effort is a macOS app, CLI, and terminal Board for coordinating coding agents in [Rex](https://www.superlogical.com/rex). Give an orchestrator a project, delegate focused tasks into separate working directories, and review the questions, reports, and pull requests that come back.

Each agent runs in a Rex terminal block. Open its conversation, inspect its terminal, or take over in Rex. Tests, dev servers, and shells live alongside the agents.

> **Early development.** Run from source on macOS. Claude Code and Codex have integrated chat views; other harnesses have different levels of support.

Projects use an explicit host and canonical checkout root, so worktrees share ownership and repositories with the
same folder name stay separate. New efforts save their project root; existing live efforts derive it from the
orchestrator's checkout. Unknown ownership stays ungrouped.

Use the sidebar’s Team lead and Dashboard links to switch project pages. The Team Lead header’s adjacent copy icon copies the full Rex block ID (`block:<uuid>`), with no identifier shown in the header.
The project selector above Search shows one project's **Team lead**, **Dashboard**, **Efforts**, then **Bursts**,
without a project folder level. Switching projects opens the chosen lead; direct links, reload and Back keep the
selector in sync.
The chooser opens below the selector and includes Other sessions and Archived. Team lead opens one agent conversation; Efforts and
Bursts fold independently, even when empty. Effort titles open their orchestrators, with each effort's bursts inside
its own fold. Project Bursts contains only direct lead bursts and their descendants. **Mark all read** beside a
Bursts count clears unread completions for that group on this device, including bursts hidden by filters. This
includes completions detected from a printed `DONE:` marker, which stay read as the engine refreshes or records them.
Each **Completed** group starts collapsed and remembers its own disclosure setting across navigation and parent folds.
The lead's Dashboard keeps services and hand-started agents accessible. Tiny muted marks identify destinations: Bot for the lead, an outlined
parallelogram for real efforts, lightning for bursts and a terminal for plain sessions. Group labels have no glyph.
Burst rows also show their registered harness as a small muted mark before status, replacing secondary profile text
when known. The row tooltip and accessible name identify it; the chat's model picker keeps full harness/model detail.

The project sidebar can explicitly create or open a dedicated project lead through
`rex-effort -e EFFORT project-lead --host local --json`. It uses normal effort launch, records its own project ownership,
and never promotes an existing ordinary effort. Concurrent requests create one lead. An archived or stopped lead
returns an error instead of opening a dead conversation; remote lead launch is currently unsupported.
Codex leads start a persistent daemon thread and record its exact rollout against the new Rex block, so Team lead
opens the normal chat with structured sends and live responses. If the daemon is unavailable, Codex lead creation
fails before creating a session. New Codex orchestrators also use this lifecycle when the daemon is available.
An older live lead can recover its chat by recording its own verified thread and rollout through the existing
transcript recorder; never choose a rollout by checkout alone, restart the lead, or copy another block's metadata.

When asked to create a separate effort for a known project, the Team Lead uses the project checkout, host, and
applicable defaults. It asks only about a decision that blocks the start and creates the effort as soon as the goal
and first useful milestone are clear. It uses `rex-effort burst` for worker tasks in its current effort.

The lead labels the original human request separately from scope, milestones, acceptance evidence, and constraints
it adds. It quotes only available human wording, labels paraphrases and inferences, and includes its source host,
effort name, and full Rex block ID. After `rex-effort new CHILD --repo CHECKOUT --json` returns, the lead runs
`rex-effort -e CHILD config` with the returned child name and writes `briefs/team-lead-kickoff.md` beside the
resolved `state` file. It resolves the child's orchestrator from `rex-effort -e CHILD board --json` and
immediately sends the absolute path and source identity with
`rex-effort -e CHILD send CHILD_BLOCK_ID "…"`. The handoff is pending until the child replies with its goal and first
action. Launch and delivery are separate steps, so the child may start before the kickoff arrives.

The child reads a supplied absolute kickoff path first, then uses explicit kickoff text if supplied without a path.
With neither, it runs `rex-effort -e "SESSION_LABEL" config` before asking for an objective. Once the result has
`_path`, it checks for `briefs/team-lead-kickoff.md` beside the resolved `state` file. The child replies to the
identified source and preserves attribution in acknowledgments, worker briefs, and reports. Parent coordination
keeps its source attribution even when delivered with the user role. The child honors newer human steering and
work already under way. If a delegated kickoff is missing or unreadable, including while the config is being
created, the child requests it from the explicit source if available and waits for the handoff. A manually
created effort without a kickoff or objective waits for the human.

| Effort config | Purpose |
| --- | --- |
| `project` | Saved ownership `{ "host": "local", "root": "/absolute/repo" }`; default `null`. |
| `project_lead` | Engine-written dedicated lead project key; default `null`. Do not use to promote an ordinary effort. |

Project settings are durable user state in `~/.rex-effort/projects/<sha256-project-key>.json`
(or `$REX_EFFORT_HOME/projects/`), outside repositories. Identity is the original host and canonical root;
adding context folders or renaming the project keeps the key. Efforts launched from any member folder use
that project, as does its dedicated lead. Legacy live efforts use their actual orchestrator cwd, including
worktrees; an offline legacy effort without saved ownership remains unknown.

| Project setting | Default and purpose |
| --- | --- |
| `name` | Original root basename; display name shared by member efforts. |
| `folders` | `[{"path":"/original/root"}]`; one or more absolute context folders on the project host. Each supports optional `repo: "owner/repo"` and `prefixes: ["TEAM", "TEAM-123"]`. |
| `burst.profiles` | `{}`; reusable burst profile overrides, with the existing profile fields. Orchestrator and project-lead profiles are unsupported. |
| `burst.default` | Inherits the global/built-in burst default. |
| `linear_projects` | `[]`; relevant Linear project mappings, each `{ "id": "project-id", "name": "optional label" }`. No credentials. |
| `texts.project_context` (global/effort burst wording) | Formats shared project context with `{context}` in launches, burst briefs and handoffs. |

Read with `rex-effort -e EFFORT project-config --json`. Update atomically with:

```sh
rex-effort -e EFFORT project-config --update '{"name":"My project","burst.profiles.backend.model":"gpt-6.2-astra","linear_projects":"[{\"id\":\"linear-project-id\"}]"}' --json
```

The bridge exposes `projectConfig(effort, host?)` and `projectConfigUpdate(effort, changes, host?)`;
non-local hosts are rejected before any local effort lookup, while omitted host means local. Changes map dotted
keys to JSON/plain strings, or `null` to reset. Arrays replace as a whole. Existing non-global
`config set/patch/unset burst.profiles…` and `burst.default` also edit the project when ownership is known.
`--global` still edits personal defaults. Profile and setting sources explicitly report `project`.
Effort tickets, lifecycle, outcome checks, harness definitions and wording stay effort-owned.

In the Mac app, Settings → Setup applies across projects on this Mac. Settings → Agents → Global defaults
edits shared harness and profile defaults in `~/.rex-effort/burst.json`; This effort edits effort harness overrides.
For project profile overrides, select the project in the sidebar and open Dashboard → Burst profiles.
Project profiles choose from the available harnesses; project-local harness definitions are unsupported.
Value source indicators show inheritance; resetting a field removes its override and restores inheritance.

Precedence for project profiles/default: built-in, global, compatible legacy member overrides, explicit project
overrides. Legacy files remain untouched. Differing legacy values appear in `conflicts` as dotted keys and
member effort names; profile resolution/launch fails until those keys are explicitly set or reset on the project.
An edited/reset key retires its old legacy values from resolution, so resetting subsequently inherits global/built-in
values rather than reviving hidden effort overrides. Removing the project file restores the original legacy resolution.
Unfamiliar legacy profile fields remain available to the runtime and settings renderer; the project DTO/files accept only supported profile fields.
No migration runs on read; project files are written only on explicit updates.

Mapped Linear project IDs drive paginated project issue queries for the Board/CLI ticket list (cached for five minutes).
Issue team keys and exact ticket prefixes suggest zero or more `context_folders`; unmatched issues remain in the list.
Folder prefixes and mappings are also shared context in agent briefs and handoffs, never ticket ownership filters. Mappings are edited by ID; remote project discovery, synchronization and
remote project-lead launch are unsupported. Linear issue/state lookup and authentication continue through the existing
`LINEAR_API_KEY` mechanism; credentials never enter the project contract or project files.

## Dictation

Use the microphone in the composer or a form that supports dictation. Settings → Voice sets the transcription model
for all efforts on the Mac hosting Effort.

| Global setting in `~/.rex-effort/burst.json` | Purpose |
| --- | --- |
| `dictation_model` | `"whisper"` (default) runs Whisper small.en through transcribe.cpp. `"ollama/<name>:<tag>"` uses a locally installed Ollama model with audio input. |

The default model can be downloaded explicitly through the microphone button and works offline once installed.
For Ollama, run version 0.40 or later on `127.0.0.1:11434`. **Refresh models** checks installed models for audio input.
Effort sends audio to the chosen local model, and reports when that model or its server is unavailable. Use Settings → Voice
to switch back to Whisper. Ollama model downloads are managed separately in Ollama.

## Setup on this Mac

Settings → Setup checks Rex installation and connection, GitHub CLI authentication, and the global default profile's
standard harness and Effort commands. The compact checklist above sidebar Settings opens this page before an effort
exists. Completed rows use the same green circle check as completed bursts and show proof: tool versions, verified
identity checks or a live connection. Incomplete required Rex/GitHub rows are red; optional harness/plugin and Linear
rows are yellow until verified. **Check again** retries status checks; failed or unknown checks stay visible. Custom harness wrappers require
manual verification in Agents. Checks never log in, install plugins, run agents or restart services. GitHub authentication
does not establish permissions for every repository.

Setup rows have a compact terminal action. The sidebar shows only failing or unverified checks; Settings shows all
checks and their proof. Setup guide progress keeps the last successful result unchanged during refresh or a failed request, without refresh
or stale notices. Initial checks show unknown progress until a snapshot arrives. New results update the checks;
required connection invalidation still removes verified connection health immediately. Full Settings keeps its
loading, stale and failed-check indications alongside retained proof. A small Setup guide progress card opens a checklist narrower than the sidebar. Unconfigured
optional integrations stay in Settings. **Dismiss** hides an optional issue reminder on this device and removes it
from the guide workload and warning indicator; it does not verify or configure anything. Required checks cannot be dismissed. Hidden rows
keep their status and proof in Settings → Setup, where **Show reminder** restores them. Dismissal survives rechecks
and reloads and applies to the specific target (for example Claude authentication, not Codex authentication). In the native macOS app the action
opens a private `.command` file in the system terminal, displays the command and waits for Enter before running it.
No effort or working Rex server is needed to open it. Browser/mobile offers **Copy setup command** instead; native
terminal launch is restricted to the trusted desktop main frame. Commands cover installation, sign-in, connecting
Rex, installing/enabling the Effort plugin or linking the Codex skill, and opening Linear's key settings. Actual Linear
keys are entered only in the existing password form, never the terminal. Recheck after finishing a setup action.

Linear is optional. In the native macOS app, enter a **Linear API key** and choose **Save key**. A bounded read-only
identity query must pass before replacement. Keys are stored in macOS Keychain, scoped to the canonical global
Effort home (`REX_EFFORT_HOME`), never in settings JSON. Saved keys take precedence over `LINEAR_API_KEY` for
both CLI and engine; **Remove saved key** reveals any inherited environment fallback and does not revoke the remote
key. The input never displays a stored key and clears on submission. Failed validation preserves the saved key;
an unverified storage operation is reported as indeterminate. Unlock/allow Keychain access and use **Check again**
after a denied check; background refreshes do not repeatedly retry denied access.

Browser/mobile exposes status only; enter keys in the native desktop app. Other platforms keep environment-only
Linear support. The active engine refreshes after save/remove; disconnected or older engines show refresh pending
until reconnection (an older engine needs updating). No key is passed to the engine or placed in child environments.
To reproduce native storage verification with isolated synthetic credentials, run
`node mac-app/scripts/check-linear-keychain.ts` on macOS; this never changes the default/search-list keychains.

## Why Effort

| When you need to… | Effort gives you… |
| --- | --- |
| Split a project into parallel tasks | **Bursts:** agent blocks with a profile, task brief, working directory, and recorded parent. |
| Keep edits apart | **Git worktrees** for code tasks, with a one-writer rule for existing checkouts. |
| Find the work waiting on you | **An Inbox** for agent questions, completion reports, and PRs that meet your merge gates. |
| See what an agent is actually doing | **Chat and the underlying terminal:** screen capture, terminal keys, and Open in Rex. |
| Decide what “done” means | **Completion checks** for reports, PRs, passing CI, proof, and your own commands. |
| Continue after a context reset | **Handoffs and notes** covering blocks, branches, reports, and open PRs. |
| Check in away from your desk | **The browser UI over Tailscale**, using the same running effort on your host. |

### Delegate with enough context to finish

A **profile** chooses the harness, model, reasoning effort, prompt, skills, and finish mode. A **burst** starts one task using that profile. Code tasks can get a new branch and worktree; reading and research can run in an existing directory.

The dashboard shows completion reports under **Unread reports**. The notification panel's default **Inbox** shows both read and unread **Active** notifications. Each notification has a separate action footer: the outlined **Mark read** / **Mark unread** button changes read status only; **Archive** / **Restore** independently hides or restores that event in Active. Read status and **View report** stay in the metadata row, separate from these buttons. Compact filters select read status (**All / Unread / Read**), archive status (**Active / Archived / All**) and type (**All types / Completion / Question / Merge**). The Inbox tab count includes all nonarchived notifications, independently of the selected filters. **View report** opens a linked report in its owning block’s File tab; text-only reports offer **Open conversation**. Viewing either marks the completion read without archiving it. Opening Inbox or changing filters marks nothing read. Read and archive preferences persist on that device independently; existing visits never migrate to archives. Completion read state retains the per-block visit semantics used by the sidebar’s unread counts, including unread archived notifications. Questions and merge decisions remain actionable until resolved, even when their notifications are read or archived. Archives identify the exact event (completion time, question signal/activity time or PR head/update time, plus notification content and effort/host); a new event or revision appears active. Older notifications without a reliable generation remain visible with Archive unavailable. A missing block identity disables completion read controls but does not hide the report. Archived notifications are separate from archived Rex blocks/efforts and never delete reports. Retained bursts and unmet finish checks alone do not mean Working or Needs you.

The dashboard nests bursts under whoever started them. The orchestrator receives their DONE and NEEDS YOU notices, and you can open a burst directly to inspect its work or reply.

### Go from conversation to the actual process

Effort reads Claude Code and Codex transcripts into a chat view, including tool activity and recorded output. The Session panel shows context usage, tokens, compactions, and native subagents where the harness records them. The Changes panel shows branch changes alongside uncommitted and untracked files.

On this Mac, switch a live conversation between **Chat** and **Terminal** to use the existing local Rex block. The full Rex grid fits beside open panels. Selecting Terminal focuses the fitted block for typing or pasting. Returning to a saved Terminal view keeps focus on your current control until you enter the terminal. Shift+Tab returns to the view controls. Reconnect restores the current screen after a disconnect. Browser and remote views retain screen capture and navigation keys. **Open in Rex** selects the block in a connected Rex app and requires Remote Control. Runnable shell snippets can start in a **new shell block in the agent’s directory**, so you can run a command beside the agent.

Open a linked HTML file in chat to interact with it in the File panel. For an HTML code block, select **Preview HTML**. Self-contained artifacts can run inline JavaScript and offer downloads.

### Finish against checks

A burst saying DONE does not override its configured completion checks. If checks remain unmet, the engine can nudge an idle agent with what is missing and eventually surface a request for help.

In the Mac app, burst PR numbers and their indicators are green when ready to merge, orange while CI is queued or running, red for failed CI or requested changes, and purple once merged. Closed PRs and open PRs with unconfirmed readiness use a neutral color, including drafts without a CI or review signal. The tooltip gives the status in words.

PR merge readiness is configurable. The starter gates require a non-draft PR, passing checks, approval, and current proof. Recorder agents can capture proof for PRs when you configure that workflow. Effort opens the PR’s merge page; you perform the merge.

## How it works

![Effort connects desktop and browser clients to a local bridge and shared engine, which coordinates real Rex terminal blocks and coding harnesses](docs/assets/architecture.svg)

- **Rex** owns sessions, windows, and terminal blocks. A detached block keeps running without occupying a window.
- **Effort’s engine** tracks agents, signals, settings, and PR state. The app and terminal Board share it.
- **Your coding harnesses** run the agents and connect to their model providers using your existing authentication.
- **The Mac app’s bridge** serves the browser UI. Tailscale Serve makes it reachable by authorized devices on your tailnet.

An **effort** coordinates work in one Rex session. Its **orchestrator** is the main agent. A **burst** is a delegated agent block. A **folder** groups block labels; it is not a separate Rex resource.

The default orchestrator assigns substantive implementation, investigation, reviews and fixes to real `rex-effort burst`
blocks in that session. It briefs workers, coordinates dependencies, monitors progress, checks reports and verification
evidence, integrates accepted results and handles decisions. Routine status reads, instructions and notes stay simple.
Blocked work is recovered, reassigned or reported; the orchestrator does not silently take over the worker's task.
A DONE notice still needs its evidence assessed, and substantive review or integration fixes go back to bursts.
The human owns PR merges. This role is prompt guidance, not runtime tool enforcement.

## Quickstart

### 1. Prepare your Mac

Install and open [Rex](https://www.superlogical.com/rex), then have these available in your shell:

- **Node.js 24** and **pnpm**.
- **Git**, plus a local checkout of the repository you want agents to work on.
- **Claude Code or Codex**, installed and signed in on this Mac.
- **GitHub CLI (`gh`)**, signed in, for PR status and review workflows.

Check the tools before continuing:

```sh
node --version
pnpm --version
command -v rex
git --version
gh auth status

# Check the harness you plan to use:
claude --version
# or: codex --version
```

Use Node 24 for the source CLI. Make sure your selected harness can start and authenticate on its own before launching it through Effort.

### 2. Install from source

```sh
git clone https://github.com/connorbell133/Effort.git
cd Effort

pnpm --dir mac-app install --frozen-lockfile
export PATH="$PWD/bin:$PATH"

rex-effort settings --problems
```

The PATH change applies to this shell. For future terminals, add the checkout’s **absolute `bin` directory** to your shell configuration. Keep the checkout in a stable location.

Resolve missing commands, prompts, or skills reported by Settings. Built-in defaults live in `starter/burst.json`; personal overrides live in `~/.rex-effort/burst.json`.

Orchestrator guidance is composed into new-effort prompts, harness-switch prompts and regenerated handoffs (including
resume after compaction). Existing saved handoffs gain current guidance when regenerated with `rex-effort handoff`.
Configure these globally under `texts` in `~/.rex-effort/burst.json`, or per effort under `burst.texts`:

| Setting | Purpose |
| --- | --- |
| `texts.project_lead` | Dedicated project lead role; placeholders `{project}`, `{checkout}`. |
| `texts.orchestrator` | Shared delegation, coordination, evidence acceptance and blocked-worker guidance. |
| `texts.new_orchestrator` | New-effort context; placeholders `{session}`, `{checkout}`, `{skills}`. |
| `texts.switch_orchestrator` | Switch context; placeholders `{session}`, `{checkout}`, `{handoff}`, `{skills}`. |

The shared role is appended to both context texts, so existing context overrides still receive it. Overrides stay in the
user's files; built-in defaults are read underneath them on every run.

For Claude Code chat history and orchestrator skills, install the plugin **before starting the effort**. Run these commands inside Claude Code, using the absolute path of this checkout:

```text
/plugin marketplace add /absolute/path/to/Effort
/plugin install re@rex-effort
```

The plugin records Claude sessions through a SessionStart hook. When a live agent or orchestrator has no recorded chat history, the Mac app shows its Rex terminal. You can send messages from the same composer and watch the reply in the terminal.

> The starter Claude and Codex harnesses run with permission bypass enabled; the Codex starter also uses full filesystem access. Inspect the harness configuration before starting an agent, and adjust it for the permissions you want.

### 3. Open Effort and create your first effort

From the same shell:

```sh
pnpm --dir mac-app live
```

This builds and launches the Electron app, rebuilding when source files change. The default page (`/`) is a compact **project picker** from the real portfolio. Search projects by name, host or checkout path; selecting one opens its dedicated team lead conversation. Opening home never selects the last project or starts a lead. Sessions without known project ownership remain available under **Other sessions**. The explicit **New effort +** action and the sidebar **+** open `/new`, including on mobile: enter a name and an absolute checkout path, then pick an installed harness and model. Both pages stay open as activity changes; direct effort and chat links still open the selected work.

**Checkpoint:** the effort dashboard opens, the orchestrator appears, and **Engine** shows **Running**. If the page says **Sample data**, it is showing fixtures rather than your live session.

You can also create an effort from a second terminal with the same PATH:

```sh
rex-effort new demo --repo /absolute/path/to/your-project --agent claude
# Use --agent codex for a Codex orchestrator.
```

### 4. Delegate one focused task

Choose **Burst** on the dashboard. Select a profile, enter a task, and use **Repo** to create a worktree for code changes or **Directory** for work in an existing folder.

For a CLI example, preview a task before starting it:

```sh
rex-effort -e demo burst "Review the README and write a report of setup gaps" \
  --repo /absolute/path/to/your-project \
  --agent claude --until report --check
```

`--check` validates the planned harness, model, and skills without launching. Remove it to start the burst. A worktree starts from the checkout’s current HEAD unless you supply `--base`; use the intended base branch for implementation work.

**Checkpoint:** the burst appears in Blocks. Open its chat, inspect Session or Changes, and use Terminal or Open in Rex when you need the underlying process. Its completion report or question returns to the Inbox.

### Use orchestrator skills

With the Claude plugin installed, invoke `/re:effort-burst`, `/re:effort-status`, or `/re:effort-handoff` as needed.

For Codex, link the skills from a persistent checkout into `~/.agents/skills`; the exact commands and harness requirements are in the [technical reference](docs/reference.md#use).

## Use it from your phone

Run Effort on an always-on Mac and connect your devices to the same tailnet. With `pnpm --dir mac-app live` running on the host, expose its local bridge using [Tailscale Serve](https://tailscale.com/docs/reference/tailscale-cli/serve):

```sh
tailscale serve --bg --https=8445 http://127.0.0.1:5199
tailscale serve status
```

Open the HTTPS URL Tailscale reports from an authorized device. You can read chats, reply to agents, start bursts, review changes, and inspect terminal output through that UI. Add the page to your phone’s Home Screen for a standalone window.

The browser bridge currently runs in the Electron app. Keep the host awake and the app running for browser access. To keep the **engine** nudging agents and collecting status after the app quits, install its optional login service:

```sh
rex-effort serve --install
```

That service keeps the engine running; it does not replace the app’s HTTP bridge.

**Keep access private.** The bridge has host/origin checks but no separate app login. Tailnet access rules control who can reach it, and reachable clients can issue commands on the host. Private hosting keeps the runtime and files on your machine; prompts and code sent to Claude or GPT still go to the selected provider.

The documented Effort host setup is macOS. Rex supports remote servers, but a general headless Linux Effort deployment is not established by this setup.

## Harness and model support

| Harness | Current integration |
| --- | --- |
| **Claude Code** | Chat history through its session hook, model controls, terminal access, and profile skills delivered as a plugin. |
| **Codex** | Chat history, session details, and daemon-backed messaging when its app-server is available; terminal fallback otherwise. |
| **OpenCode** | Starter harness and terminal access. Integrated transcript chat is not implemented; model and effort come from OpenCode’s configuration. |
| **Custom commands** | Configurable CLI launches. Rich chat, model controls, and skill delivery depend on a supported harness adapter. |

Choose models your harness supports and your account can use. Effort is extensible through harnesses and profiles; it does not provide a universal model endpoint. Switching between harness kinds starts a fresh context with a handoff, while retaining recorded history.

## Where it fits

Effort suits developers who want to coordinate agents as real terminal processes and keep their own completion rules, prompts, and operating environment.

Compared with an ordinary ChatGPT conversation, it adds an explicit project workflow: agent blocks, working directories, delegation, signals, and PR gates. Codex itself also offers terminal and multi-agent workflows; Effort brings Codex and Claude Code into a shared Rex effort.

[T3 Code](https://t3.codes/docs) also supports delegation, worktrees, integrated terminals, and remote access. Effort’s focus is its **Rex block workflow**: inspect and control the actual agent terminal, keep services beside agents, and coordinate completion through checks, nudges, and an Inbox. Choose it when that workflow fits how you want to run your agents.

## Contributing

Start with [CONTRIBUTING.md](CONTRIBUTING.md) for the development loop, code map, test commands, and what to include in a pull request.

Useful contributions include reproducible setup fixes, harness compatibility, accessibility and mobile improvements, and regression tests for coordination logic. For behavior changes, update the documentation and agent conventions alongside the code.

## Reference and acknowledgments

- [Full technical reference](docs/reference.md): CLI commands, settings, signals, recorders, and runtime details.
- [Repository guidance](https://github.com/connorbell133/Effort/blob/main/AGENTS.md).
- [Rex](https://www.superlogical.com/rex) provides the terminal and process infrastructure.
- Parts of the interface are adapted from T3 Code. Retain the [bundled T3 Code license notice](https://github.com/connorbell133/Effort/blob/main/mac-app/src/renderer/src/components/ui/LICENSE-t3code).

Effort's own code and documentation are licensed under the [MIT License](LICENSE). Third-party material remains subject to its accompanying license notices.
