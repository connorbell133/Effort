// The sidebar's one row: the Team lead, an effort, a burst or a shell. The row opens what it names; the
// chevron of an effort or Team lead row shows or hides its bursts; on hover the model mark gives way to the
// row's menu button, in the same slot, so nothing moves.
import type { ComponentProps, ReactNode } from "react";

import { cn } from "../../lib/utils";
import { IconButton } from "./Icon";
import { ModelMark } from "./ModelMark";
import { PixelSymbol } from "./PixelSymbol";
import type { PixelStatus } from "./PixelSymbol.logic";
import { PullRequestMark, type PullRequestState } from "./PullRequestMark";

export type TreeRowKind = "burst" | "effort" | "lead" | "shell";

const FOCUS = "outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-field-line";

/** The three dots that open a row's menu. Pass it as a menu trigger's `render`. */
export function MoreButton({ label = "More actions", className, ...props }: { label?: string } & Omit<ComponentProps<"button">, "children">) {
  return (
    <button
      type="button"
      aria-label={label}
      className={cn("-m-1 inline-flex size-5.5 shrink-0 cursor-pointer items-center justify-center rounded-sm text-text", FOCUS, className)}
      {...props}
    >
      <svg aria-hidden viewBox="0 0 24 24" fill="currentColor" className="size-3.5">
        <circle cx="5" cy="12" r="2" />
        <circle cx="12" cy="12" r="2" />
        <circle cx="19" cy="12" r="2" />
      </svg>
    </button>
  );
}

export function TreeRow({
  kind,
  status,
  name,
  nested = false,
  note,
  owner,
  port,
  pullRequest = null,
  harness = null,
  fold,
  selected = false,
  onOpen,
  menu,
  className,
}: {
  /** Effort and lead use the larger name. A shell is a terminal block: a terminal mark, with its port in place of the marks. */
  kind: TreeRowKind;
  /** For a shell: running is a command running, idle is sitting at a prompt, failed is the command exited. */
  status: PixelStatus;
  name: string;
  /** One indent step, for a burst under its effort or the Team lead. */
  nested?: boolean;
  /** A second line, only for a row that asks or failed. */
  note?: string;
  /** The burst that started this shell or burst, in quiet text after the name. */
  owner?: string;
  /** Shell only: the port its command listens on, such as ":5173". */
  port?: string;
  pullRequest?: PullRequestState | null;
  /** The harness mark. null keeps its slot empty: shown only when the models inside an effort differ. */
  harness?: string | null;
  /** For an effort or Team lead row: the chevron, in the pull request slot, that shows or hides its bursts. */
  fold?: { open: boolean; onToggle: () => void };
  /** The row open in the main pane. */
  selected?: boolean;
  onOpen?: () => void;
  /** The row's menu, with a MoreButton as its trigger. It shows on hover or focus, in place of the model mark or port. */
  menu?: ReactNode;
  className?: string;
}) {
  const big = kind === "effort" || kind === "lead";
  const shell = kind === "shell";
  const quiet = status === "idle";
  // The resting mark leaves while the menu button shows: on hover, on keyboard focus, and while its menu is open.
  const rest = menu ? "group-focus-within:hidden group-hover:hidden group-has-[[data-popup-open]]:hidden" : "";
  const swap = "hidden group-focus-within:flex group-hover:flex group-has-[[data-popup-open]]:flex";
  return (
    <div className={cn(kind === "effort" && "pt-2", className)} data-kind={kind} data-status={status}>
      <div
        className={cn(
          "group flex items-start gap-(--space-gap) rounded-card py-1.75 pr-(--space-pad)",
          nested ? "pl-[calc(var(--space-pad)+var(--space-indent))]" : "pl-(--space-pad)",
          selected ? "bg-active" : "hover:bg-hover",
        )}
      >
        <button
          type="button"
          aria-current={selected ? "page" : undefined}
          onClick={onOpen}
          className={cn("flex min-w-0 flex-1 cursor-pointer items-start gap-(--space-gap) rounded-sm text-left", FOCUS)}
        >
          <span className="flex h-5 w-4 shrink-0 items-center">
            {shell ? (
              <svg
                aria-hidden
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
                className={cn("size-3.5 shrink-0", status === "failed" ? "text-failed" : quiet ? "text-idle" : "text-mark")}
              >
                <path d="M5 7l5 5-5 5" />
                <path d="M13 17h6" />
              </svg>
            ) : (
              <PixelSymbol kind={kind} status={status} />
            )}
          </span>
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="flex min-w-0 items-baseline gap-(--space-gap)">
              <span className={cn("truncate leading-5", big ? "text-effort font-semibold" : "text-row", quiet ? "text-quiet" : "text-text")}>{name}</span>
              {owner && !big ? <span className="min-w-0 flex-1 truncate text-fact leading-5 text-quiet">{owner}</span> : null}
            </span>
            {note ? <span className="truncate text-menu leading-4.5 text-quiet">{note}</span> : null}
          </span>
        </button>
        <span className="flex h-5 shrink-0 items-center gap-(--space-gap)">
          {shell ? (
            port ? <span className={cn("whitespace-nowrap font-mono text-fact leading-5 text-quiet", rest)}>{port}</span> : null
          ) : (
            <>
              {fold ? (
                <IconButton
                  icon={fold.open ? "chevron-down" : "chevron-right"}
                  label={fold.open ? `Hide the bursts of ${name}` : `Show the bursts of ${name}`}
                  aria-expanded={fold.open}
                  onClick={fold.onToggle}
                />
              ) : (
                <PullRequestMark state={pullRequest} />
              )}
              <ModelMark harness={harness} className={rest} />
            </>
          )}
          {menu ? <span className={cn("size-3.5 items-center justify-center", swap)}>{menu}</span> : null}
        </span>
      </div>
    </div>
  );
}
