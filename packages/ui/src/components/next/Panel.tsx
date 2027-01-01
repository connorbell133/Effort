// The right panel's shell: the glass card, its tabs, and what it says while loading or when something failed.
import { Tabs } from "@base-ui/react/tabs";
import type { ReactNode } from "react";

import { cn } from "../../lib/utils";
import { Button } from "./Button";
import { IconButton } from "./Icon";

/** count: a quiet number after the label, such as the changed files. */
export type PanelTab = { key: string; label: string; count?: number };

/**
 * The panel and its tabs; each tab's content is a PanelPane. framed: a glass card of its own, for showing the
 * panel alone. Unframed it has no glass, border or corners, because it sits inside the window that supplies them.
 */
export function Panel({
  framed = false,
  tabs,
  open,
  onOpen,
  onCollapse,
  children,
}: {
  framed?: boolean;
  tabs: PanelTab[];
  open: string;
  onOpen: (tab: string) => void;
  onCollapse?: () => void;
  children: ReactNode;
}) {
  return (
    <Tabs.Root
      value={open}
      onValueChange={(value) => onOpen(String(value))}
      className={cn(
        "flex w-95 shrink-0 flex-col overflow-hidden p-(--space-pad) font-(family-name:--font-ui) text-text",
        framed ? "max-h-full rounded-panel border border-line bg-surface shadow-[0_30px_80px_var(--color-shadow)] backdrop-blur-[40px]" : "h-full",
      )}
    >
      <div className="flex h-8 shrink-0 items-center gap-4 px-(--space-pad)">
        <Tabs.List className="flex min-w-0 flex-1 items-center gap-4">
          {tabs.map((tab) => (
            <Tabs.Tab
              key={tab.key}
              value={tab.key}
              className="group flex cursor-pointer items-baseline gap-1.5 rounded-sm text-row leading-5 text-quiet outline-none hover:text-text focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-field-line data-active:text-text"
            >
              {/* The hidden bold copy holds the width, so a tab does not move the others when it opens. */}
              <span data-label={tab.label} className="inline-flex flex-col after:invisible after:h-0 after:font-semibold after:content-[attr(data-label)] group-data-active:font-semibold">
                {tab.label}
              </span>
              {tab.count !== undefined ? <span className="text-fact font-normal text-quiet">{tab.count}</span> : null}
            </Tabs.Tab>
          ))}
        </Tabs.List>
        {onCollapse ? <IconButton icon="panel" label="Close panel" onClick={onCollapse} /> : null}
      </div>
      {children}
    </Tabs.Root>
  );
}

/** One tab's content. It scrolls; `foot` stays under it, for the verdict line. */
export function PanelPane({ tab, foot, children }: { tab: string; foot?: ReactNode; children: ReactNode }) {
  return (
    <Tabs.Panel value={tab} className="flex min-h-0 flex-1 flex-col outline-none">
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">{children}</div>
      {foot}
    </Tabs.Panel>
  );
}

/** What happened, in one line; why or what to do; and at most one button. */
export function PanelMessage({ title, text, action }: { title: string; text?: string; action?: { label: string; onClick: () => void } }) {
  return (
    <div className="flex flex-col items-start gap-1.5 px-(--space-pad) pt-3.5 pb-(--space-pad)">
      <p className="text-row leading-5 text-text">{title}</p>
      {text ? <p className="pb-1.5 text-menu leading-4.5 text-quiet">{text}</p> : null}
      {action ? <Button onClick={action.onClick}>{action.label}</Button> : null}
    </div>
  );
}

const PLACEHOLDERS = [
  ["w-14", "w-75", "w-62", "w-45"],
  ["w-14", "w-67", "w-40"],
  ["w-14", "w-75", "w-55"],
];

/** Grey bars where the sections will be, while the tab loads. */
export function PanelLoading() {
  return (
    <div role="status" aria-label="Loading">
      {PLACEHOLDERS.map((bars, i) => (
        <div key={i} className="flex flex-col gap-2.5 px-(--space-pad) py-3.5">
          {bars.map((width, j) => (
            <div key={j} className={cn("max-w-full rounded-sm bg-raised", j ? "h-3" : "h-2.5", width)} />
          ))}
        </div>
      ))}
    </div>
  );
}
