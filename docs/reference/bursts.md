# Bursts

Profiles and burst config, harness switches, finishing and its checks, kickoffs, and accept, reject and queued bursts. [Reference index](README.md)

## Contents

- Burst config
- Switch an agent harness
- Finishing
- Finish against checks
- Accept, reject and queued bursts
- Kickoff

## Burst config

`~/.rex-effort/burst.json` is global and holds only what you changed: it starts empty, and everything else comes
from the built-in starter, so a better built-in default is never hidden by a stale copy. An effort overrides any part of it under
its config's `burst` key (only the differences; the rest is read from global each run). The built-in starter stays
underneath the global file, so new built-in harnesses, keys and finish modes still arrive; a profile can't be deleted
that way, only overridden. Change one key from the orchestrator with `rex-effort config set burst.profiles.ui.model
opus` (`config unset KEY`, which also drops the objects it leaves empty; `--global` edits `burst.json` itself; there the
`burst.` prefix is optional), from the Board with `c`, or in the Mac app's Settings → Agents (harnesses and profiles, each
value marked with where it comes from, edited for every effort or this one). A harness there shows ready only when its
command is on PATH and its `--version` answers within 5 seconds (a quarantined binary or a stale shim sits on PATH and never
starts). Each harness there has a Kind dropdown
(Claude Code, Codex, opencode); changing it writes only `kind`. Add harness starts from a kind, which fills in the
built-in harness of that kind's command, flags and dialogs for you to edit, or from a copy of one you have.

In global Profiles or the Project dashboard’s Burst profiles, choose a harness and pick a model from its kind’s catalog.
Save applies the choice to future bursts at the selected scope. Harness default omits the model override at launch.
The editor saves a harness change and its model together with `config patch KEY OBJECT`, which updates just those fields.
Reset removes a field from the selected scope and restores its inherited value. A warning names any model the CLI would substitute.

While it starts, `burst` answers the harness's known startup dialogs (`dialogs`) and fails, removing a worktree it
made, if the agent exits within a few seconds; it prints the last lines the agent's screen showed and the command to
run by hand. When git itself cannot make the worktree, the branch it made for it is removed, so the same name can be
tried again; a branch that was there before is never touched. Both Claude harnesses choose "Yes, I trust this folder" in Claude's folder-trust picker, and Codex
"Trust and continue" in its own, so a `--dir` burst into a new folder starts working: you chose that folder when you
started it. A dialog's key goes only once the cursor is seen on the row it names, whichever row the harness
highlights first; a picker Effort can't read that way, or one no dialog names (a harness that reworded its choice),
is left for you as an ask, and nudges leave the block alone.
Once started, a burst whose harness stops on an error is an ask too (`texts.harness_failed`): Rex's `error` state, or
the error its last turn ended on in the harness's own record (a Codex rollout's `error` event or failed turn, a Claude
Code API error message), until a later turn starts. It is not nudged, since typing the finish line again into a harness
that cannot run a turn only hides the error. OpenCode keeps no record Effort reads, so its errors show only on its screen.

| key | meaning |
| --- | --- |
| `agents` | harness name → `cmd`, option fragments `model`, `effort`, `plugin`, `skills`, `tools`, each with its `{placeholder}` (any other key is your own flag, added when the profile sets that key, e.g. `"chrome": "--chrome"` with the profile's `"chrome": true`; a fragment set to `""` is off), `prompt`, how the first message is passed (Claude: `-- {prompt}`), `continue`, the flags that resume a recorded conversation instead (`reopen`; starter Claude: `--resume {conversation}`; Codex uses its `resume` line), `dialogs`, `{screen text: key}` answered once at start: when the text is a row of a picker on screen, the cursor is first moved onto that row and seen there, then the key is pressed, so the text names the choice to make, never the question (a harness can highlight "No" first: Claude Code 2.1.346 highlights "No, exit"); a picker that does not offer the text as a row, or whose highlighted row cannot be read, is left for you, as an ask (`texts.startup_question`) in Needs you (starter: Claude's folder trust "Yes, I trust this folder", claude-lean's external CLAUDE.md imports "Yes, allow external imports", Codex's "Trust and continue", shown in a git folder Codex has not trusted), `models`, a regex of its kind's model names, and `default_model`: a profile model that is another kind's (it matches another harness's `models`, not this one's, as `sonnet` with `--agent codex`) is never passed; the harness runs its `default_model`, or the CLI's own default without one, and `burst` and Settings say so (a name no kind claims, a proxy's or a gateway's, is passed as it is). Starter: Claude's names on `claude` and `claude-lean`, `gpt-`, `o<n>` and `codex` on `codex`, no `default_model` (Codex's own config picks). And `kind`, which agent CLI it is: `claude`, `codex` or `opencode` (the block's sidebar mark, slash commands and model picker follow it; without one they are guessed from the running process). Starter: `claude` (your normal setup, bypass on), `claude-lean` (no user settings, plugins, hooks or MCP servers; only what the profile's skills and `tools` give it), `codex` (`--dangerously-bypass-approvals-and-sandbox`, `--model`, effort as `-c model_reasoning_effort=`; and `thread`, the `thread/start` settings a burst starts its thread with in Codex's app-server daemon, starter `approvalPolicy: never`, `sandbox: danger-full-access`, with `resume`, the line the block then runs, `codex resume {thread}`; without both, or with the daemon down, `cmd` and the flags as before; and `hooks`, the flags that give a block rex-effort's edit hooks from `hooks/<kind>.json`, `{hooks}` being those hooks as one TOML value, starter `-c hooks={hooks}`; `{hooks}` also carries Codex's `hooks.state` entries that trust exactly these hooks, so Codex runs them with no "Hooks need review" prompt and your own hooks keep the review they had: they go on a launch on `cmd`, and into the `thread/start` config for a thread in the daemon, never on the `resume` line, where a `-c` would take the TUI out of the daemon; tested with Codex CLI 0.175, `""` turns them off) and `opencode` (`--auto`, the first message as `--prompt`; its TUI takes no model or effort flag, so those come from opencode's own config; a profile that sets them anyway is a problem in `rex-effort settings` and Settings, and `burst` warns that they are ignored). Codex and opencode get the profile's skills listed in the first message |
| `finish` | finish mode → the brief's finish paragraph (`{report}`, `{done}` the printed fallback marker). The starter's tell the agent to run `rex-effort done`. Starter: `report`, `pr`, `green` (PR with passing checks), `standing` (no finish line). Add your own and name it in `until` |
| `checks` | finish mode → what the Board verifies before it believes the block finished: `report` (file written), `pr` (it owns a PR), `green` (the PR's checks pass; no checks counts as passing), `proof` (a proof comment whose commit has no changes since). A mode without checks is finished when the block says DONE |
| `check_commands` | your own checks: name → shell command, met when it exits 0 (within 20 seconds; the answer is kept for 30). When it fails, its last line of output is what the agent is told is left. It runs in the block's directory with `REX_EFFORT_BLOCK`, `REX_EFFORT_DIR`, `REX_EFFORT_REPORT` and `REX_EFFORT_PR` (the PR number, or empty). Name one in a finish mode's `checks`, or in an effort's `merge_ready` |
| `nudges` | check name → what the Board tells an idle burst whose check is unmet (`{report}`, `{done}`, `{name}`, `{n}` the PR number). A check without one gets "make the `<check>` check pass" |
| `conventions` | the file (a bare name is in `~/.rex-effort/prompts`) appended to every brief: who the agent is, how to ask, the finish paragraph, the PR rules. Placeholders `{name}`, `{session}`, `{ask}`, `{finish}`, `{pr}` (`texts.pr_conventions`; in a checkout with no GitHub origin the line holding `{pr}` is left out). `burst` adds the shared-checkout rule and other blocks' holds after it |
| `texts` | every sentence rex-effort itself writes to an agent: `nudge` (the wrapper, `{left}` and `{next}`), `next` (for a check without a nudge), `left` (what is left per check: `report`, `pr`, `green`, `proof`, `custom`, `unknown`), `finish_commands` (what `pr`, `checks`, `done`, `ask` and `proof post` say: `pr_body`, the refusals, `pr_opened` / `pr_updated`, `checks_waiting`, `done_left`, `left_summary`, `nothing_left`, `recorded`, `proof_posted`, and for a checkout with no GitHub origin `no_remote` and `pr_no_remote`; Finishing), `finish_no_remote` (the brief's finish line in a checkout with no GitHub origin, `{report}`), `pr_conventions` (the conventions' PR rules, `{name}`), the switch handoffs `switch_agent` (role, name, session, checkout, brief, report, branch, PRs) and `switch_orchestrator` (session, checkout, handoff, skills), the first message's `skills_loaded`, `skills_listed`, `where`, `read`, the brief's `shared` and `held` lines, `runtime` (how an agent gets a port, a service and a hold), the bootstrap lines `bootstrap_copied` (`{source}`, `{files}`), `bootstrap_passed` and `bootstrap_failed` (`{setup}`, `{code}`, `{tail}`), `follows` (a queued burst's brief: `{after}`, `{checkout}`, `{branch}`, `{report}`), `rejected` (what `rex-effort reject` types into the block: `{name}`, `{missing}`), `notice_done` / `notice_ask` (how the Board types a DONE / NEEDS YOU line into the orchestrator: `{name}`, `{what}`), `harness_failed` (the ask a burst gets when its harness stopped on an error: `{name}`, `{error}`), `startup_question` (the ask a burst gets when its harness stopped at a startup dialog Effort would not answer: `{name}`, `{why}`), `replace_brief` (the brief of a `burst --replace`: `{old}`, `{brief}`, `{report}`, `{branch}`, `{checkout}`, `{prs}`, `{left}`), `readonly_changed` (why `done` refuses a read-only block: `{name}`, `{profile}`, `{checkout}`, `{paths}`), the checkout commands' `fork_checkpoint_request`, `fork_helper_note`, `fork_brief`, `fork_left_out`, `merged_back`, `merge_back_resolve`, `merge_back_resolve_here`, `merge_back_commit`, `checkpoint_commit` and `abandon_commit` (Checkouts), the Checkout policy's `checkout_policy`, `checkout_policy_rules`, `checkout_main`, `checkout_cap`, `checkout_refused`, `checkout_taken`, `checkout_taken_by` and `checkout_taken_what` (`worktree`, `branch`) (a name whose branch or worktree exists: `{name}`, `{what}`, `{owner}`, `{burst}`, `{checkout}`, `{branch}`, `{main}`), `checkout_reasons`, `checkout_refused_app` and `checkout_reasons_app` (the same refusals in the app's words, naming its controls), `checkout_writer`, `checkout_overlap`, `checkout_own`, `checkout_layout` and `effort_checkout`, a new effort's `new_orchestrator_kickoff` (`{kickoff}`, `{source}`, `{session}`) and `kickoff_ack` (`{effort}`, `{session}`, `{text}`), the recorder's `record_via_orchestrator` (`{pr}`, `{repo}`, `{n}`, `{recorder}`, `{worktree}`, `{head}`) and `record_retake` (`{since}`, `{head}`), for shared checkouts the guard's `guard_helper_commit`, `guard_outside`, `guard_stash`, `guard_reset`, `guard_moved`, `guard_switch` and `edit_outside` (`{name}`, `{checkout}`, `{owns}`, `{others}`, `{paths}`, `{ref}`, `{was}`, `{now}`, `{path}`, `{owner}`; copied into the guard when it is written), and `collision` and `outside` (to the orchestrator and the blocks concerned) and `notice_guard` (`{name}`, `{text}`) |
| `worktrees` | the folder `--repo` makes worktrees in, default `~/worktrees` |
| `fork_checkpoint_seconds` | how long `fork` (and `burst --fork`) waits for a working writer's checkpoint before it forks from the parent's last commit, default `90` |
| `checkout_policy` | where bursts and a new effort's orchestrator work: `mode` (`automatic`, `ask`, `manual`), `max_checkouts`, `protected`, `pinned`. Starter: automatic, no cap, the main checkout protected, nothing pinned. See [Checkout policy](checkouts.md#checkout-policy) |
| `standing` | `{"session", "dir"}`: the session a burst lands in outside an effort's session, and the folder it starts in. Default `Burst`, `~` |
| `collapse_in_rex` | default `true`: when Effort creates a Rex session (a new effort's lead, the standing session, or a lead or burst reopened after its session is gone), it asks each connected Rex app to collapse that session to its header line in the sidebar. Rex has no hidden sessions, so this is how Effort keeps its terminals out of the way; the Terminal tab and Open in Rex still reach them. An app that refuses or is not running leaves the session expanded. `false` leaves new sessions as Rex shows them |
| `skill_paths` | folders searched for a skill named without a path, after `.agents/skills` (checkout, then `~/.agents/skills`) and `~/.rex-effort/skills`, before the harness's own folders. A folder here does not make a skill usable by a harness that does not read it. Starter: `~/.claude/skills` |
| `bridgeNames` | names besides localhost and `*.ts.net` this host's bridge answers at (`["effort.example.com", "*.pods.example.com"]`), only while it has a bridge password ([Remote hosts](config.md#remote-hosts)). Global only. Starter: none |
| `hosts` | connections to other hosts, name → bridge URL (`{"studio": "https://studio.example.ts.net:8445"}`): their efforts join the app's sidebar ([Remote hosts](config.md#remote-hosts)). Global only. Starter: none |
| `model_favorites` | the Mac app's model favourites, `"kind/model id"` (`["claude/opus"]`): starred in the model picker, shown first there and in the new-effort dialog. Starter: none |
| `profiles` | name → `agent`, `model` (`""` is the harness default, over a model a lower layer sets; it is never passed as a flag), `effort`, `prompt` (a file name in `~/.rex-effort/prompts`, else the built-in one; a new value that is a path is refused, and one saved before that rule still loads but its Settings row says so), `skills` (no repeats), `plugin`, `tools`, `until`, `place`, `dir` (the folder it runs in when the burst names none: absolute or under `~/`, made if missing), `shared`, `proof` (adds the proof check and makes current proof a merge gate), `readonly` (`done` is refused while it has changed its checkout). Starter: `ui`, `backend`, `researcher`, `recorder` (standing, lean, in `~/.rex-effort/proofs`). No starter profile names a skill or requires proof: how you prove a change is yours to add, as `skills` and `proof` on `ui` and `skills` on `recorder`. A new profile or harness name is letters, digits, `-` and `_`, 64 characters at most, differs from every existing one by more than case (`UI` beside `ui` is refused), and a project profile can't be `orchestrator` or `project_lead`; the engine refuses any other on every write, and Settings says why at the name field (shared/configRules.ts) |
| `default` | the profile used without `-p` |

A profile is harness-neutral: change `agent` and `model` and the rest still applies.

- `prompt`: a markdown file that opens the first message (`{request}`, `{done}` and `{blocked}` in it are the
  effort's recorder markers); a bare name is in `~/.rex-effort/prompts`, else the
  starter's file of that name.
- `skills`: folders with a `SKILL.md`, wherever they live. A bare name is looked up, in order, in the checkout's
  `.agents/skills` (the folder and each one above it up to the git top; for a new worktree, the repo it is made
  from), `~/.agents/skills` (where `npx skills` installs), `~/.rex-effort/skills` (skills that only make sense in
  Rex), `skill_paths`, then the harness's own folders; the first folder that has it is the skill, and other folders
  with the same name are reported, never swapped in. `~/…` or `/…` is that folder; `./…` is inside the checkout. A
  name found nowhere stops the burst. An effort's override replaces the list. A skill is its real path: two links to
  one folder are one skill; two different folders with one name in one run stop the burst. Profiles are app-wide, so
  `rex-effort settings` (and Settings in the app) judge them with no checkout: only `~/.agents/skills`,
  `~/.rex-effort/skills`, `skill_paths` and the harness's user folders count, wherever the CLI runs. The same goes
  for standalone `burst --check` with no `--repo`, `--dir` or profile `dir`. A checkout's own `.agents/skills` is looked at
  when a burst starts in it. The Mac burst dialog checks skills and resolves relative paths from the selected
  effort’s orchestrator checkout. With both location fields blank, it uses the profile directory, runs in the
  checkout for a directory profile, or creates a worktree from the checkout’s HEAD. If the orchestrator has no
  usable location, enter an absolute Repo or Directory.

  Finding a skill is not the same as the harness being able to use it. A harness with a `skills` fragment (Claude)
  is handed them: a folder of links made per burst (`<state>/skills/NAME`), loaded as a plugin; they show up as
  `burst:<skill>`. Any other harness must find that same folder by itself, so `burst` and `switch` check where it
  looks: Codex reads `.agents/skills` from the checkout up to the git top, `~/.agents/skills`, `/etc/codex/skills`
  and the deprecated `.codex/skills` and `~/.codex/skills` (`$CODEX_HOME`), listing every folder (a link under any
  name counts); OpenCode reads `.opencode/skills`, `~/.config/opencode/skills`, `.agents/skills`, `~/.agents/skills`,
  `.claude/skills` and `~/.claude/skills` (project folders from the checkout up to `/`), and loads one skill per name,
  the nearest, so a different folder with that name there shadows yours. A skill the harness would not find stops the
  burst with the skill, the harness and the choices (`ln -s` it into `~/.agents/skills`, `--without-skill`, or a
  Claude harness); rex-effort never links, copies or installs it for you, and a path in the first message is not
  taken as proof. A harness with no `kind` cannot be checked, so a skill on it is refused. Those harnesses still get
  the skills' names, descriptions and `SKILL.md` paths in their first message. The normal `claude` harness also loads
  your `~/.claude/skills`; `claude-lean` loads only what is listed, and needs `Skill` in `tools` when `tools` is set.
- `plugin`: a Claude Code plugin folder (a bare name is in `~/.rex-effort/plugins`), for hooks, MCP servers or
  subagents. Only harnesses with a `plugin` fragment use it.

`claude-lean` asks once per directory whether to allow external CLAUDE.md imports; `burst` answers no.

## Switch an agent harness

Use the model picker beside Send, or run:

    rex-effort switch BLOCK --agent codex --model MODEL_ID [--effort-level high]

The picker groups models by harness kind, with the running kind first. Picking another kind asks for confirmation.
The new agent gets a fresh context: an orchestrator reads the effort handoff, and a burst gets its brief, report,
branch and PRs. The chat keeps earlier recorded sessions and marks the switch. A working agent requires an explicit
`--interrupt` on the CLI. A switch to Codex requires its app-server daemon so the new thread is identified exactly.

A switch keeps the skills the block was launched with (its state record), even when the profile has changed since,
and the new harness must be able to use every one of them (see `skills` under Burst config). If it cannot, the switch
is refused before anything happens: the running agent is not interrupted, and its terminal, transcript, record and
generation stay as they were. The error names each skill, the harness and the choices: make the same folder
available where that harness looks (for Codex, `ln -s <skill> ~/.agents/skills/<name>`), leave it out of this switch
with `--without-skill NAME`, or switch to a harness that is handed skills (Claude). `switch --check` prints the same
judgement as JSON and changes nothing; the picker's confirmation shows it and offers the run-only leave-out. A block
started before rex-effort recorded skills gets its profile's current skills, and the switch says so; if a name there
means two different folders it refuses rather than guess.

New bursts, recorders and orchestrators run under `rex-effort supervise`. The harness owns the foreground terminal.
If it exits, press Enter to restart it or run `switch` from another terminal. A supervised switch keeps the Rex block
ID. The supervisor suspends the old process while the replacement starts and resumes it if startup fails.

The first switch of a legacy direct-command block starts a supervised successor, checks startup, transfers its
label, placement, holds and parent, records the predecessor, and closes the old block. Old full IDs still open the chat
and resolve in rex-effort commands. Raw Rex commands use the successor ID. `reopen` links its new block the same way,
so an agent's first block ID is its stable ID: the board's `agent` field (with `previous`, the block IDs before the
current one, and `conversation`, its Claude session or Codex thread ID). Earlier chat comes from the session
files recorded for those blocks. A harness for which the app has no reader can still run through the CLI.

## Finishing

A burst is finished when its checks pass, not when it says so. A block that prints DONE with checks unmet shows
`unfinished: …` (`LEFT` in `blocks`) and stays out of the Inbox. Once the orchestrator accepts it (`rex-effort accept`),
it is finished whatever its checks say: nothing is left, nothing nudges it, and only a question it asks after the
acceptance needs you, until new work (a send, its next DONE) makes the acceptance stale. While serve (or a Board) runs, an unfinished burst that has
sat idle for `nudge_after` seconds (default 60) is told what is left ("fix the failing checks on #12 …"), once per
state and at most `nudge_max` times (default 3); pending checks are waited for. After that it becomes an ask in the
Inbox. The nudge texts are yours (`nudges`), and so are the checks: a finish mode can name a `check_commands`
entry, for example `"check_commands": {"preview": "gh pr checks $REX_EFFORT_PR | grep -q 'preview.*pass'"}` with
`"checks": {"green": ["pr", "green", "preview", "report"]}`. A check name that is neither built in nor in
`check_commands` never passes. A PR from a block's own branch shows on the Board even without a ticket id in its title.

A burst that changed nothing has nothing a PR could hold. When `rex-effort done` finds its checkout still at the
commit it started from, with no uncommitted change of its own (`start` in its spawn record: the commit, the changed
paths and a digest of each at launch; a new path, or one that holds something else now, is the burst's), it drops the burst's `pr`, `green` and `proof` checks and
records `nothing_to_publish`, so the burst finishes on its report and the Board stops listing a PR as left. Each
`done` decides again: once the burst commits or changes a file, it needs its PR. A burst launched before starts were
recorded always needs its PR.

A burst in a checkout with no GitHub origin (no remote, or one that is not GitHub) cannot open a PR, so its `pr`,
`green` and `proof` checks are dropped: on the default `until green` profile it finishes on its commits and its report.
Its brief says so (`texts.finish_no_remote` instead of the mode's `finish` text, and no `{pr}` line of PR rules in
the conventions), `rex-effort pr` refuses with
`texts.finish_commands.pr_no_remote` and pushes nothing, `checks` says `no_remote`, and `done` records the report
without asking GitHub. The Start a burst dialog warns when the profile's finish mode needs a PR and the checkout has no
GitHub origin (`burst --check` gives `pr_without_remote`). A remote added after the engine first looks at a checkout
counts once the engine restarts.

An accepted block (`rex-effort accept`, until a send or a later DONE makes the acceptance stale) has nothing left: it
is not unfinished, is not nudged, and does not become a "still unfinished after N nudges" ask. When the human takes a
burst's local commit as its handoff ("no PR"), the orchestrator accepts it.

A burst finishes through rex-effort, not raw `git` / `gh` (the starter's finish texts, nudges and prompts say so). Each
command runs in the burst's block and reads what the burst recorded: its checkout, branch, base, report and checks.
The messages for incomplete GitHub replies are configurable under `texts.finish_commands` as `pr_lookup_unavailable`,
`pr_base_unavailable`, and `pr_create_unconfirmed`.
Hosted delivery inherits the home directory, executable search path, standard user, locale and temporary-directory variables,
the default configuration directory override, and Effort's home and state paths. Git and GitHub normally use their on-disk
configuration. An explicit Git, GitHub or SSH environment override, an effort config file path, or
`REX_EFFORT_DIRECT_ENGINE=1` keeps these finishing commands in the invoking process. They still use the same engine
workflows, finish receipts and proof lock. The invocation's environment stays in that process.
With a compatible host, `checks --wait` reads PR status and prints progress in the CLI. The host runs the final report and
its configured checks after the PR settles.

A proof URL can go through the host when the working directory is in the calling block's recorded Git checkout.
A proof file is read by the invoking process relative to its working directory. The PR head and marker checks apply in
either mode. A missing explicit config file or mismatched effort is refused before delivery. If a dispatched host write
loses its reply, the CLI returns that error and does not repeat the operation locally.

- `rex-effort -e /path/to/effort.json pr` uses that existing config and the caller's Git credential setup.
- `GH_CONFIG_DIR=/path/to/account rex-effort -e Effort pr` uses that local GitHub account configuration.
- `rex-effort -e /path/to/missing.json proof post proof.md` is refused.
- `rex-effort settings --global --json` and `rex-effort profiles --json` can still run with no daemon. The separate
  `REX_EFFORT_DIRECT_BURST=1` flag continues to apply to burst launches.

- `rex-effort pr [--draft] [--force] [--title T] [--body B]` pushes the branch the burst was started on (`git push -u origin`)
  and opens its PR on the base the burst was made from when GitHub has that branch (`HEAD`, a commit, a tag or a
  branch that was never pushed means the repository's default),
  titled with the block's ticket or name and the first line of its task (the ticket or name is put in front of
  `--title` when missing). With a PR already open it pushes
  and, given `--title`, retitles it. It refuses a helper (a block burst `--shared`), a checkout that is on another
  branch than the burst's, a burst whose branch is `main`, `master` or its own base, and a merged PR (before it pushes,
  so a merged PR's deleted branch is not recreated). A closed or merged PR opened before the burst started is an
  earlier burst's on the same branch name, and is not counted by `pr`, `checks` or `done`. After an amend or rebase
  of commits already pushed the push is refused with `texts.finish_commands.push_rejected`; `--force` pushes with
  `--force-with-lease`, which is refused the same way when someone else has moved origin's branch since. A push that fails
  otherwise says the last 500 characters git and its pre-push hook printed. The push has 15 minutes (a pre-push hook may run tests). After a timeout the remote may have accepted the branch. The command reads GitHub again before creating a PR and checks for an existing PR after a lost create response. The other git and gh calls have two minutes. It says how many
  uncommitted paths are not in the PR. The body is `texts.finish_commands.pr_body` (`{task}`, `{name}`, `{base}`).
- `rex-effort checks [--wait] [--json]` shows the PR's checks (`gh pr checks`), the last 25 lines of each failing job's
  log, then each of the burst's finish checks as the engine judges it (`report`, `pr`, `green`, `proof` and its
  `check_commands`), the effort's `merge_ready` gates that are commands, and what is left. Proof counts only in the PR's
  last 10 comments, as the engine reads them. `--wait` waits while the
  PR's check rollup is pending, and for up to a minute while GitHub has registered no checks yet (right after a push).
  It exits 1 while something is left.
- `rex-effort done` with no argument records the burst's report as its DONE, but only once nothing is left: otherwise it
  prints what is (missing report, no PR, failing checks, stale proof, a failing check command), records nothing and
  exits 1. With a `green` check and a PR on which GitHub has registered no checks yet, it first waits up to a minute for
  them, as `checks --wait` does, so a `done` straight after `pr` is not recorded ahead of CI. `done TEXT` records TEXT as before, and a block no burst briefed records `finished`.
- A burst with no branch of its own (started in a detached or jj-only checkout) has its PR found only by ticket, as the
  engine finds it: `checks` and `done` leave its `pr`, `green` and `proof` checks to the engine.
- `rex-effort proof post FILE|URL [--pr N]` posts proof on the PR of this checkout's branch (or #N) in the format the
  proof check reads: `Proof of <head SHA>` as the first line, then the URL or the text file's contents, which must
  hold `proof_marker` (default `user-attachments/assets`, GitHub's upload URLs). It refuses a PR that is not open, a checkout
  whose commit is not the PR's head, whatever its branch or a detached HEAD (push first, or check out the head; a jj-only
  workspace has no Git HEAD to compare and is refused), a binary file (upload it to GitHub and post the URL), and proof without the marker. Effort serializes local posts for the same PR and reuses an identical proof visible in its last 10 comments.

BLOCK is a block label, a block id, or its last 6+ characters.

`-e NAME|PATH` picks an effort; the default is the one whose `session` is the current Rex session.

Which PRs are an effort's: one from a burst's branch (recorded when the burst starts, so it still links to the burst's
chat after sweep or archive), from the orchestrator's branch, or naming a ticket the effort works on (`tickets`, and the
tickets its bursts are named for). Other PRs of yours in the same repos only fold under Work as "Other PRs in these
repos": never a MERGE item, never linked to a chat. A PR can be in more than one effort.

GitHub is asked for every PR of yours in the repos updated within `since_days` (paged, so none are cut), lean: CI and
review only for open PRs, and comments (the proof) only for open PRs the effort owns. A ticket id is read from a PR's
title and branch, and from the body of an open PR only: a closed PR that names its ticket only in its body no longer
links to it and drops off the list.

## Finish against checks

A burst saying DONE does not override its configured completion checks. If checks remain unmet, the engine can nudge an idle agent with what is missing and eventually surface a request for help.

In the Mac app, burst PR numbers and their indicators are green when ready to merge, orange while CI is queued or running, red for failed CI or requested changes, and purple once merged. Closed PRs and open PRs with unconfirmed readiness use a neutral color, including drafts without a CI or review signal. The tooltip gives the status in words.

PR merge readiness is configurable. The starter gates require a non-draft PR, passing checks, approval, and current proof. Recorder agents can capture proof for PRs when you configure that workflow. Effort opens the PR’s merge page; you perform the merge.

## Accept, reject and queued bursts

The dashboard Burst dialog previews a proposed checkout using the same plan check as the CLI. Its Checkout picker starts at Automatic. Choose Run → After… to use the preceding burst’s checkout, then approve and queue the proposal. The checkout map lists queued work beneath its target checkout. Completion reports offer **Accept work** and **Reject work**. ⌘Enter (Ctrl+Enter off a Mac) starts the burst from the dialog. Escape, the close button or a click outside keeps the typed task for that effort, so reopening the dialog restores it; Cancel or a started burst clears it.

The orchestrator judges a block's work; rex-effort only records the judgement. `rex-effort accept BLOCK [note]` records
`accepted` in the effort's state (`verdicts`) and action log and marks the DONE it judged as seen, so it leaves the
inbox, and ends what is left for it: an accepted block is not unfinished and is not nudged (Finishing). `rex-effort reject BLOCK "what is missing"` records `rejected`, types `texts.rejected` into the block, answers its
DONE and resets its nudge count. `blocks` shows `ACC` / `REJ` until the block says DONE again; the handoff lists each
verdict; `board --json` gives each block's `verdict` (`Verdict`); a DONE after a verdict carries it in its inbox row.

`burst --after BLOCK` queues a burst in state (`queue`) instead of starting it. Its name is fixed then, so another burst
can queue after it. Once BLOCK is accepted the engine (serve, or a Board while no serve runs, as with nudges) starts
it in BLOCK's checkout, on its branch, with `texts.follows` in its brief; BLOCK hands the checkout over (`handed_to`)
and is a helper there from then on. Acceptance belongs to one work round. Sending work through the CLI, app or Board
starts a fresh round before delivery. Review the new round even if the send outcome is uncertain. A new DONE also
opens a round for review. Repeating the same DONE within a round leaves its verdict alone. Verdicts saved before work
rounds were recorded need fresh acceptance before automatic release. The app and CLI decide the same round through the
host when it is available. Concurrent conflicting decisions leave one verdict. If the host refuses a stale decision,
read the current report and check the block’s checkout before trying again.
Repeat the same rejection when Effort confirms it never began delivery. When Rex cannot confirm delivery, inspect the block before sending further instructions.

The engine checks the accepted round again when a worker claims the queue entry and before it starts the successor.
A working predecessor keeps the successor queued. Typing directly in Rex does not advance the Effort round, so
under those conditions the engine can only check whether the block is currently working.
The host resumes an interrupted automatic start when it can verify Rex dispatch had yet to begin. When Rex may
have received the request, use **Check request** in the dashboard and inspect the Board and Rex before retrying.

The CLI uses the engine client for approved `--from-orchestrator` and `--after` preflight and launch modes. An interrupted launch reports its request ID on stderr. Keep the original request identity while checking the Board and Rex.
An interrupted manual start records a failure in the queue. Retry a confirmed failure with `queue start NAME`.

Bursts waiting for the same block start in order. Each subsequent burst waits for acceptance of the one that started
before it. A failed or stalled start holds its place. `queue start NAME` can retry a known failure or deliberately override
acceptance for an idle predecessor. If a launch may have reached Rex, every automatic or manual start waiting on the
same predecessor stays blocked, even if you reorder the queue. Check the Board and Rex before cancelling the uncertain
entry. Older starting entries without a recorded claim also stay blocked after their timer expires because Effort
cannot tell whether Rex received the request. Cancelling an uncertain entry requires fresh acceptance before the
engine releases another successor.
`queue defer BLOCK --after OTHER --preserve-work` also accepts a running burst with edits or commits. Effort saves its brief and report, leaves its checkout and branch in place, and queues its successor in OTHER’s checkout after OTHER finishes. The queued brief includes the original checkout path so the successor can recover work deliberately.

`queue defer BLOCK --after OTHER` re-points what waited for BLOCK to the burst it queues, refuses an OTHER that waits
for BLOCK, and keeps BLOCK's worktree and branch when another block works there or they hold ignored files other than the ones its
[checkout bootstrap](checkouts.md#checkout-bootstrap) copied in (any ignored file when the bootstrap ran a setup command); a pinned
checkout is freed for the next burst, never removed. A `burst --fork` whose worktree is removed is no fork any more: its
record goes, its name is free again, and the queued burst starts in OTHER's checkout. The queued burst keeps its profile, harness, model, effort level, extra and excluded skills, finish mode and holds. `accept` starts due bursts itself when
nothing acts for the effort. `--after` does not go with
`--repo`, `--dir`, `--in`, `--fork`, `--replace`, `--as helper`, `--branch`, `--base` or `--shared`; the queued burst
keeps `--owns`, `--holds`, `--approved` and a brief read from stdin until it starts. `queue --json` gives `QueuedBurst[]`, also the effort home's
`queue`. When Rex has not confirmed the original block’s close, the deferred entry waits for its archive record. If the original checkout gains files or another user during retirement, the checkout stays in place.

## Kickoff

`new --kickoff FILE|TEXT` (a file's contents, else the text; one word is a file name and must be a file that exists; text
may start with `-`) writes the kickoff to `briefs/team-lead-kickoff.md`
beside the new effort's `state` file, and `state.json` `kickoff` = `{path, source, at}`, before its orchestrator
starts. `source` is `{host, effort, session, block, name}`: the effort whose session `new` runs in and its block
`--from BLOCK` (a name or id), default `$REX_BLOCK`; null when `new` runs outside an effort. The orchestrator's first
message ends with `texts.new_orchestrator_kickoff` (`{kickoff}` the path, `{source}`, `{session}`). Launch and delivery
are one step, so the child cannot start before its kickoff exists. A failed launch removes the state it wrote.
`rex-effort kickoff` prints the kickoff, its source and whether it was acknowledged (`--json`:
`{path, text, source, at, acked}` or null); a kickoff file written by hand is read too, with no source.
`rex-effort kickoff --ack "goal; first action"` sends `texts.kickoff_ack` (`{effort}`, `{session}`, `{text}`) to the
source block through `send` (recorded in both efforts' action logs, with the child as sender) and notes `acked`
`{at, text}` in the child's state. A kickoff without a recorded source block is answered with
`rex-effort -e SOURCE send SOURCE_BLOCK_ID "…"`.

The child reads a supplied absolute kickoff path first, then uses explicit kickoff text if supplied without a path.
With neither, it runs `rex-effort -e "SESSION_LABEL" kickoff` and `config` before asking for an objective. The child
replies to the source and preserves attribution in acknowledgments, worker briefs, and reports. Parent coordination
keeps its source attribution even when delivered with the user role. The child honors newer human steering and
work already under way. If a delegated kickoff is missing or unreadable, the child requests it from the explicit
source if available and waits for the handoff. A manually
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
| `burst.checkout_policy` | The project's [Checkout policy](checkouts.md#checkout-policy) (`mode`, `max_checkouts`, `protected`, `pinned`); set on the project, never taken from a member effort; an effort's own value wins. |
| `linear_projects` | `[]`; relevant Linear project mappings, each `{ "id": "project-id", "name": "optional label" }`. No credentials. |
| `bootstrap.copy` | none; globs, relative to the checkout a new worktree is made from, of ignored files to copy into it (`[".env", "apps/*/.env"]`). [Checkout bootstrap](checkouts.md#checkout-bootstrap) |
| `bootstrap.setup` | none; a shell command run in a new worktree after the copy (`pnpm install`); whether it passed is reported. |
| `texts.project_context` (global/effort burst wording) | Formats shared project context with `{context}` in launches, burst briefs and handoffs. `{context}` is a markdown list of the project's fields, not JSON, one line per field from `texts.project_fields` (`project`, `folder` with `repo` and `prefixes`, `linear_projects`, `jj`, `default`, `profile`, `checkout_policy`, `bootstrap`, `conflict`); an empty template leaves its line out. The `project` line's `{host}` names the machine (its host name without `.local`) for a project on the engine's own host, since the stored `local` means whichever engine reads it. |

Read with `rex-effort -e EFFORT project-config --json`. Update atomically with:

```sh
rex-effort -e EFFORT project-config --update '{"name":"My project","burst.profiles.backend.model":"gpt-6.2-astra","linear_projects":"[{\"id\":\"linear-project-id\"}]"}' --json
```

The bridge exposes `projectConfig(effort, host?)` and `projectConfigUpdate(effort, changes, host?)`;
an engine rejects a non-local host before any local effort lookup, while omitted host means local. A connection's
name reaches that host's engine as `local` ([Remote hosts](config.md#remote-hosts)). Changes map dotted
keys to JSON/plain strings, or `null` to reset. Arrays replace as a whole. Existing non-global
`config set/patch/unset burst.profiles…` and `burst.default` also edit the project when ownership is known.
`--global` still edits personal defaults. Profile and setting sources explicitly report `project`.
Effort tickets, lifecycle, outcome checks, harness definitions and wording stay effort-owned.

In the Mac app, Settings → Setup applies across projects on this Mac. Settings → Agents → Global defaults
edits shared harness and profile defaults in `~/.rex-effort/burst.json`; This effort edits effort harness overrides.
For project profile overrides, select the project in the sidebar and open Dashboard → Burst profiles.
Project profiles choose from the available harnesses; project-local harness definitions are unsupported.
Value source indicators show inheritance; resetting a field removes its override and restores inheritance.
The URL keeps the scope: `/settings/agents?effort=NAME` edits that effort, and `&scope=global` edits `burst.json`
while showing that effort's values. A NAME that is not an effort (a typo or a stale link) is not selected: Settings says
"No effort named …", shows the default effort's values and edits `burst.json`, and Settings → Effort says the same.
"This effort" is offered only for a listed effort. Harness commands and flags run on the host, so a browser on `serve --http` can't change
them in either scope; change them in the Mac app or with `rex-effort config set`.

Precedence for project profiles/default: built-in, global, compatible legacy member overrides, explicit project
overrides. Legacy files remain untouched. Differing legacy values appear in `conflicts` as dotted keys and
member effort names; profile resolution/launch fails until those keys are explicitly set or reset on the project.
An edited/reset key retires its old legacy values from resolution, so resetting subsequently inherits global/built-in
values rather than reviving hidden effort overrides. The file lists those keys in `legacy_resolved`, and only while a
member effort still holds a value under one: adding and resetting a profile no effort had leaves the file as it was.
Removing the project file restores the original legacy resolution.
Unfamiliar legacy profile fields remain available to the runtime and settings renderer; the project DTO/files accept only supported profile fields.
No migration runs on read; project files are written only on explicit updates.

Mapped Linear project IDs drive paginated project issue queries for the Board/CLI ticket list (cached for five minutes).
Issue team keys and exact ticket prefixes suggest zero or more `context_folders`; unmatched issues remain in the list.
Folder prefixes and mappings are also shared context in agent briefs and handoffs, never ticket ownership filters. Mappings are edited by ID; remote project discovery and synchronization are unsupported. A Team lead on another host opens through its
connection ([Remote hosts](config.md#remote-hosts)). Configure optional Linear access in [Settings → Setup](setup.md#setup-on-this-mac). Credentials stay out of the project contract and project files.
