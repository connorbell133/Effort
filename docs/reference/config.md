# Config

Every config key, project settings and dedicated leads, remote hosts, and where files live. [Reference index](README.md)

## Contents

- Config (all keys optional)
- Project settings and dedicated leads
- Remote hosts
- Where things live

## Config (all keys optional)

| key | meaning |
| --- | --- |
| `session` | Rex session label. Effort keeps it in step when the session is renamed in Rex |
| `session_id` | the Rex session's id, written when the effort creates or first finds its session. The effort follows this id, not the label: a renamed session stays the effort's, and another session given the old label does not become it. A config without it is matched by label once and then gets it |
| `orchestrator` | label of the effort's one orchestrator block, its orchestrator from the moment Effort starts it, whether or not its harness is up yet: it stays placed and receives kickoffs and DONE / NEEDS YOU notices. An old `orchestrators` list still loads (its first entry) |
| `kickoff` | message for `k`, default `Work through {ticket} and all its subtickets.` |
| `ask_marker` | the printed line read off a screen as the fallback for `rex-effort ask` (Signals), default `NEEDS YOU:` |
| `ticket` | ticket id regex, default `[A-Z][A-Z0-9]+-\d+` |
| `repos` | extra `owner/name` repos beyond the blocks' own |
| `tickets` | tickets this effort owns besides its bursts' (a burst's own ticket counts already); a PR naming one is the effort's |
| `tickets_dir` | markdown briefs (`# ID — Title`, `Parent: ID`, `Status: X`) for progress, and for `burst ID` |
| `folders` | `[{"name", "match"}]` regex overrides of the default folder |
| `recorder` | proof-recording plugin, see `engine/node/src/engine/recorder.ts` |
| `theme` | terminal Board theme |
| `proof_marker` | a PR comment is proof when it contains this and its first line names a commit; default `user-attachments/assets` (a GitHub upload) |
| `roles` | optional `[{"match", "role"}]` by block name (`agent`, `service`, `recorder`, `shell`, `orchestrator`), before the role is guessed. A burst Effort started with a harness is an `agent` from its start; any other block is an agent once its harness reports to Rex, else a `service` or `shell` by its process |
| `role_folders` | the folder for blocks that are not agents, default `{"recorder": "Recorders", "service": "Services", "shell": "Shells"}` |
| `merge_ready` | what makes an open PR merge-ready, default `["ready", "green", "approved", "proof"]` (not a draft, checks pass, review approved, proof current). Drop one, or add a `check_commands` name: it runs in the PR's worktree and is unmet without one |
| `nudge_max`, `nudge_after` | how often and after how long the engine (serve, or a Board) tells an idle, unfinished burst what is left, see Finishing |
| `pr_poll_seconds` | default `45`: serve asks GitHub for the open PRs this often (the full list every 10 minutes); without serve, Boards and the CLI reuse an answer this young (kept in `~/.local/state/rex-effort/.pr-cache`); `0` always asks. When `gh` fails, an older answer is used and `portfolio` lists its age as a problem. Was `pr_cache_seconds`, still read |
| `board_window` | default `false`: `rex-effort new` also opens a Board window. Serve is the engine either way; `open` adds one any time |
| `port_range` | default `[4100, 4999]`: the ports `rex-effort port` and `service start` lease from ([Ports, services and holds](checkouts.md#ports-services-and-holds)) |
| `dictation_vocabulary` | default `[]`: words the Mac app's dictation should write as spelled here (`["kubectl", "DEMO-123"]`), added to the glossary it builds from the effort (see Dictation) |
| `auto_detach` | default `true`: a new block Effort started itself (a burst or recorder, recorded in state) in a window of its own is detached into its folder once by the engine (watched for 10 minutes while its agent starts); `burst` detaches by itself. Agents and servers someone else starts in the session stay where they are |
| `agent_cmd` | agent command for `new` without `--agent`, and for a burst whose profile names no agent, e.g. `"claude --model opus"` (`new --agent` saves it) |
| `burst` | this effort's overrides of `~/.rex-effort/burst.json`, see Burst config |
| `done_marker` | the printed line read off a screen as the fallback for `rex-effort done` (Signals), default `DONE:` |
| `notify_orchestrator` | default `true`: each new signal of an agent (Signals) is typed into the orchestrator once by the engine (serve, or a Board), as `texts.notice_done` / `notice_ask` (default `DONE {name}: {what}` / `ASK {name}: {what}`; `board --json` gives both as `notices`, so the app's chat shows that line as the signal's card). The engine waits while someone has typed, unsent text in that prompt, and the same goes for nudges |
| `typing_marker` | how a harness's prompt line starts (a regular expression, default Claude's `❯` and Codex's `›`), matched with the terminal's colour codes left out; a prompt it doesn't match, or one showing only dim placeholder text, is treated as empty; text in any other style is typed text, except a dialog row in its marker's own style. The engine never nudges over typed text there, and `send` refuses it (`--queue` waits for it to clear, `--force` sends anyway). A message from the app that would be typed there, or that goes to a Codex block through its server, is refused too, and says nothing was sent; one to a Team Lead connected through its Codex server is not |
| `screen_chrome` | default `["Jump to bottom"]`: text a terminal draws over its own screen (the hint shown while scrolled up). A screen line containing one has lost the agent's words, so a block's status line (`now`) skips it |

Every write of a setting is checked against one table of known keys, types and ranges
(`engine/node/src/shared/settingsSchema.ts`): `rex-effort config set`, Settings in the app and the browser, the Agents
editor and project setup. An unknown key is refused with the settings its name is close to (`nudges`: did you mean
`burst.nudges`, `nudge_max` or `nudge_after`?), a value of the wrong type or out of range is refused with what is
expected, and nothing is written. Counts and intervals are whole numbers: `nudge_after` 1 to 604800 seconds,
`interval` 1 to 86400, `pr_poll_seconds` 0 to 86400, `since_days` 1 to 3650, `nudge_max` 0 to 1000; `ticket`,
`typing_marker` and the `match` of `folders` and `roles` must be valid regular expressions. `session`, `name`,
`state`, `archive`, `project`, `project_lead`, `project_lead_generation`, `own_checkout`, `_provisioning` and
`_project_assignment` are written by Effort and refused; `hosts` and `bridgeNames` are global only. `config set` takes JSON, or plain text
for a key that takes text (`config set burst.profiles.ui.model 007`). A value already in a file that the table
refuses, or a key that is no setting, is listed by `rex-effort settings` (`--problems` for only those) and by
`doctor`; `config unset` removes it.

Linear status appears when `LINEAR_API_KEY` is set: `open` runs every Board under `dev-env --` when
`~/.rex-effort/.env.onepass` exists (one reference pair for all efforts).

## Project settings and dedicated leads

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

**Add project…** asks for the host (this machine or a connection), then shows that host's folders to choose the
checkout from; the host runs `rex-effort project-lead --repo /absolute/checkout --json`. To open
the current lead from a saved effort, use `rex-effort -e EFFORT project-lead --host local --json`. Both commands
serialize creation and reuse the registered Rex block, including when several callers open the project together.
If Rex no longer has its session (by saved ID or label), Effort reopens the lead in the same effort: same name,
config, state and generation, and its harness resumes the conversation recorded for it (`rex-effort reopen`). A lead
with no recorded conversation gets a replacement, as below. If its block disappeared from a live
session, its harness exited, it was archived, or the effort was closed, Effort creates a replacement with its own
config and state. The old block keeps its original route. **Settings → Archived** lists closed blocks with recorded history.

A project's lead harness belongs to the project. A first lead uses the default burst profile’s harness (global
`burst.json` under the project's own settings), else claude. A replacement keeps the harness its previous lead started
with. The effort that asks never decides it: opening a project from an effort, or with `-e NAME`, ignores that
effort’s `agent_cmd`. Either command accepts `--agent codex` or `--agent claude` when creating a replacement or a
first lead. A running lead keeps its harness. A lead whose harness exited while starting stays failed while the
project would start the same harness again (restart it in Rex, or choose another). When the project's harness has
changed since, the next open, **Retry** included, starts a replacement with it. A verified Codex lead uses its own persistent daemon thread and rollout for structured chat.
Claude’s built-in harness loads the bundled transcript hook for a new team lead. When a provider requires sign-in,
use **Sign in to Codex** or **Sign in to Claude**, finish in Terminal, then choose **Retry**. Known launch failures with `--json` return a nonzero
exit status and write a JSON object on stderr with `code`, `message` and, when known, `agent` or `session`. A missing built-in executable also identifies its installer in `installAgent`. Project lead creation supports local hosts.

When asked to create a separate effort for a known project, the Team Lead uses the project checkout, host, and
applicable defaults. It asks only about a decision that blocks the start and creates the effort as soon as the goal
and first useful milestone are clear. It uses `rex-effort burst` for worker tasks in its current effort.

The lead labels the original human request separately from scope, milestones, acceptance evidence, and constraints
it adds. It quotes only available human wording, labels paraphrases and inferences, and includes its source host,
effort name, and full Rex block ID. It writes the kickoff to a file and runs
`rex-effort new CHILD --repo CHECKOUT --kickoff KICKOFF_FILE --json` in its own block. The handoff is pending until the
child replies with its goal and first action.

## Remote hosts

One app shows efforts from several machines. Every host runs Rex, its own engine and its own bridge
(`rex-effort serve --http`, or the Mac app) behind `tailscale serve`; the app is one more client of each. Nothing of a
host's efforts is stored on the client except its last portfolio.

- **Connections** are the global `hosts` setting (burst.json, name → bridge URL), edited in **Settings →
  Connections** or with `rex-effort config set hosts '{"studio":"https://studio.example.ts.net:8445"}' --global`. A
  name is lowercase letters, digits and `-`, never `local`. An address is `https` to any name, or `http` to a `*.ts.net` name or
  localhost (an SSH tunnel), with no path. A bad entry is listed in Connections and
  skipped.
- **Ids carry the host.** A host's engine only knows its own ids and reports itself as `local`. The app adds
  `@name` to every effort name and block id a host answers (`main@studio`, `block:ab12@studio`), rewrites `host` and
  project keys to the connection's name, and takes the suffix off what it asks (`engine/node/src/shared/hostIds.ts`). A
  bridge call goes to the host its first argument, its host argument or any block id in it names, otherwise to this
  machine. Local ids are never changed: with no connections, nothing is rewritten.
- **One portfolio.** `portfolio` answers this machine's rows, then each host's. A host's rows are read when its
  connection opens and kept current by its own `{summary}` patches and change events, which arrive on one
  long-lived `GET /bridge/events` per host and are passed on with the host's name on them. The last portfolio is
  saved under the state dir (`hosts/<name>.json`) and shown with `live: false` while the host is not reachable (`away: true` for one that was live, so its dashboard keeps the last Board rather than saying the session is gone);
  calls to an unreachable host fail at once with that reason. A lost connection is retried after 1, 2, 5, 10 and
  then every 30 seconds, and a stream silent for 70 seconds (it pings every 25) counts as lost.
- **Versions.** A connection reads `GET /bridge/info`. Another version still connects and is marked in Connections;
  a method the host lacks fails with "update Effort there". A bridge from before `/bridge/info` is used through its
  method list. `exactUpkeep: true` in `info` says `upkeepPreview(effort, action, skip?, block?)` and
  `upkeepApply(effort, action, expected, skip?, block?)` take the one block a `retire` is for. A client that wants
  only that block must not ask a bridge that does not say so. A bridge takes it for its own host only: a call that
  names a block on a connection is refused (400), because that host may ignore the block.
- **No chains.** A request from another Effort carries the `x-effort-via` header and is answered for that host
  alone, with that host's own events. Two hosts that list each other never answer in circles, and a browser pointed
  at a host still sees everything that host is connected to.
- **What follows the client.** `file` (an uploaded image, asked for by path alone) is read on this machine, then on
  whichever host has it. `dictate` transcribes on the machine that serves the page and reads only its glossary from
  the effort's host. `poll` with no effort asks every host. `folders(path?, host?)` lists one level of a
  host's folders and `addProject(host, path, agent?)` adds the project whose checkout is at that path there. `newTargets`, `profileModels`, `which` and `setupStatus` take
  an optional host, for a screen about an effort on it.
- **Local only.** The native terminal, **Open in Rex** and setup commands act on the machine
  running the desktop app; for a block on another host the terminal view is the screen capture with navigation
  keys. A new named effort (`/new`) is made on this machine.

**Access.** With no bridge password, access is the tailnet's: whoever can reach a bridge can do on that host
whatever its own browser page can. `rex-effort serve --password show | reset | off` keeps a random password in
`~/.rex-effort/bridge-password` (mode 600); `REX_EFFORT_BRIDGE_PASSWORD` comes before it. It is read again when the
file changes, so no restart is needed. With one set (`apps/desktop/src/main/bridgeAuth.ts`, `http.ts`):

- Every `/bridge` path but `GET /bridge/info` answers 401 unless the request carries `Authorization: Bearer
  PASSWORD` (another Effort) or the session cookie. `info` says `auth: true` and lists no methods until then.
- `POST /bridge/login` with `["PASSWORD"]` sets the cookie (`effort_session`: HttpOnly, SameSite=Strict, Secure
  over https, derived from the password, so a new password signs every browser out). Ten wrong passwords in a row
  refuse sign-in for a minute. `POST /bridge/logout` clears it.
- A page request without the cookie gets a sign-in page in place of the app; assets are served as they are.
- A connection keeps its host's password in `~/.rex-effort/host-passwords.json` (mode 600), never in `burst.json`.
  `hostSet(name, url, password?)` checks it with the host before saving when the host answers. A connection whose
  host asks for a password it has not got, or refuses the saved one, is **locked** ("Password needed" in
  Connections): its rows stay listed as not live and its calls fail with that reason and where the password is set.
  Its status says only what the host answered; the desktop app's Connections names Edit connection, and a browser's
  names the desktop app on the machine serving the page.
- **In the browser.** A page served by `rex-effort serve --http` lists that bridge's connections and their state
  read-only: it has `hosts` but not `hostSet`, so connections and their passwords are changed in the desktop app there.
  Its `/bridge/info` lists `localOnly`, the methods it answers for its own host only (`setupStatus` among them), so the
  page offers no Setup for a connection.

**Other names.** A bridge answers at localhost and `*.ts.net`. The global `bridgeNames` setting adds names
(`effort.example.com`, or `*.pods.example.com` for every name under it) for a host behind your own HTTPS proxy,
which must keep the request's Host. They are answered only while a password is set, and a page served at one of
them may call the bridge from that same origin.

## Where things live

This repo is the source of truth; everything else links to it.

| in the repo | linked from |
| --- | --- |
| `bin/rex-effort` | your shell’s PATH |
| `rex/effort.lua` (actions, hotkeys) | `~/.config/rex/init.lua` (`dofile`). It uses `REX_EFFORT_BIN` when set, then looks for a bundled or neighboring public CLI, the source checkout CLI, and `rex-effort` on `PATH`. |
| `starter/burst.json` | the built-in defaults (harnesses, profiles, finish modes, checks, nudges, wording): read every run underneath your `~/.rex-effort/burst.json`, never copied into it |
| `starter/prompts/*.md` | used as they are; put a file of the same name in `~/.rex-effort/prompts` to replace one |
| `skills/rex-effort` | the skills directory for your harness |

Not in git: your settings in `~/.rex-effort` (`burst.json`, `efforts/*.json`, `prompts/`, `skills/`, and the Linear
reference pair `.env.*`; `REX_EFFORT_HOME` moves it), runtime state
(`~/.local/state/rex-effort/`), proof files (the `recorder` profile's `dir`), and Rex's own sessions.
