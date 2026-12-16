# Checkouts

Worktrees, shared checkouts, the checkout map, Jujutsu, checkout policy and bootstrap, and ports, services and holds. [Reference index](README.md)

## Contents

- Checkouts
  - Shared checkouts
  - Checkout map
- Checkout policy
- Checkout bootstrap
- Ports, services and holds

## Checkouts

`rex-effort checkouts` lists every working directory of the repositories the effort's blocks work in: the main
checkout, each Git worktree, and any folder or jj workspace a block works in that Git does not list. Nothing is
configured; it is read from `git worktree list` and the blocks. Each row gives:

- the branch and the commit checked out;
- for a worktree `burst --repo` made, what it was made from (`base`, `base_commit`) and the checkout it came from
  (`parent`), as the burst recorded them: the checkout whose HEAD it started from (the repository's main checkout for `--repo`)
  and that checkout's branch, unless `--base` names one;
- the writer (the orchestrator, or the first block not started `--shared`) and the helpers (every other block there).
  With a checkout policy (Shared checkouts) every writer and its area (`areas`); writers that may commit the same file
  are shown as `TWO WRITERS` (`overlap`);
- in a shared checkout, uncommitted files two blocks changed (`collisions`, `N changed twice`) and files a block
  changed outside its area (`outside`), as far as rex-effort saw (below);
- uncommitted paths (`git status`), and the PR of its branch;
- `orphan` for a worktree with no block in it at all and no PR (an effort's own worktree, and a burst's, is not an orphan while its block lives, whether its harness is starting, exited, or the burst runs a plain command), and `MISSING` for a block's checkout that is gone.
- A worktree a burst of this effort made stays this effort's after the burst closes: Sweep forgetting the burst, or Archive, keeps its record (folder, branch, base), so `checkouts` still names the burst and `abandon BURST` removes it. With no Rex session (after Archive), `checkouts` and `abandon` work from the effort's records alone. The effort's own checkout is never removed while the effort lives; once Archive has closed it, its orchestrator is gone for good and that worktree is listed as an orphan the effort made, which `abandon PATH` (or the orchestrator's name) removes like a closed burst's. The closed record names the worktree only while it is still on the burst's branch, and another effort's live records (a burst, fork, policy, queued launch, own or pinned checkout) win over it: a worktree another effort made again at that path is that effort's. Another effort's closed blocks that worked there do not take it from the burst that made it. When two efforts' closed bursts both made the same path, neither can tell whose worktree is there now, and neither removes it. `catch-up` takes such a worktree's base from the closed record, as `checkouts` shows it.
- Another effort's checkout is never an orphan here. A worktree this effort did not make is named as that effort's (`effort NAME's: its burst X`) when another effort's records name it: its own checkout, a burst's or closed block's folder, a fork, a shared or pinned checkout, or a queued launch. A worktree where a block of any other Rex session works is named the same way. When those records or sessions cannot be read, nothing is called an orphan.

`--json` gives `Checkout[]`, also the effort home's `checkouts`; each block carries its `checkout`, `checkout_role`
and, for a writer with an area, `owns`.
A checkout's `queued` names the bursts queued to start there (`burst --after`).

A new effort's own worktree (below) is listed with its base and parent too, made by its orchestrator.
A worktree made outside Effort is marked `not made by Effort` (`by_effort: false`). Agents never run `git worktree`
or switch branches themselves; they use the commands below. They handle Git checkouts and non-colocated Jujutsu workspaces. `--json` on each prints its result, including the `git` or `jj` backend.

- `fork NAME [--from CHECKOUT | --base REF] [--branch B]` makes `<worktrees>/<repo>-NAME` on a new branch and records
  the fork in state (`forks`): its `parent` checkout, `base` (the parent's branch, or REF) and `base_commit`. CHECKOUT
  is a path, a fork's name or a block working there; default the caller's. With `--base`, the parent is the checkout
  where REF is checked out in the same repository, if any; REF an abandoned fork's branch takes that fork's parent and base, so the work
  brought back merges back there. A fork always starts from a commit: a clean parent's last commit, now. A parent
  with uncommitted changes and a working writer: the writer is sent `texts.fork_checkpoint_request` and the fork waits
  up to `fork_checkpoint_seconds` for its `checkpoint`; without one it starts from the last commit and lists the files
  left out, in the output and in a fork burst's brief (`texts.fork_left_out`). An idle or absent writer (or the caller
  being the writer) is refused with the choice: `--from-last-commit`, or a checkpoint first. `--ask-writer` asks and
  waits even when the writer is idle. Each helper in the parent gets `texts.fork_helper_note` once the fork exists.
  A name is free again once its fork merged back and was removed, or was abandoned (the old record stays in state
  for `merged_forks`). A branch name that starts with `-` is refused, here and for `burst --branch`.
- `burst --fork[=FROM] "task"` is `fork` named after the block, then the burst in it: its brief gets
  `texts.fork_brief`, its finish mode is `report` unless `--until` says otherwise (a fork merges back, no PR), and its
  state records `fork`, `base`, `base_commit` and `parent_checkout`. A burst that fails to start removes its untouched fork.
  FROM needs the `=` (`--fork main` forks your checkout with the task `main`), and `--fork=` with nothing after it is
  refused. `--base` does not go with `--fork` (use `fork NAME --base REF`); `--from-last-commit` and `--ask-writer`
  are refused without it.
- `checkpoint "what this state is"` commits everything in the caller's checkout (`texts.checkpoint_commit`) and
  records it in state (`checkpoints`). A helper is refused, and so is a checkout with a merge in progress (`MERGE_HEAD`
  or unmerged paths): committing then would commit the conflict markers. Changes inside a submodule must be committed inside it first. The writer of one area of a
  [shared checkout](#shared-checkouts) commits the changes in its area only and is given the rest as `left`.
- `merge-back NAME` merges the fork's branch into its parent's branch in the parent checkout (`--no-ff`,
  `texts.merge_back_commit`). It never touches a PR. It refuses a fork with uncommitted changes and a parent with
  uncommitted changes to files the fork changed, and a parent now on another branch than the one the fork was made
  from. Conflicts (`git merge-tree`) are listed and nothing changes (exit 1);
  `--resolve fork` merges the parent's branch into the fork and tells its agent (`texts.merge_back_resolve`),
  `--resolve parent` starts the merge in the parent and tells its writer (`texts.merge_back_resolve_here`); either way
  run merge-back again after the commit. Running it again on a fork already merged, with nothing new, only removes
  what was kept and leaves the merge record and the agents alone. Once merged, the fork's worktree and branch are removed when no block works
  there, nothing is uncommitted and every commit is merged; otherwise `sweep` removes them later. Every agent in the
  parent is sent `texts.merged_back` with the paths that changed. The parent's checkout row lists `merged_forks`, for
  the PR of that checkout. Merge-backs into one parent run one at a time. A helper in the parent (or, with `--resolve fork`, in the fork) is refused before anything
  changes: its writer, or the orchestrator, merges it back.
- `catch-up [CHECKOUT] [--allow-conflicts]` merges what the checkout's base gained: the branch a fork was made from; else the
  base its burst recorded (the branch its parent checkout was on when the burst used the default `--base HEAD`;
  `origin/BASE` when there is one, fetched); else its upstream or `origin/HEAD`. It says how
  far the base moved since the checkout was made and how many commits it took in. Uncommitted changes are refused
  (checkpoint first); conflicts are listed and nothing changes unless `--allow-conflicts`. A helper is refused.
- `abandon NAME [--force]` removes a fork's (or a burst's) worktree and keeps its branch: uncommitted work is
  committed to it first (`texts.abandon_commit`). Refused while a block works there, unless `--force`, and while a
  merge is in progress, and always for a pinned checkout ([Checkout policy](#checkout-policy)), which is never
  removed. The commit that saves the work is upkeep, not the caller's own: a shared checkout's guard lets it by.
  Ignored files are not kept: `git worktree remove` deletes them, here and when `merge-back`
  or `sweep` removes a fork or a merged PR's worktree; the output lists them (`ignored`). A worktree with submodules is kept until `abandon NAME --force`; push commits made inside them first.
  `fork NEW --base BRANCH` brings the work back.

### Shared checkouts

Several blocks may work in one checkout. Each has a part there, kept in the effort's state (`checkout_policy`, by
checkout and block). This record of parts is not the [Checkout policy](#checkout-policy) setting, which decides
where a burst may work at all:

- a **writer** commits there, only inside its **area**: paths and globs relative to the checkout (`src/api`,
  `docs/**/*.md`; a path owns everything under it; `*` stays in a folder, `**` crosses folders). No area is the
  whole checkout. Writers in one checkout need areas that do not overlap; two globs under the same folder count as
  overlapping, so split by folder. `burst --owns AREA` (repeatable or comma-separated) gives one; a brace list
  (`*.{ts,tsx}`) or a glob that cannot be read is refused there and by `writer`;
- a **helper** (`--as helper`, `--shared`) edits but does not commit, switch branch, stash or reset; its writer commits.
  A helper with `--owns` keeps its edits to that area.

`burst --in CHECKOUT` with no part given makes the block the writer when the checkout has none, and is refused when
it has one. The orchestrator is the writer of its own checkout, over all of it, until it is given an area or the role
moves: `rex-effort writer CHECKOUT BLOCK [--owns AREA]…` makes BLOCK a writer there (with that area, or all of it)
and turns every writer whose area overlaps into a helper. Tell the blocks whose part changed: their briefs do not.
A part only this record holds (the orchestrator's, once `writer` changed it) stays while its block is somewhere else,
and goes when the block is gone.

**The guard.** Once a checkout has more than one block, a helper or an area, `burst` and `writer` write Git hooks for
it in `<state>/guards/` and point only that worktree at them (`extensions.worktreeConfig` and a per-worktree
`core.hooksPath`), so other worktrees and the repository's own hook settings stay as they are.
`extensions.worktreeConfig` stays on afterwards; turning it on first moves a `core.bare` or `core.worktree` from the
shared config into the main worktree's own (`config.worktree`), as Git's documentation asks, so a bare repository's
worktrees keep working. Git copies the main checkout's per-worktree settings into every new worktree (Git 2.36 and
later), the guard among them: a worktree rex-effort makes is pointed back at once, the guard judges nothing outside
its own checkout, and removing it puts every worktree that still points at it back too. A `push-to-checkout` hook is passed through only when the checkout had one. Every hook first runs
the guard for the block running Git (`$REX_BLOCK`, which Rex sets in each block; a block not in the policy, such as
your own shell, is never checked), then the hook the checkout had before, without `$REX_BLOCK`: what that hook's
own Git commands do (lint-staged's backup stash, say) is not the block's doing. Node starts only for a ref update
that names `HEAD`, a branch or the stash, so a fetch of many remote branches stays quick. What it does:

| What | How |
|---|---|
| a helper's commit or merge | refused by `pre-commit` and `reference-transaction`. The reference hook still runs with `--no-verify` |
| a helper's rebase or pull | supervised Git refuses both before Git can change the checkout or create an autostash. Use `git fetch` to refresh remote refs. A direct Git rebase that stops at its first forbidden ref update can still be undone with `git rebase --abort` |
| a writer's commit, amend or cherry-pick touching paths outside its area | refused the same way, naming the paths |
| a stash, by a helper or in a checkout with more than one block | refused before Git resets the files |
| a helper switching branches, restoring, cleaning or resetting | the supervisor checks Git before it runs, including when the agent uses `git -C CHECKOUT`. The branch, index and files stay intact |
| a branch switch, a writer's reset, merge, fast-forward (`pull`) or rebase, a detached checkout | Git cannot refuse these safely: reported (`post-checkout`, `reference-transaction`). A merge, fast-forward or rebase brings other blocks' and upstream changes, so it is not checked by area; the commits a rebase replays are not checked one by one |
| a Claude Code `Edit`/`Write` or a Codex `apply_patch` outside the block's area | refused before it happens (the Claude plugin's `PreToolUse` hook, or the one rex-effort gives Codex (`agents.codex.hooks`); both run `rex-effort touched --check`, and a patch is refused whole when any file it adds, changes, deletes or moves to is. The edit hooks start only when the block works in a guarded checkout, so other edits pay nothing) |

Each refusal and report is recorded in the action log (`guard`); the engine types each report into the orchestrator
once (`texts.notice_guard`). `rex-effort archive` puts every guarded checkout's hooks back, and the engine forgets
the parts and the guard of a checkout that is gone (merged back, abandoned, swept). Upkeep that is not the calling
block's own change runs without `$REX_BLOCK`, so it is not judged: `sweep`'s pull and its freeing of a pinned
checkout, and the commit `abandon` saves work with. Overlapping Claude and Codex edits are stopped before they write, including while another edit is in progress or its work is still uncommitted. Effort sends the refusal to both blocks and the orchestrator. A Codex thread in the daemon runs its hooks with the `$REX_BLOCK` of whichever block started the daemon, or none: `touched` judges the block whose recorded conversation (`transcripts`) is the hook's session first. A new Codex burst's first turn starts only once its block's conversation is recorded and the block is in the checkout's guard, so even its first edit is judged as its own. Codex reloads a thread that no client holds with the resuming `codex resume`'s own config, which has no hooks, so a Codex block's supervisor holds its thread in the daemon, loaded with the hooks, for as long as the block runs, including after `reopen`. The preflight applies to the supervisor’s Git command, the installed Claude plugin’s edit tools and Codex’s `apply_patch`. It does not cover opencode, direct writes from a shell or a formatter, a block switched to Codex in its running supervisor (its thread is not held), or a thread reloaded after the Codex daemon itself restarted: those still rely on the observations below. An out-of-area refusal reaches the refused agent and the action log; a refusal because another block has work in the file is also typed to the other block and the orchestrator (`texts.notice_guard`).

**What a block changed.** rex-effort sees edits two ways: the `PostToolUse` hook records each Claude Code
`Edit`/`Write` and each Codex patch (`rex-effort touched`, in `<state>/touches.jsonl`), and the engine, each time it looks, puts an
uncommitted file whose modification time moved down to the block Rex says was working there, when exactly one was.
Edits from a shell, a formatter, or two blocks working at once are not attributed. `rex-effort changed [BLOCK]` lists
for a block: files it was seen to change and still uncommitted, uncommitted files in its area, every uncommitted file
when it works there alone, and files committed since its base (a worktree `burst --repo` made) in its area.

**Collisions.** An uncommitted file two blocks were seen to change is a collision on the checkout (`collisions`); a
change a block with an area made outside it is in `outside`. The engine types each once into the orchestrator and the
blocks concerned (`texts.collision`, `texts.outside`). A touch older than the file's last commit no longer counts.

### Checkout map

The same checkouts drawn as a tree, one line per checkout (`engine/node/src/shared/checkoutMap.ts`, one model for all three
views):

- **The effort dashboard** (Checkouts) shows every checkout of every live effort of the project on that host, with
  **This effort** to show one effort's checkouts (and the checkouts above them). A checkout another effort has (its records name it, or a block of another Rex session works there) is never a lane of this effort's: it shows only from the effort that has it, when that effort is on the map. A fork made from another checkout (a burst started from what that checkout has checked out, not from a named `--base`) hangs under
  it on a solid line; any other checkout hangs under its repository's main checkout on a dashed line (off its base).
  Each checkout's tip gives its branch, uncommitted paths, PR and checks; agents sit there as dots, in the status every
  view shows: a filled dot working (it pulses unless the system reduces motion), an amber triangle needing you or
  unfinished, a hollow ring idle, a tick done (accepted and exited too), and a
  dashed outline for a helper; each also says its state in words. `missing`, `two writers` and `orphan` are marked
  (the orchestrators of several efforts in one main checkout count as one writer, and so do the writers of separate
  areas of a [shared checkout](#shared-checkouts): each shows as a writer, and only overlapping areas are `two writers`). A
  checkout whose PR is merged or closed and where nobody works fades and folds under its parent until opened; it stays
  open while a checkout shown under it is still in use (under **This effort**, another effort's fork is not shown and
  holds nothing open).
  A dot opens that agent's chat. A checkout's name opens its menu: its writer's chat and changes, its path, and the
  checkout commands the effort's CLI has (`fork`, `catch-up`, `merge-back`, `abandon`, when commands.json lists them;
  none otherwise). The app runs these through the bridge as `rex-effort -e EFFORT COMMAND …`, with arguments from the
  effort's own checkouts, so the app and the CLI do one operation and refuse the same things: `fork NAME
  --from=PATH`, `catch-up PATH`, `merge-back FORK` (a fork with a parent only; a burst's own worktree goes up as a PR)
  and `abandon FORK` or `abandon BURST` (never the main checkout or the effort's own, `own` in its row). `catch-up`,
  `merge-back` and `abandon` run in the effort whose burst made the checkout, even from another effort's dashboard.
- **`rex-effort board`** ends with a CHECKOUTS section: the map as an indented tree.
- **The terminal Board**'s page 3 (Checkouts) lists the checkouts with an agent row under each; Enter on an agent jumps to
  it, Enter on `… N finished` opens or folds them.
- Every block shows its checkout's folder name, branch and part (writer, or helper outlined) on the dashboard's Blocks
  rows, in its chat's header, and in its sidebar row's tooltip.

#### Native Jujutsu workspaces

The same commands use Jujutsu for non-colocated workspaces. Colocated checkouts keep using Git. Install jj 0.48 or newer for conflict previews.

- `checkouts` lists the registered workspaces and their recorded changes without updating their files.
- `fork NAME --from CHECKOUT` snapshots the source and creates a workspace on that snapshot, then runs the project’s [checkout bootstrap](#checkout-bootstrap). `--base REV` picks a revision in the current Jujutsu repository.
- `checkpoint "what"` records the writer’s changes with a description and starts a new working-copy change. In a shared workspace, a writer with an area leaves other paths in the working copy and the checkpoint reports them.
- `catch-up` refreshes a stale workspace and rebases a fork’s own changes onto its recorded parent. Jujutsu can retain two versions of an edited change when a workspace was stale. In that case, reconcile the divergent changes before continuing.
- `merge-back NAME` previews a squash into the parent. If it would conflict, the parent files stay as they were. Choose `--resolve fork` to rebase the fork onto the parent or `--resolve parent` to leave the squash conflicts in the parent, then resolve them with `jj resolve`.
- `abandon NAME` snapshots the work, bookmarks that change and forgets the workspace registration. Effort parks the directory next to its old location and prints where the files were saved. Use the bookmark with `fork NEW --base BOOKMARK` to bring the change back. The restored fork follows the original parent and includes the recovered changes in catch-up and merge-back.

Sweep lists orphan checkouts with their revision and known uncommitted changes. Leave a checkout where it is to keep it, or use its checkout map action or `rex-effort abandon ABSOLUTE_PATH`. `abandon`, and `merge-back` removing a fork's worktree, read the other efforts' records and every Rex session again at that moment and refuse a checkout another effort has or another session's block works in, `--force` included; nothing is changed. Sweep never removes another effort's worktree or branch, even when its PR merged. An unused, unpinned native fork that has merged back is forgotten after Effort saves a recovery bookmark. The archive includes ignored files. If the move fails, the output names the original location. If Jujutsu cannot snapshot a stale workspace, Effort keeps it for review.

## Checkout policy

Where bursts work, set in burst.json `checkout_policy` (global, per project with `project-config --update
'{"burst.checkout_policy.mode":"ask"}'`, or per effort with `config set burst.checkout_policy.mode ask`; an effort's
own value wins over its project's), and in Settings → Agents → Checkout policy:

| key | meaning |
| --- | --- |
| `mode` | `automatic` (default): a burst that changes code (profile `place` `worktree`) gets a new worktree and branch from the latest remote default branch: `git fetch origin` first, then `origin/HEAD` while the branch it names is still on the remote (else `origin/main`, `origin/master`; `HEAD` with no origin or none of these, as after the remote's default branch was renamed). Read-only profiles (`place` `dir`, `shared`) join a checkout as helpers. `ask`: a burst that names no checkout (`--repo`, `--dir`, or a profile `dir`) is refused with its proposed layout, for the orchestrator to show the human; `--approved` runs it (the app's burst dialog passes it: the human started it). `manual`: a burst that names no checkout is refused; a new worktree's default base is `HEAD`, as before |
| `max_checkouts` | a whole number `0` or more, default `0` (no cap); `-1`, `1.5` or `1e20` is refused on write: at most this many worktrees made by this effort's bursts in use by live blocks; a burst that would make another is refused |
| `protected` | default `["main"]`: checkouts no burst may write in (`--dir` without `--shared`). `main` is each repository's main checkout; other entries are paths. A submodule inside a protected checkout is protected with it. Plain text is a comma-separated list (`main, ~/repo-b`); `[]` (the field left empty in Settings) protects nothing; a list naming an entry twice or an empty entry is refused, and anything else is a problem `settings` reports |
| `pinned` | default `[]`: checkout paths a writing burst that names no checkout reuses before a new worktree is made, on a new branch from the base (`checkout_layout.pinned`). A path may name a folder inside the checkout; plain text is a comma-separated list, and a list naming a path twice is refused. A pinned checkout is reused only when no block in any Rex session works there, it has no uncommitted changes, and its HEAD is already in the base (no unmerged commits, such as an open PR's); one burst at a time, across efforts, may claim one. A burst that fails to start puts an untouched pinned checkout back on its old branch. Sweep never removes a checkout its own effort's policy pins: once its branch's PR merged, it detaches it at the remote default branch and deletes that branch, so the next burst can reuse it. Another effort on the same repository whose policy does not list the pin sweeps it as any merged worktree, so pin globally what every effort must keep. The cap does not count it |

A refused burst fails with `texts.checkout_refused` (the mode and the reason from `texts.checkout_reasons`: `protected`,
`writer`, `manual`, `ask`, `cap`, each saying what is allowed). `writer` is a second writer of a checkout's area: a
checkout's writers split it by file area (`--owns`), and the orchestrator and an unshared burst write the whole
checkout (`checkout_writer`, `checkout_overlap` and `checkout_own` fill it in). `burst --check` and `burst` judge it by
the same rule, so the check refuses whatever the launch would. A request from the app (the desktop, or a browser
through `serve --http`) gets `texts.checkout_refused_app` with `texts.checkout_reasons_app` instead, which name the
Burst dialog's choices and Settings rather than flags (Engine, Who a refusal is worded for). Before the policy is asked, a burst that would make a new worktree, or a new branch in a
pinned checkout, is refused when that worktree or branch already exists (`texts.checkout_taken`, naming the burst that
made it when the effort's state has it). A branch and worktree are named from the burst's slug (lower-case ASCII
letters and digits, every other run one `-`), so names that differ only in case, spaces or punctuation (`a.`, `-a`,
`A`) share one: `burst --check`, the burst dialog and the launch all say so before anything is made. Forks and a new
effort's own worktree use the same slug. A burst's state record carries `base` (the ref), `base_commit`,
`parent_checkout`, and `approved` or `pinned` when they applied. `burst --check` prints `layout`: `policy`, `checkout`
(a new worktree's path before it exists), `new`, `role` (`writer` or `helper`), `branch`, `base`, `base_commit`, `others`
(blocks already there), `pinned`, `approved` and `refused` (the reason, or `null`). The check reads live Rex
snapshots, existing effort state and local Git refs. On a fresh setup it uses the starter defaults before a settings
file exists. A burst the policy refuses whatever the layout (`ask` without `--approved`, or at the cap with nothing
pinned) also skips fetching.

**With the other burst flags.** A burst names its checkout one way: `--in`, `--dir` or `--repo`, else `--fork`, else
`--replace` (the replaced block's checkout) or `--after` (the checkout of the block it waits for); two of them are
refused before anything is made. Each is the explicit choice `manual` and `ask` want, and so is `--as`. The policy
judges the part the block will have: `--as helper` (or the helper a `--replace` replaces) is no writer and may join a
protected checkout; `--as writer` writes even with a shared profile, so a protected checkout refuses it; a replacement
keeps the part its predecessor had. With `--replace BLOCK --move-to CHECKOUT`, Effort checks the destination before retiring the old block. The successor gets the old brief and report path, and Effort notifies the blocks in both checkouts. The original checkout remains available. Use `--as`, `--owns` and `--holds` to choose the destination role, area and holds. `burst --fork` makes a checkout, so it counts against `max_checkouts` and is
refused at the cap before the fork is made. Then the [area](#shared-checkouts) is checked (`--owns` is read before a
worktree is made), then `--holds` (again after a worktree's setup).

**A new effort in its own checkout.** Under the automatic policy (or with `--base REF` under any), `rex-effort new NAME
--repo CHECKOUT` makes a worktree `<worktrees>/<repo>-<name>` on a new branch named after the effort, from the latest
remote default branch or `--base`, and starts the orchestrator there (in the same folder of it when CHECKOUT is a
folder inside the repository); CHECKOUT is left as it is. `--in-place` starts it
in CHECKOUT itself, as before; so does a folder that is not a Git checkout, a jj workspace, a repository with no commit,
and a Team Lead. The effort config records it as `own_checkout` (`path`, `branch`, `base`, `base_commit`,
`parent_checkout`, `main`), and the effort belongs to the same project as CHECKOUT (a worktree resolves to its main
repository). The orchestrator's first message adds `texts.checkout_policy` (the rule from `texts.checkout_policy_rules`,
`checkout_main`, `checkout_cap`) and `texts.effort_checkout`.

## Checkout bootstrap

A new worktree has none of the repository's ignored files (`.env`) or installed dependencies. A project's
`bootstrap` setting (project settings live outside the repository: [Project settings](config.md#project-settings-and-dedicated-leads))
brings it to where it runs: `burst --repo` copies the files matching `bootstrap.copy` (globs relative to the
checkout it was made from, never `..` or absolute; `node_modules`, `.git` and `.jj` are skipped; a file the new
checkout already has is kept, and a folder it already has gets the files it lacks) and then runs `bootstrap.setup` with `sh` in the new checkout (10 minutes at most).
`burst` returns only when setup has ended, so run it with a long timeout or in the background. A burst that is
interrupted meanwhile (Ctrl-C, SIGTERM, a closed terminal) ends the setup and removes the new worktree and branch;
one killed outright (SIGKILL) leaves them, and the same burst is then refused with `<path> exists` until
`git worktree remove --force <path>` and `git branch -D <branch>`.
`burst` prints what was copied and whether setup passed (`bootstrap: copied .env from …; setup `pnpm install` passed`), records it in the
block's state (`bootstrap`) and its `burst` action, and tells the agent in its brief (`texts.bootstrap_copied`,
`bootstrap_passed`, `bootstrap_failed` with the end of the setup's output). A failed setup does not stop the burst.
Setup runs outside the effort's burst lock, so other bursts start meanwhile; the burst then checks again that no
block took its name or its `--holds`.
Every path that makes a checkout uses the one function, `bootstrapCheckout` in `checkoutRuntime.ts`: `burst --repo`,
`fork` and `burst --fork` (copied from the fork's parent; `fork` prints the same line and records it on the fork), and a
new effort's own checkout (its orchestrator's first message says what was copied and whether setup passed). A burst
queued with `--after` and a pinned checkout start in a checkout that exists, so nothing is copied.

```sh
rex-effort -e EFFORT project-config --update '{"bootstrap.copy":"[\".env\",\"apps/*/.env\"]","bootstrap.setup":"pnpm install"}'
```

## Ports, services and holds

What a checkout runs is held, so two blocks never fight over it:

- **Holds are exclusive.** `hold [BLOCK] ITEM…` claims items (`db:x`, a file, `port:N`) for a block, all or none: it
  is refused, naming the holder, while another live block holds one of them (for `port:N`, also while another block
  listens on N); `--wait` waits until they are free instead. BLOCK is the first word when it names a block exactly
  (name, Rex block id or its last 6+ characters) and items follow, or `--for BLOCK`; otherwise the caller's own block
  (`$REX_BLOCK`) holds every word, so an agent runs `rex-effort hold db:x` for itself. A first word that is only part
  of one block's name is refused rather than held (`release` alike): name that block exactly, or use `--for`. `burst --holds` is refused the
  same way, also when another block claims one of them while the burst starts. A block that is gone holds nothing,
  `retire` (and `archive`) drops a closed block's holds, and `sweep --yes` frees the holds of any other block that is
  gone (an ad hoc holder that closed, or a `service start` killed before its block existed).
- **`port [--for BLOCK]`** leases a free TCP port in `port_range` (default 4100–4999) to a block, the caller's by
  default: one no block listens on or holds, no other effort on this machine has leased, and nothing on this machine
  is listening on (on 127.0.0.1, ::1, 0.0.0.0 or ::). It is recorded as the block's hold `port:N` and released when the block is retired. Each call
  leases another one. Leases are made one at a time on the machine (`ports.lock` in the state directory), so two
  efforts that ask at the same moment get different ports.
- **`service start NAME -- CMD`** starts a service block named NAME in the caller's checkout (the current directory,
  or `--dir`), detached into its folder (`role_folders.service`), running CMD under `sh` with a leased port in
  `PORT` and `REX_EFFORT_PORT`. CMD is one shell line: its words are joined with spaces, so the quoting between them is
  lost. Put the whole line in one pair of single quotes when a word has spaces, shell operators or `$PORT`
  (`service start api -- 'cd api && npm start --port $PORT'`). A name a block already has is refused, also when two
  starts ask at the same moment. The port is the
  service block's hold, its state records the command, port and parent (the caller), and `retire NAME` stops it and
  frees the port.
