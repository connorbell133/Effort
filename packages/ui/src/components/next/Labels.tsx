// The lines that head or close a group of rows: the zone label, the fold line and a panel's section head.
import type { ReactNode } from "react";

import { cn } from "../../lib/utils";
import { IconButton } from "./Icon";

/**
 * A hairline and a quiet label over a zone of the sidebar or panel. actions: the controls at its right, such as
 * the filter button and the plus. fold: the zone folds, and the label row is its toggle.
 */
export function ZoneLabel({
  label,
  actions,
  fold,
  className,
}: {
  label: string;
  actions?: ReactNode;
  fold?: { open: boolean; onToggle: () => void };
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col gap-2.5 px-(--space-pad) pt-2.5", fold && !fold.open && "pb-2", className)}>
      <div className="h-px bg-line" />
      <div className="flex h-4 items-center gap-(--space-gap)">
        <h3 className="min-w-0 flex-1 truncate text-fact font-medium leading-4 text-quiet">{label}</h3>
        {actions}
        {fold ? (
          <IconButton
            icon={fold.open ? "chevron-down" : "chevron-right"}
            label={fold.open ? `Hide ${label}` : `Show ${label}`}
            aria-expanded={fold.open}
            onClick={fold.onToggle}
          />
        ) : null}
      </div>
    </div>
  );
}

export type FoldOpen = "none" | "finished" | "shells";

/**
 * The toggles for an effort's finished bursts and its shells, on one line. Only one list shows at a time, so
 * neither toggle moves: opening one closes the other. The open one is lit; the labels never change.
 * finished, shells: the counts as text ("4 finished"); empty hides that toggle.
 */
export function FoldLine({
  finished = "",
  shells = "",
  open,
  onOpen,
  className,
}: {
  finished?: string;
  shells?: string;
  open: FoldOpen;
  onOpen: (next: FoldOpen) => void;
  className?: string;
}) {
  const toggle = (which: "finished" | "shells", text: string) => (
    <button
      type="button"
      aria-expanded={open === which}
      onClick={() => onOpen(open === which ? "none" : which)}
      className={cn(
        "cursor-pointer whitespace-nowrap rounded-sm text-row leading-5 outline-none hover:text-text focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-field-line",
        open === which ? "text-text" : "text-quiet",
      )}
    >
      {text}
    </button>
  );
  if (!finished && !shells) return null;
  return (
    <div
      className={cn(
        "flex items-center gap-(--space-gap) py-1.75 pr-(--space-pad) pl-[calc(var(--space-pad)+var(--space-indent)+1rem+var(--space-gap))]",
        className,
      )}
    >
      {finished ? toggle("finished", finished) : null}
      {finished && shells ? (
        <span aria-hidden className="text-row leading-5 text-quiet">
          ·
        </span>
      ) : null}
      {shells ? toggle("shells", shells) : null}
    </div>
  );
}

/** A section's head inside the panel: the title, a quiet fact beside it, and one text action at the right. */
type SectionAction = { label: string; onClick: () => void };

export function SectionHead({
  title,
  note,
  action,
  className,
}: {
  title: string;
  note?: ReactNode;
  /** One quiet action at the right, or a few. */
  action?: SectionAction | SectionAction[];
  className?: string;
}) {
  return (
    <div className={cn("flex items-baseline gap-(--space-gap) px-(--space-pad) pt-(--space-pad) pb-1", className)}>
      <h3 className="shrink-0 text-menu font-semibold leading-4.5 text-text">{title}</h3>
      <span className="min-w-0 flex-1 truncate text-fact leading-4.5 text-quiet">{note}</span>
      {[action ?? []].flat().map((a) => (
        <button
          key={a.label}
          type="button"
          onClick={a.onClick}
          className="shrink-0 cursor-pointer rounded-sm text-fact font-medium leading-4.5 text-body outline-none hover:text-text focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-field-line"
        >
          {a.label}
        </button>
      ))}
    </div>
  );
}
