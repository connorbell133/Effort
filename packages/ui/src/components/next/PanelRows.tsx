// The right panel's rows: a labelled fact, a ticket or pull request, a changed file and the lines of its diff.
import type { ReactNode } from "react";

import { cn } from "../../lib/utils";
import { Button } from "./Button";
import { Icon } from "./Icon";
import { PullRequestMark, type PullRequestState } from "./PullRequestMark";

/** The list that holds DetailRows. */
export function DetailList({ className, children }: { className?: string; children: ReactNode }) {
  return <dl className={cn("flex flex-col", className)}>{children}</dl>;
}

/** A label and its value. code: monospace, for paths, branches and commands. */
export function DetailRow({ label, value, code = false }: { label: string; value: ReactNode; code?: boolean }) {
  return (
    <div className="flex gap-(--space-pad) px-(--space-pad) py-1">
      <dt className="w-18 shrink-0 text-menu leading-4.5 text-quiet">{label}</dt>
      <dd className={cn("min-w-0 flex-1 break-words leading-4.5 text-body", code ? "font-mono text-fact" : "text-menu")}>{value}</dd>
    </div>
  );
}

export type WorkTone = "plain" | "needs" | "failed" | "merged";

const WORK_TONE: Record<WorkTone, { text: string; mark: PullRequestState }> = {
  plain: { text: "text-quiet", mark: "open" },
  needs: { text: "text-needs-you", mark: "ready" },
  failed: { text: "text-failed", mark: "failed" },
  merged: { text: "text-merged", mark: "merged" },
};

/**
 * A ticket or a pull request. One row stands for both only when they are linked: then `ticket` is the linked
 * ticket's key. tone colours the status word; plain is for a state that does not wait on you. Only a row that
 * needs you gets the tinted button.
 */
export function WorkRow({
  kind,
  title,
  ticket,
  reference,
  status,
  tone = "plain",
  action,
}: {
  kind: "ticket" | "pullRequest";
  title: string;
  ticket?: string;
  /** The ticket key or the pull request number. */
  reference: string;
  status: string;
  tone?: WorkTone;
  action?: { label: string; onClick: () => void };
}) {
  const quiet = "text-menu leading-4.5 text-quiet";
  return (
    <div className="flex items-start gap-(--space-gap) px-(--space-pad) py-1.5" data-tone={tone}>
      <span className="flex h-5 w-4 shrink-0 items-center justify-center">
        {kind === "pullRequest" ? (
          <PullRequestMark state={WORK_TONE[tone].mark} />
        ) : (
          <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className="size-3.5 shrink-0 text-mark">
            <path d="M2 9a3 3 0 0 1 0 6v2a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-2a3 3 0 0 1 0-6V7a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z" />
            <path d="M13 9v6" />
          </svg>
        )}
      </span>
      <div className="flex min-w-0 flex-1 flex-col items-start">
        <span className="text-row leading-5 text-text">{title}</span>
        <div className="flex flex-wrap gap-x-1.5">
          {ticket ? (
            <>
              <span className={quiet}>{ticket}</span>
              <span aria-hidden className={quiet}>
                ·
              </span>
            </>
          ) : null}
          <span className={quiet}>{reference}</span>
          <span aria-hidden className={quiet}>
            ·
          </span>
          <span className={cn("text-menu leading-4.5", WORK_TONE[tone].text)}>{status}</span>
        </div>
        {action ? (
          <Button tone={tone === "needs" ? "needs" : "secondary"} onClick={action.onClick} className="mt-2">
            {action.label}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

/**
 * A changed file, which opens to its diff. New and deleted are said in words, so colour is never the only
 * signal. added, removed: line counts; leave one out to hide it.
 */
export function FileRow({
  name,
  folder,
  added,
  removed,
  change = "edited",
  open,
  onToggle,
}: {
  name: string;
  folder: string;
  added?: number;
  removed?: number;
  change?: "edited" | "new" | "deleted";
  open: boolean;
  onToggle: () => void;
}) {
  const gone = change === "deleted";
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={onToggle}
      className={cn(
        "flex w-full cursor-pointer items-center gap-(--space-gap) rounded-card px-(--space-pad) py-1.75 text-left outline-none hover:bg-hover focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-field-line",
        open && "bg-hover",
      )}
    >
      <Icon name={open ? "chevron-down" : "chevron-right"} className="text-mark" />
      <span className="flex min-w-0 flex-1 items-baseline gap-(--space-gap)">
        <span className={cn("shrink-0 text-row leading-5", gone ? "text-quiet line-through" : "text-text")}>{name}</span>
        <span className="min-w-0 truncate text-fact leading-5 text-quiet">{change === "edited" ? folder : `${change} · ${folder}`}</span>
      </span>
      <span className="flex shrink-0 gap-1.5 font-mono text-fact leading-5">
        {added !== undefined ? <span className="text-done">+{added}</span> : null}
        {removed !== undefined ? <span className="text-failed">−{removed}</span> : null}
      </span>
    </button>
  );
}

/**
 * One line of a diff. The plus or minus sign stays beside the tint. plain is the calm form used in the chat:
 * no line number and no colour; added lines get a faint fill and removed lines are struck through.
 */
export function DiffLine({ number, change = "same", code, plain = false, wrap = false }: { number?: number; change?: "same" | "added" | "removed"; code: string; plain?: boolean; wrap?: boolean }) {
  const mono = "font-mono text-fact leading-4.5";
  return (
    <div
      data-change={change}
      className={cn(
        "flex min-h-4.5",
        !wrap && "w-max min-w-full",
        plain ? change === "added" && "bg-hover" : change === "added" ? "bg-done/16" : change === "removed" && "bg-failed/16",
      )}
    >
      {plain ? null : <span className={cn(mono, "w-8.5 shrink-0 text-right text-quiet")}>{number}</span>}
      <span className={cn(mono, "w-5.5 shrink-0 text-center", plain ? "text-quiet" : change === "removed" ? "text-failed" : "text-done")}>
        {change === "added" ? "+" : change === "removed" ? "−" : " "}
      </span>
      <span
        className={cn(
          mono,
          wrap ? "min-w-0 whitespace-pre-wrap break-all" : "whitespace-pre",
          plain ? (change === "removed" ? "text-quiet line-through" : "text-body") : change === "same" ? "text-body" : "text-text",
        )}
      >
        {code}
      </span>
    </div>
  );
}

/** The frame around a diff's lines. Long lines scroll sideways inside it. */
export function DiffBlock({ className, children }: { className?: string; children: ReactNode }) {
  return <div className={cn("flex min-w-0 flex-col overflow-x-auto rounded-row py-1 inset-ring inset-ring-line", className)}>{children}</div>;
}
