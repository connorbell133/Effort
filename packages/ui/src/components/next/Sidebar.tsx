// The sidebar: one project's Team lead and efforts, with their bursts nested one step. This file is the look
// only; what it shows comes in as rows (Sidebar.logic), from sample data in the gallery or from SidebarLive.
import { type ReactNode, useState } from "react";

import effortWordmark from "../../assets/effort-wordmark.svg";
import { cn } from "../../lib/utils";
import { AskCard, ReplyField } from "./AskCard";
import { Menu, MenuCaption, MenuCheckItem, MenuDivider, MenuItem, MenuPopup, MenuTrigger } from "./Floating";
import { Icon, IconButton } from "./Icon";
import { FoldLine, type FoldOpen, ZoneLabel } from "./Labels";
import { SearchField } from "./SearchField";
import type { SidebarRow } from "./Sidebar.logic";
import { MoreButton, TreeRow } from "./TreeRow";

const FOCUS = "outline-none focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-field-line";
/** A quiet line in a group, lined up with the burst names. */
const LINE = "py-1.75 pr-(--space-pad) pl-[calc(var(--space-pad)+var(--space-indent)+1rem+var(--space-gap))] text-menu leading-5";

export type SidebarProjectChoice = { key: string; name: string; note?: string };

/**
 * framed: a glass card of its own, for showing the sidebar alone. Unframed it sits inside the window, fills its
 * height and the rows scroll. summary: what needs you across the project; empty when nothing does.
 * elsewhere: another project needs you (the counts are in the picker). children: the Team lead's group, the
 * efforts zone, then the efforts. footer: pinned to the bottom.
 */
export function Sidebar({
  framed = false,
  project,
  projects,
  onProject,
  summary,
  elsewhere = false,
  search,
  onSearch,
  children,
  footer,
  className,
}: {
  framed?: boolean;
  project: string;
  projects: readonly SidebarProjectChoice[];
  onProject: (key: string) => void;
  summary?: string;
  elsewhere?: boolean;
  search: string;
  onSearch: (text: string) => void;
  children: ReactNode;
  footer?: ReactNode;
  className?: string;
}) {
  return (
    <nav
      aria-label="Efforts"
      className={cn(
        "flex w-83 shrink-0 flex-col p-(--space-pad) font-(family-name:--font-ui)",
        framed ? "rounded-panel border border-line bg-surface shadow-[0_30px_80px_var(--color-shadow)] backdrop-blur-[40px]" : "h-full min-h-0",
        className,
      )}
    >
      <div className="flex h-8 shrink-0 items-center px-(--space-pad)">
        <span role="img" aria-label="Effort" className="block aspect-[5089/1495] h-4.25 shrink-0 bg-text" style={{ mask: `url("${effortWordmark}") center / contain no-repeat` }} />
      </div>
      <div className="flex shrink-0 flex-col gap-0.5 px-(--space-pad) pt-2.5 pb-(--space-pad)">
        <Menu>
          <MenuTrigger className={cn("flex max-w-full cursor-pointer items-center gap-1.5 self-start rounded-sm text-left", FOCUS)}>
            <span className="min-w-0 truncate text-title font-semibold leading-5.5 text-text">{project}</span>
            <Icon name="chevron-down" className="text-mark" />
            {elsewhere ? <span role="img" aria-label="Another project needs you" className="size-1.5 shrink-0 rounded-full bg-needs-you" /> : null}
          </MenuTrigger>
          <MenuPopup width={260}>
            <MenuCaption label="Projects" />
            {projects.map((p) => (
              <MenuItem key={p.key} label={p.name} note={p.note} onClick={() => onProject(p.key)} />
            ))}
          </MenuPopup>
        </Menu>
        {summary ? <p className="text-menu leading-4.5 text-quiet">{summary}</p> : null}
      </div>
      <SearchField className="shrink-0" value={search} onChange={(event) => onSearch(event.target.value)} />
      <div className={cn("mt-1.5 flex flex-col", !framed && "min-h-0 flex-1 overflow-y-auto")}>{children}</div>
      {footer ? <div className="flex shrink-0 flex-col gap-1.5 pt-5">{footer}</div> : null}
    </nav>
  );
}

/** The line between the Team lead and the efforts, with the filter and the new-effort button. */
export function EffortsZone({ topLevel, onTopLevel, onNewEffort }: { topLevel: boolean; onTopLevel: (on: boolean) => void; onNewEffort?: () => void }) {
  return (
    <ZoneLabel
      label="Efforts"
      actions={
        <>
          <Menu>
            <MenuTrigger render={<IconButton icon="filter" label={topLevel ? "Filter bursts, set" : "Filter bursts"} lit={topLevel} />} />
            <MenuPopup width={210} side="right">
              <MenuCaption label="Show" />
              <MenuCheckItem label="Top-level bursts only" checked={topLevel} onCheckedChange={onTopLevel} />
              <MenuDivider />
              <MenuItem label="Reset to defaults" onClick={() => onTopLevel(false)} />
            </MenuPopup>
          </Menu>
          {onNewEffort ? <IconButton icon="add" label="New effort" onClick={onNewEffort} /> : null}
        </>
      }
    />
  );
}

export type SidebarAction = { label: string; danger?: boolean; onClick: () => void } | "divider";

/**
 * An effort or the Team lead, and under it (while open) its bursts, then one line that shows its finished
 * bursts or its shells. state: "loading" while its board is not here. notice: something that went wrong, with
 * the one way on. revealed: a search is on, so finished bursts and shells show without the fold line.
 * actions: a row's menu; none gives the row no menu button. onReply: a typed answer to a row's question.
 */
export function SidebarGroup({
  row,
  open,
  onToggle,
  onOpen,
  selected,
  rows = [],
  finished = [],
  shells = [],
  state = "ready",
  notice,
  revealed = false,
  actions,
  onReply,
}: {
  row: SidebarRow;
  open: boolean;
  onToggle: () => void;
  onOpen: (row: SidebarRow) => void;
  /** The id of the block open in the main pane. */
  selected: string | null;
  rows?: readonly SidebarRow[];
  finished?: readonly SidebarRow[];
  shells?: readonly SidebarRow[];
  state?: "ready" | "loading";
  notice?: { text: string; action: { label: string; onClick: () => void } };
  revealed?: boolean;
  actions?: (row: SidebarRow) => SidebarAction[];
  onReply?: (row: SidebarRow, text: string) => void;
}) {
  const [fold, setFold] = useState<FoldOpen>("none");
  const menu = (r: SidebarRow) => {
    const items = actions?.(r) ?? [];
    if (!items.length) return undefined;
    return (
      <Menu>
        <MenuTrigger render={<MoreButton label={`More actions for ${r.name}`} />} />
        <MenuPopup width={200} side="right">
          {items.map((a, i) => (a === "divider" ? <MenuDivider key={i} /> : <MenuItem key={a.label} label={a.label} danger={a.danger} onClick={a.onClick} />))}
        </MenuPopup>
      </Menu>
    );
  };
  const tree = (r: SidebarRow, nested: boolean) => (
    <TreeRow
      key={r.id ?? r.name}
      kind={r.kind}
      status={r.status}
      name={r.name}
      note={r.note}
      owner={r.owner}
      port={r.port}
      pullRequest={r.pullRequest}
      harness={r.harness}
      nested={nested}
      selected={r.id !== null && r.id === selected}
      onOpen={() => onOpen(r)}
      menu={menu(r)}
      {...(nested ? {} : { fold: { open, onToggle } })}
    />
  );
  const burst = (r: SidebarRow) =>
    r.ask ? (
      <AskCard key={r.id} name={r.name} harness={r.harness} question={r.ask.question} onOpen={() => onOpen(r)}>
        {r.ask.reply && onReply ? <ReplyField onSend={(text) => onReply(r, text)} /> : null}
      </AskCard>
    ) : (
      tree(r, true)
    );
  return (
    <>
      {tree(row, false)}
      {open ? (
        <>
          {notice ? (
            <p role="alert" className={cn(LINE, "flex items-baseline gap-(--space-gap) text-failed")}>
              <span className="min-w-0 flex-1">{notice.text}</span>
              <button type="button" onClick={notice.action.onClick} className={cn("shrink-0 cursor-pointer rounded-sm font-medium text-text", FOCUS)}>
                {notice.action.label}
              </button>
            </p>
          ) : null}
          {state === "loading" && !notice ? <p className={cn(LINE, "text-quiet")}>Loading…</p> : null}
          {rows.map(burst)}
          {state === "ready" && !revealed && !rows.length && !finished.length && !shells.length ? <p className={cn(LINE, "text-quiet")}>No bursts yet</p> : null}
          {revealed ? (
            [...finished, ...shells].map(burst)
          ) : (
            <>
              <FoldLine
                finished={finished.length ? `${finished.length} finished` : ""}
                shells={shells.length ? `${shells.length} ${shells.length === 1 ? "shell" : "shells"}` : ""}
                open={fold}
                onOpen={setFold}
              />
              {fold === "finished" ? finished.map(burst) : fold === "shells" ? shells.map(burst) : null}
            </>
          )}
        </>
      ) : null}
    </>
  );
}
