// What a lane of the checkout map offers: the commands the host can execute. Both engine and legacy CLI look up the
// checkout by its exact path in the effort's own map before deriving the request.
import type { Checkout } from "./effort.ts";
import type { CheckoutActionName, CheckoutCommand, CheckoutIdentity } from "./advancedWorkflow.ts";

type ActionRequest = Exclude<CheckoutCommand, { command: "checkpoint" }>;

export interface CheckoutAction {
  id: CheckoutActionName;
  label: string;
  description: string;
  /** Asks for a name first (a new fork's). */
  needsName?: boolean;
  /** Asks before it runs: it changes or removes work. */
  confirm?: boolean;
  /** Removes work: shown as destructive. */
  destructive?: boolean;
  /** Acts on the burst that made the checkout: runs in that burst's effort. */
  maker?: boolean;
  /** Whether it applies to this checkout at all. */
  applies: (c: Checkout) => boolean;
  /** Null when this checkout does not give what the command needs. */
  request: (c: Checkout, name?: string) => ActionRequest | null;
}

const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
/** The name `abandon` takes: the fork's, else the burst's that made the worktree. The effort's own checkout has none. */
const removable = (c: Checkout) => (c.kind === "main" || c.own ? null : c.fork || c.made_by || null);

export const CHECKOUT_ACTIONS: CheckoutAction[] = [
  {
    id: "fork",
    label: "Fork…",
    description: "Make a new checkout and branch from this one's last commit. Start a burst there with burst --dir.",
    needsName: true,
    applies: (c) => !c.missing && c.kind !== "folder",
    request: (c, name) => (name && NAME.test(name) ? { command: "fork", name, from: c.path } : null),
  },
  {
    id: "catch-up",
    label: "Catch up",
    maker: true,
    description: "Merge what this checkout's base gained into it. Conflicts are listed and nothing changes.",
    confirm: true,
    // Something to catch up with that Effort knows: a fork's parent, or the base a burst or the effort recorded.
    applies: (c) => !c.missing && (c.kind === "worktree" || c.kind === "jj") && !!c.base,
    request: (c) => ({ command: "catch-up", checkout: c.path }),
  },
  {
    id: "merge-back",
    label: "Merge back",
    maker: true,
    description: "Merge this fork into its parent's branch, locally.",
    confirm: true,
    // Only a fork merges back: a burst's own worktree goes up as a PR.
    applies: (c) => !!c.fork && !!c.parent && !c.missing,
    request: (c) => (c.fork && NAME.test(c.fork) ? { command: "merge-back", name: c.fork } : null),
  },
  {
    id: "abandon",
    label: "Abandon",
    maker: true,
    description: "Remove this checkout from the map and save its work on a branch or Jujutsu bookmark.",
    confirm: true,
    destructive: true,
    applies: (c) => !c.missing && (!!removable(c) || (c.orphan && c.path !== c.main && !c.own)),
    request: (c) => {
      const name = removable(c);
      if (!name && c.orphan && c.path !== c.main && !c.own) return { command: "abandon", name: c.path };
      return name && NAME.test(name) ? { command: "abandon", name } : null;
    },
  },
];

/** The lane actions a CLI with these commands has. */
export const availableActions = (commands: readonly string[]): string[] =>
  CHECKOUT_ACTIONS.filter((a) => commands.includes(a.id)).map((a) => a.id);

/** The actions a lane offers: known to the CLI, and applying to this checkout. */
export const laneActions = (c: Checkout, available: readonly string[]): CheckoutAction[] =>
  CHECKOUT_ACTIONS.filter((a) => available.includes(a.id) && a.applies(c));

/**
 * The CLI arguments for `action` on the checkout at `path` among `checkouts` (the effort's own), or an error saying why
 * not. The CLI then refuses what it refuses, as it does from a terminal.
 */
export function checkoutActionRequest(
  action: unknown,
  path: unknown,
  checkouts: Checkout[],
  available: readonly string[],
  name?: unknown,
  expected?: CheckoutIdentity,
): ActionRequest {
  const a = CHECKOUT_ACTIONS.find((x) => x.id === action);
  if (!a || !available.includes(a.id)) throw new Error(`${String(action)}: not a checkout command this rex-effort has`);
  const c = checkouts.find((x) => x.path === path);
  if (!c) throw new Error(`${String(path)}: not a checkout of this effort`);
  if (expected) {
    const current = checkoutIdentity(c);
    if ((Object.keys(current) as (keyof CheckoutIdentity)[]).some(key => current[key] !== expected[key]))
      throw new Error(`${c.path} changed since the Board showed it. Reload the Board before retrying.`);
  }
  if (!a.applies(c)) throw new Error(`${a.id} does not apply to ${c.path}`);
  if (name !== undefined && typeof name !== "string") throw new Error(`${a.id}: a name`);
  const request = a.request(c, name as string | undefined);
  if (!request) throw new Error(a.needsName ? `${a.id}: a name of letters, digits, _ . -` : `${a.id}: no fork or burst made ${c.path}`);
  return request;
}

export function checkoutIdentity(c: Checkout): CheckoutIdentity {
  return { main: c.main, branch: c.branch ?? null, head: c.head ?? null, parent: c.parent ?? null, baseCommit: c.base_commit ?? null, fork: c.fork ?? null };
}

/** The standalone/legacy CLI command for a checked Board selection. */
export function checkoutActionArgs(...args: Parameters<typeof checkoutActionRequest>): string[] {
  const request = checkoutActionRequest(...args);
  switch (request.command) {
    case "fork": return [request.command, request.name, `--from=${request.from}`];
    case "catch-up": return [request.command, request.checkout!];
    case "merge-back":
    case "abandon": return [request.command, request.name];
  }
}
