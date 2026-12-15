# Burst write locks

Direct CLI launches, automatic queue workers and the engine service enter the same burst launch code. A queued start first claims its predecessor’s work lock. Sends and verdicts use that same per-block lock. Locks live on the host that executes the burst. Standalone and legacy processes share these kernel `flock` locks.

## State writers

| Module | Write ownership |
| --- | --- |
| `core.ts` | `updateState` serializes effort state changes, including standalone notes, verdicts, and transcript metadata. `record` appends action events. Sends and DONE processing advance work rounds through the shared state writer. |
| `launch.ts` and `burstReceipts.ts` | For typed `burst.create`, the host owns the worker and the request journal. The shared launcher performs Git and Rex effects under the launch locks and publishes the exact block and handoff in effort state. A standalone launch takes the same launch locks. |
| `queue.ts` | The host publishes automatic queue claims while it holds `serve.lock`. Typed submissions, Board automation and `accept` fallbacks all use this scheduler or check the same host lease before standalone claim publication. Explicit `queue start` still runs as a CLI operation under the same state, work, burst and checkout locks. |
| `acting.ts` | The per-effort engine lease coordinates automatic notices, nudges and detaches. The host schedules the queue starts these observations make eligible. |
| `upkeep.ts` | Retire and sweep archive blocks and remove stale state under the effort state lock. Archived records carry the burst request identity so a later receipt lookup can recognize a completed queue handoff. |

The host shares two mutation worker slots across immediate bursts and automatic queue starts. The Board still reconciles Rex snapshots, Git status and changes written by standalone commands while those workers are running. Before creating the successor, the worker rechecks the predecessor’s exact identity, live status, checkout, branch and accepted round.

On restart, the host resumes its prior queue claims that had not reached Rex dispatch. If a dispatched start has no confirmed result, the queue holds its place and the saved operation reports uncertainty. Explicit starts, older rows and claims owned by another host scope keep their existing recovery rules. Startup recovery and worker exit wait for other processes to release the state lock without blocking socket requests. Standalone commands wait for a contested state lock with the host lease released between attempts. A listening host takes over queue scheduling when it acquires the lease.

| Order | Lock | Scope |
| --- | --- | --- |
| 1 | `pinned.lock` under the Effort home, when a burst may use a configured pinned checkout | Select a free pinned checkout and change its branch. Retains the legacy lock and hold interval when using a pinned checkout. |
| 2 | `<effort-state>.burst.lock` | Read the Rex snapshot, check the name, holds and ownership, and publish the block and effort state. Service-block starts use the same lock for name allocation. |
| 3 | `checkout-locks/<digest>.lock` under the host state directory | Claim the canonical destination before a checkout write or shared-checkout launch. Keep the claim through setup, block registration and cleanup. Distinct destinations use distinct locks, including distinct Git worktrees. |
| 4 | The existing per-file state lock | Read, change and replace an individual state document. While held, the callback performs synchronous state edits. |

An explicit `--repo` launch skips the pinned lock for an unpinned destination. Automatic placement releases it once it chooses an unpinned worktree. A new worktree that contains a configured pin at its root or in a subdirectory keeps the pinned lock through startup so an older executable cannot select it during setup. If the launch discovers this overlap while holding the effort lock, it takes the pinned lock without waiting and reports any contention.

For a new worktree, the launcher drops the effort lock during bootstrap and reacquires it to recheck the name and holds. It keeps its checkout claim during this interval. A `burst --fork` acquires this claim before creating the fork and keeps it through startup and cleanup. Checkout claims are nonblocking so a competing launch cannot hold the effort lock while waiting on the owner. The claim also resolves the closest existing ancestor of a prospective path, so an alias and the real destination use the same lock before and after worktree creation.

Cancellation interrupts a worker waiting for a pinned or effort lock. Cleanup closes only the descriptors held by that launch. Lock files stay in place because replacing their inodes would allow a second owner. A process exit also releases its kernel claims.

The checkout lock covers burst startup and its cleanup, including launches into shared checkouts. Once a block starts, the existing writer roles, ownership checks and Git guards govern ongoing edits. Git still coordinates repository-wide ref updates, and a legacy executable only participates in the locks it already uses. Run new and old executables with the same Effort home and state directory to share their existing locks.
