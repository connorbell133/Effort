# The terminal Board

The Board's panes and keys, and the recorders that post proof. [Reference index](README.md)

## Contents

- Panes and keys

## Panes and keys

- **Inbox** — PRs ready to merge (green CI, approved, proof current), questions agents ask you,
  pending approvals and agents that say they are done (`rex-effort done`; see Signals). An ask leaves once it no longer
  stands (a reply, the block working again, a later signal); a DONE leaves once every PR of its block is merged or closed. Enter opens the block; `e` replies in place;
  `d` dismisses an ask or DONE; `m` opens the PR's merge page (the tool never merges).
- **Status** — counts, progress per parent ticket, then two tables:
  - **Blocks**: every block in this Rex session, by folder (the agent's repo, Recorders, Services,
    Shells), with its block id, ticket (or the task it was burst with), PR, what it holds (listening
    ports, declared holds, `shared` checkout), age and what it is doing now. Enter places it in the
    single `Block` window; `v` previews its screen in place of the PR table; right-click or `y`
    copies its block id.
  - **Pull requests**: CI, review, proof, Linear state and owning block.
  `k` kicks off a parent ticket on the orchestrator; `b` starts a burst (`[-p PROFILE] [--repo|--dir PATH] task`;
  no place = the orchestrator's checkout); `c` sets a key of the effort config (`KEY VALUE`, or `KEY` to remove it);
  `S` opens Settings;
  `s` detaches all agent, service and recorder blocks.
- **Settings** (`S`) — every setting as this effort resolves it, where each value comes from (this effort's
  config, `~/.rex-effort/burst.json`, or the built-in starter) and what is broken: a prompt or skill that can't be
  found, a check that doesn't exist. Settings are grouped (the effort, each profile, finishing, each harness, wording). `p` shows only problems;
  `c` opens the config box on the selected key for this effort, `g` for every effort.
  `rex-effort settings [FILTER] [--problems]` prints the same.
- **Checkouts** (`3`) — the checkout map as text (see [Checkout map](checkouts.md#checkout-map)): each checkout with its branch, changes, PR
  and trouble, and an agent row under each. Enter on a checkout opens its available actions, using the same commands as
  the desktop map. Enter on an agent places it in the `Block` window. Enter on `… N finished` opens or folds those checkouts.
  `1` and `2` go back to Inbox and Status.
- **Recorders** (`Q`) — what recorder blocks do, which PRs are due for proof and why not yet, every
  request and result. `R` records the selected PR (on the selected recorder if it is idle), `A`
  toggles auto-record in the effort config, `o` opens the proof or PR, `j` opens the recorder block.
  `recorder.setup` decides how: `"self"` (default) recorders boot
  each PR's worktree on their own isolated server, so `R` and auto-record send `RECORD` straight to them;
  `"orchestrator"` recorders film a shared dev server, so `R` asks the orchestrator (`texts.record_via_orchestrator`) to
  point it first and then run `rex-effort record PR --recorder NAME`, and auto-record stays off.
  `rex-effort record PR [--recorder NAME]` (PR: `N` or `owner/repo#N`; not `#N`, which a shell reads as a comment) is the
  same request from the command line:
  `R`, auto-record and `record` use `texts.record_request` for the request sent to the recorder and shown in its starting
  prompt. An existing `recorder.request` in the effort config takes precedence. Keep the format `VERB #{n} {worktree} {tickets}`
  if you rely on the screen fallback. Effort notes the request in `state.json` `requested` (the PR's head, the recorder)
  and records a `record` action. It needs an
  idle recorder (the named one, else the first that holds no other PR's proof) and the PR's local worktree. With
  `"orchestrator"`, `record` also holds the recorder (`proof:owner/repo#N`, shown by `holds`) until it answers, and
  refuses another PR while it holds one. A `RECORDED #N` / `RECORDER BLOCKED ... #N` line printed on its screen after
  the request counts as the answer and drops the hold too.
  A recorder answers with `rex-effort recorded PR URL` or `rex-effort record-blocked PR "why"` in its block: a
  `recorded` / `record_blocked` action, the request marked answered (the PR column shows `recorded` or `BLOCKED`), the
  hold dropped. A bare `N` is matched against requests still pending, that recorder's own first; pending in two
  repos, it is refused until the repo is named. The history reads those actions first, and falls back to the recorder's screen (`RECORDED #N URL` /
  `RECORDER BLOCKED …` after a typed `RECORD` line, under a Codex `›` or a Claude `>` / `❯` prompt) for requests typed by
  hand and recorders that print instead. `rex-effort recorder-add` starts a recorder: a burst of the `recorder` profile (`-p` picks another), so its
  harness, prompt (`prompts/recorder.md`), proof skill and folder are yours to change.
