// The right panel's own parts: a task, the verdict line, a checkout lane and its agents, a note, and the
// summary above the changed files.
import { useState, type ReactNode } from "react";

import { NOTE_MAX } from "../../shared/effort";
import { errorText } from "../../lib/errorText";
import { cn } from "../../lib/utils";
import { Button } from "./Button";
import { IconButton } from "./Icon";
import { verdictText, type VerdictState } from "./Panel.logic";
import { PixelSymbol } from "./PixelSymbol";
import type { PixelStatus } from "./PixelSymbol.logic";
import { PullRequestMark, type PullRequestState } from "./PullRequestMark";

/** What a block was asked to do, under a small label: Task or Command. code: monospace, for a shell's command. */
export function TaskBlock({ label = "Task", text, finish, code = false, children }: { label?: string; text: string; finish?: string; code?: boolean; children?: ReactNode }) {
  return (
    <section className="flex flex-col gap-1.5 px-(--space-pad) pt-2.5 pb-(--space-pad)">
      <h3 className="text-fact font-medium leading-4 text-quiet">{label}</h3>
      <p className={cn("leading-5 break-words", code ? "font-mono text-menu text-text" : "text-row text-body")}>{text}</p>
      {finish ? <p className="text-menu leading-4.5 text-quiet">{finish}</p> : null}
      {children}
    </section>
  );
}

/**
 * How a finished burst's work was judged. The orchestrator judges; Accept and Reject are your override, so they
 * stay plain. Leave a handler out and its button is not shown.
 */
export function VerdictBar({ state, reason = "", onAccept, onReject }: { state: VerdictState; reason?: string; onAccept?: () => void; onReject?: () => void }) {
  const rejected = state === "rejected" || state === "youRejected";
  return (
    <div className="flex shrink-0 flex-col">
      <div className="mx-(--space-pad) h-px bg-line" />
      <div className="flex min-h-6.5 items-center gap-1 px-(--space-pad) pt-(--space-pad) pb-1">
        <p className="min-w-0 flex-1 text-menu leading-4.5 text-body">{verdictText(state, reason)}</p>
        {onAccept && (state === "waiting" || state === "none") ? (
          <Button tone="text" onClick={onAccept}>
            Accept
          </Button>
        ) : null}
        {onReject && !rejected ? (
          <Button tone="text" onClick={onReject}>
            Reject…
          </Button>
        ) : null}
      </div>
    </div>
  );
}

/** A block working in a checkout: its symbol, and its name where there is room. */
export function LaneAgent({ name, status, label = false }: { name: string; status: PixelStatus; label?: boolean }) {
  return (
    <span className="flex shrink-0 items-center gap-1" title={label ? undefined : name}>
      <PixelSymbol kind="burst" status={status} />
      <span className={label ? "text-fact leading-4.5 text-body" : "sr-only"}>{name}</span>
    </span>
  );
}

/**
 * One checkout. A fork hangs under the checkout it came from; the repository's main checkout starts the line.
 * changes: a quiet fact, such as "3 uncommitted". trouble: what is wrong, in amber. children: its LaneAgents.
 */
export function CheckoutLane({
  branch,
  fork = true,
  changes,
  pullRequest = null,
  number,
  trouble,
  finished = false,
  children,
}: {
  branch: string;
  fork?: boolean;
  changes?: string;
  pullRequest?: PullRequestState | null;
  number?: string;
  trouble?: string;
  finished?: boolean;
  children?: ReactNode;
}) {
  const fact = "shrink-0 text-fact leading-4.5";
  return (
    <li className="flex min-h-8 items-center gap-(--space-gap) px-(--space-pad)">
      <svg aria-hidden width="16" height="32" viewBox="0 0 16 32" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" className="shrink-0 text-mark">
        {fork ? <path d="M4 0v32M4 16h10" /> : <path d="M4 20v12M4 13a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z" fill="currentColor" />}
      </svg>
      <span className={cn("min-w-0 truncate font-mono text-fact leading-4.5", finished ? "text-quiet" : "text-text")}>{branch}</span>
      {children ? <span className="flex shrink-0 items-center gap-(--space-gap)">{children}</span> : null}
      {trouble ? <span className={cn(fact, "font-medium text-needs-you")}>{trouble}</span> : null}
      <span className="min-w-0 flex-1" />
      {changes ? <span className={cn(fact, "text-quiet")}>{changes}</span> : null}
      {pullRequest ? <PullRequestMark state={pullRequest} /> : null}
      {number ? <span className={cn(fact, pullRequest === "merged" ? "text-merged" : pullRequest === "ready" ? "text-needs-you" : "text-quiet")}>{number}</span> : null}
    </li>
  );
}

/** A note, with when it was written. */
export function NoteRow({ time, text }: { time: string; text: string }) {
  return (
    <li className="flex items-start gap-(--space-gap) px-(--space-pad) py-1">
      <span className="min-w-14 shrink-0 text-fact leading-5 text-quiet">{time}</span>
      <span className="min-w-0 flex-1 text-menu leading-5 break-words text-body">{text}</span>
    </li>
  );
}

/** The field for adding a note. Enter adds it; if that fails the text stays and the field says why. */
export function NoteField({ onAdd }: { onAdd: (text: string) => Promise<void> | void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  return (
    <form
      className="px-(--space-pad) py-(--space-gap)"
      onSubmit={async (event) => {
        event.preventDefault();
        if (!text.trim() || busy) return;
        setBusy(true);
        try {
          await onAdd(text.trim());
          setText("");
          setProblem("");
        } catch (error) {
          setProblem(errorText(error));
        } finally {
          setBusy(false);
        }
      }}
    >
      <input
        value={text}
        onChange={(event) => setText(event.currentTarget.value)}
        aria-label="Add a note"
        placeholder="Add a note…"
        maxLength={NOTE_MAX}
        disabled={busy}
        className="h-8 w-full rounded-card bg-raised px-(--space-pad) text-menu leading-4.5 text-text outline-none inset-ring inset-ring-line placeholder:text-quiet focus-visible:inset-ring-2 focus-visible:inset-ring-text"
      />
      {problem ? (
        <p role="alert" className="pt-1.5 text-fact leading-4.5 text-failed">
          Could not add the note: {problem}
        </p>
      ) : null}
    </form>
  );
}

/**
 * The totals above the changed files, and what they are compared with. filter: whether a filter is set or its
 * field is open. menu: the more button and its menu.
 */
export function ChangesSummary({
  files,
  added,
  removed,
  compared,
  filter,
  onFilter,
  menu,
  divider = true,
}: {
  files: string;
  added?: number;
  removed?: number;
  compared?: string;
  filter: boolean;
  onFilter: () => void;
  menu?: ReactNode;
  divider?: boolean;
}) {
  return (
    <div className="flex shrink-0 flex-col">
      <div className="flex flex-col gap-0.5 px-(--space-pad) pt-2.5 pb-(--space-pad)">
        <div className="flex h-5.5 items-center gap-(--space-gap)">
          <span className="text-row leading-5 text-text">{files}</span>
          {added ? <span className="font-mono text-fact leading-5 text-done">+{added}</span> : null}
          {removed ? <span className="font-mono text-fact leading-5 text-failed">−{removed}</span> : null}
          <span className="flex-1" />
          <IconButton icon="filter" label="Filter files" lit={filter} aria-pressed={filter} onClick={onFilter} />
          {menu}
        </div>
        {compared ? <p className="text-menu leading-4.5 break-words text-quiet">{compared}</p> : null}
      </div>
      {divider ? <div className="mx-(--space-pad) mb-1.5 h-px bg-line" /> : null}
    </div>
  );
}
