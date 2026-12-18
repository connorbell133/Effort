# Install and setup

Putting the CLI and skills in place, and what Setup checks on a Mac. [Reference index](README.md)

## Contents

- Install the CLI and skills
- Use
- Setup on this Mac
  - Local incident history

## Install the CLI and skills

## Use

Follow the [first-run quickstart](../../README.md#quickstart) to install and run the app and shell CLI. The
[GitHub skill installation routes](../../README.md#install-effort-skills) cover Claude Code and Codex.

The Claude Code plugin puts `bin/rex-effort` on the PATH inside its plugin environment. For fresh shells,
add the absolute `bin` path from your Effort source checkout to your shell PATH. The plugin's
[SessionStart hook](../../hooks/hooks.json) records a Claude session ID and transcript path when it starts in
an Effort Rex block. Use a newly started block to check for chat history. `board --json` exposes the
recorded association as `transcript`.

For Codex, you can also link all direct skills from a persistent local checkout. Run this at its root:

```sh
mkdir -p "$HOME/.agents/skills"
for skill in "$PWD"/skills/*; do
  [ -f "$skill/SKILL.md" ] || continue
  dest="$HOME/.agents/skills/${skill##*/}"
  if [ -e "$dest" ] || [ -L "$dest" ]; then
    printf 'Already present, check its source: %s\n' "$dest"
  else
    ln -s "$skill" "$dest"
  fi
done
```

Direct Codex skills use names like `$effort-status` and `$setup-effort`. In Claude Code, the plugin uses
`/re:effort-status` and `/re:setup-effort`. With the Codex plugin, use the skill name shown in a fresh
thread's `$` picker. Effort Settings checks the direct `rex-effort` skill and its link action installs
that one skill. A plugin-only install can work in Codex while Effort still offers to link the direct skill.

Codex transcript association uses the daemon thread or a matching rollout. A Codex burst
starts its thread in that daemon instead (`engine/node/src/engine/codex.ts`: `thread/start` with the harness's `thread`
settings, the profile's model and effort, then a first turn on the brief, since Codex writes no rollout before one) and
the block runs `codex resume <thread>` (the harness's `resume` line), so the record is exact (`transcripts`, with
`kind: "codex"`) and the TUI is a client of the daemon: the Mac app can then send to it without typing (below). The
daemon's socket is used only when it is this user's own, in a folder no one else can write. A `-c` flag (how effort
was set) would take the TUI out of the daemon; `-m` and the bypass flag keep it in. When the daemon is not there, the
block starts on `cmd` as before, and rex-effort finds its thread itself: the rollout file
(`~/.codex/sessions/YYYY/MM/DD/rollout-<time>-<thread>.jsonl`, read only) whose folder is the burst's, started after
the burst, and whose first message names the burst's brief (`effort.find_rollout`). The board records it the first
time it sees one; `codex resume` appends to the same file, so the record holds. A Codex block not started by `burst`
(no brief to match) has no record and shows its terminal. Nothing is written to `~/.codex` by rex-effort; a thread
started with `approvalPolicy: never` and full access makes Codex trust its folder in `~/.codex/config.toml`, as
answering its trust dialog does.

## Setup on this Mac

Settings → Setup checks Rex installation and connection, GitHub CLI authentication, and the global default profile's
standard harness and Effort commands. The compact checklist above sidebar Settings opens this page before an effort
exists. Completed rows use the same green circle check as completed bursts and show proof: tool versions, verified
identity checks or a live connection. Incomplete required Rex/GitHub rows are red; optional harness/plugin and Linear
rows are yellow until verified. **Check again** retries status checks; failed or unknown checks stay visible. Custom harness wrappers require
manual verification in Agents. Checks never log in, install plugins, run agents or restart services. GitHub authentication
does not establish permissions for every repository.

The Rune preview checks local executable metadata when Setup opens. Its explicit **Check again** runs a
private read with the installed Effort desktop's runtime. The versioned stdio helper (`out/main/setup-read-helper.js`)
uses the shared desktop GitHub probes: CLI version, active account status without refreshing sign-in, and
a read-only API identity check when the account reports success. Rune receives only the version and readiness
states. It retains previous evidence during a refresh, marks stale or failed checks unverified, and stops the
owned helper on completion, timeout, or leaving Setup. An unavailable or older helper leaves the local
metadata available and account status unverified. Harness readiness still uses the full desktop check.
Rune negotiates separately with the installed desktop's private `out/main/setup-action-helper.js`.
Opening only negotiates capabilities; **Check again** checks Linear identity and source using the same
desktop projection. Explicit Save uses a secure input and a separate owned pipe for the one-use candidate.
The helper reuses the desktop's scoped credential lock, identity verification and Keychain readback.
Verified changes refresh the local owner using its existing zero-payload credential notification.
A failed refresh leaves the verified result visible with a retry. Removal requires confirmation.
The Terminal button pins a fixed allowlisted action; confirmation opens the existing Enter-gated
command preview. Leaving Setup clears drafts and abandoned previews, and a dispatched change stays
serialized until it settles or its owned process stops.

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
`node apps/desktop/scripts/check-linear-keychain.ts` from the repository root on macOS; this never changes the default/search-list keychains.

### Local incident history

Open **Settings → Setup → View local incident history** to preview recent renderer errors, startup failures, and desktop renderer exits or hangs. If a view fails to load, the recovery screen offers the same preview. It lists event codes, categorized source locations, app versions, and occurrence counts. Error messages, raw stack traces, and workspace or terminal content stay out of the history.

The desktop app keeps at most 40 incident groups, with counts for the most recent 35 UTC days, in the private `desktop-incidents.json` file in the Effort state directory. A browser keeps a separate history in local storage for its current origin.
