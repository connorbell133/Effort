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

The dashboard nests bursts under whoever started them. The orchestrator receives their DONE and NEEDS YOU notices, and you can open a burst directly to inspect its work or reply.

### Go from conversation to the actual process

Effort reads Claude Code and Codex transcripts into a chat view, including tool activity and recorded output. The Session panel shows context usage, tokens, compactions, and native subagents where the harness records them. The Changes panel shows branch changes alongside uncommitted and untracked files.

For prompts that exist only in the terminal, open **Terminal** to see the block’s screen and send navigation keys. **Open in Rex** gives you the full terminal. Runnable shell snippets can start in a **new shell block in the agent’s directory**, so you can run a command beside the agent.

### Finish against checks

A burst saying DONE does not override its configured completion checks. If checks remain unmet, the engine can nudge an idle agent with what is missing and eventually surface a request for help.

PR merge readiness is configurable. The starter gates require a non-draft PR, passing checks, approval, and current proof. Recorder agents can capture proof for PRs when you configure that workflow. Effort opens the PR’s merge page; you perform the merge.

## How it works

![Effort connects desktop and browser clients to a local bridge and shared engine, which coordinates real Rex terminal blocks and coding harnesses](docs/assets/architecture.svg)

- **Rex** owns sessions, windows, and terminal blocks. A detached block keeps running without occupying a window.
- **Effort’s engine** tracks agents, signals, settings, and PR state. The app and terminal Board share it.
- **Your coding harnesses** run the agents and connect to their model providers using your existing authentication.
- **The Mac app’s bridge** serves the browser UI. Tailscale Serve makes it reachable by authorized devices on your tailnet.

An **effort** coordinates work in one Rex session. Its **orchestrator** is the main agent. A **burst** is a delegated agent block. A **folder** groups block labels; it is not a separate Rex resource.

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

This builds and launches the Electron app, rebuilding when source files change. In the sidebar, choose **New effort**, enter a name and the absolute path of your project checkout, and pick an installed harness and model.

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

**License:** a project-wide license has not been declared yet. Existing third-party notices remain applicable.
