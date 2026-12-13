# Burst write locks

Direct CLI launches, automatic queue workers and the engine service enter the same burst launch code. A queued start first claims its predecessor’s work lock. Sends and verdicts use that same per-block lock. Locks live on the host that executes the burst. The legacy lock files and kernel `flock` calls continue to coordinate processes that use those files.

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
