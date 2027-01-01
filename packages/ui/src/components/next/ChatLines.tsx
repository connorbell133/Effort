// The chat's one-line rows: what the agent did (activity), what a burst did in its orchestrator's chat
// (event), and the block's state with the next thing to do (state line).
import type { ReactNode } from "react";

import { cn } from "../../lib/utils";
import { PixelSymbol } from "./PixelSymbol";
import type { PixelKind, PixelStatus } from "./PixelSymbol.logic";

const FOCUS = "outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-field-line";

/** The state's colour, for the one word that names it. Only asks, failed and unseen have one. */
const statusTone = (status: PixelStatus, plain: string) =>
  status === "asks" ? "text-needs-you" : status === "failed" ? "text-failed" : status === "unseen" ? "text-done" : plain;

const ACTIVITY = {
  command: (
    <>
      <path d="m4 17 6-6-6-6" />
      <path d="M12 19h8" />
    </>
  ),
  read: (
    <>
      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  image: (
    <>
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <circle cx="9" cy="9" r="2" />
      <path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21" />
    </>
  ),
  edit: (
    <>
      <path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7" />
      <path d="M18.4 2.6a2.1 2.1 0 0 1 3 3L12 15l-4 1 1-4Z" />
    </>
  ),
  search: (
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="m21 21-4.3-4.3" />
    </>
  ),
  summary: <path d="M20 6 9 17l-5-5" />,
  brief: (
    <>
      <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z" />
      <path d="M9 13h6" />
      <path d="M9 17h4" />
    </>
  ),
  thinking: (
    <>
      <circle cx="5" cy="12" r="1.5" />
      <circle cx="12" cy="12" r="1.5" />
      <circle cx="19" cy="12" r="1.5" />
    </>
  ),
} as const;

/**
 * image: the agent read a picture, and the row opens to show it. summary: a finished turn. brief: the kickoff
 * message Effort sent, folded to one line. thinking: the agent's thinking, folded to its first line.
 */
export type ActivityIcon = keyof typeof ACTIVITY;

/**
 * One thing the agent did. label: the tool's name, a turn summary such as "Worked for 4m", or "Kickoff from
 * Effort". detail: the tool's input in monospace, or the summary's counts, or the start of the brief.
 * fold: the row opens (a summary to its tool rows, an image to its picture, an edit to its diff).
 * live: the one row of a turn still running; it names the current step in brighter text.
 */
export function ActivityRow({
  icon,
  label,
  detail,
  added,
  removed,
  fold,
  live = false,
  className,
}: {
  icon: ActivityIcon;
  label: string;
  detail?: string;
  /** Lines an edit added and removed; leave out to hide. */
  added?: number;
  removed?: number;
  fold?: { open: boolean; onToggle: () => void };
  live?: boolean;
  className?: string;
}) {
  const words = icon === "summary" || icon === "brief" || icon === "thinking" || live;
  const fact = "shrink-0 text-fact leading-4.5 text-quiet";
  const body = (
    <>
      <svg
        aria-hidden
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        className={cn("size-3.5 shrink-0", live ? "text-mark" : "text-idle")}
      >
        {ACTIVITY[icon]}
      </svg>
      <span className={cn("shrink-0 text-menu leading-4.5", live ? "text-text" : "text-quiet")}>{label}</span>
      {detail ? <span className={cn("min-w-0 truncate leading-4.5 text-quiet", words ? "text-menu" : "font-mono text-fact")}>{detail}</span> : null}
      {added !== undefined ? <span className={fact}>+{added}</span> : null}
      {removed !== undefined ? <span className={fact}>−{removed}</span> : null}
      {fold ? (
        <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" className="size-3 shrink-0 text-idle">
          <path d={fold.open ? "m6 9 6 6 6-6" : "m9 18 6-6-6-6"} />
        </svg>
      ) : null}
    </>
  );
  const row = cn("flex h-(--size-row) max-w-full items-center gap-(--space-gap) px-1", className);
  return fold ? (
    <button type="button" aria-expanded={fold.open} onClick={fold.onToggle} className={cn(row, "cursor-pointer rounded-row text-left hover:bg-hover", FOCUS)}>
      {body}
    </button>
  ) : (
    <div className={row}>{body}</div>
  );
}

/**
 * What a block did, in its orchestrator's chat. event: what happened in two or three words (started, reported
 * done, failed, asks); it takes the state's colour only for asks, failed and unseen. link: what the row opens
 * in the right panel, such as Brief or Report.
 */
export function EventRow({
  kind,
  status,
  name,
  event,
  note,
  link,
  time,
  className,
}: {
  kind: PixelKind;
  /** The block's state now, drawn by its symbol. */
  status: PixelStatus;
  name: string;
  event: string;
  /** One detail, cut off when long. */
  note?: string;
  link?: { label: string; onClick: () => void };
  time: string;
  className?: string;
}) {
  return (
    <div className={cn("flex h-7.5 items-center gap-(--space-gap) rounded-row px-1", className)} data-status={status}>
      <PixelSymbol kind={kind} status={status} />
      <span className="shrink-0 text-row font-semibold leading-5 text-text">{name}</span>
      <span className={cn("shrink-0 text-row leading-5", statusTone(status, "text-body"))}>{event}</span>
      <span className="min-w-0 flex-1 truncate text-menu leading-5 text-quiet">{note}</span>
      {link ? (
        <button type="button" onClick={link.onClick} className={cn("flex shrink-0 cursor-pointer items-center gap-(--space-gap) rounded-sm text-fact leading-5 text-body hover:text-text", FOCUS)}>
          {link.label}
          <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" className="size-3 shrink-0 text-idle">
            <path d="m9 18 6-6-6-6" />
          </svg>
        </button>
      ) : null}
      <span className="min-w-13 shrink-0 text-right text-fact leading-5 text-idle">{time}</span>
    </div>
  );
}

/**
 * The block's state on one line. word: the state in a word (Working, Asked you, Exited, Finished); it takes the
 * state's colour for asks, failed and unseen only. detail: since when, or what it is doing. action: the one
 * thing to do next (Restart, Report, Stop). second: a quieter second action.
 */
export function StateLine({
  kind,
  status,
  word,
  detail,
  action,
  second,
  className,
}: {
  kind: PixelKind;
  status: PixelStatus;
  word: string;
  detail?: ReactNode;
  action?: { label: string; onClick: () => void };
  second?: { label: string; onClick: () => void };
  className?: string;
}) {
  const button = cn("shrink-0 cursor-pointer rounded-sm text-menu leading-4.5 hover:text-text", FOCUS);
  return (
    <div className={cn("flex min-h-(--size-row) items-center gap-(--space-gap) p-1", className)} data-status={status}>
      <PixelSymbol kind={kind} status={status} />
      <span className={cn("shrink-0 text-menu font-medium leading-4.5", statusTone(status, "text-text"))}>{word}</span>
      <span className="min-w-0 flex-1 truncate text-menu leading-4.5 text-quiet">{detail}</span>
      {action ? (
        <button type="button" onClick={action.onClick} className={cn(button, "font-medium text-text")}>
          {action.label}
        </button>
      ) : null}
      {second ? (
        <button type="button" onClick={second.onClick} className={cn(button, "text-body")}>
          {second.label}
        </button>
      ) : null}
    </div>
  );
}
