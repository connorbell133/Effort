import { WorkSourceStatus } from "../WorkSourceStatus";
import { RexIcon } from "../RexIcon";
import { openInRex } from "~/lib/openInRex";
// Ported from t3code apps/web/src/components/chat/RightPanelSurfaceContent.tsx: its surfaces (browser, terminal, diff,
// files, devices, side chats, PRs) are replaced by the effort's four: Inbox, Work, Blocks, Bursts. Rows are t3code's
// thread details rows (ThreadDetailsSection, ThreadDetailsControl, the PR row's title + meta layout from
// ThreadDetailsPrRow.tsx); PR rows link out instead of opening a PR surface.
import { Link } from "@tanstack/react-router";
import {
  ChevronRightIcon,
  FileDiffIcon,
  GitBranchIcon,
  GitMergeIcon,
  LayoutDashboardIcon,
  MessageCircleQuestionIcon,
  ServerIcon,
  TerminalIcon,
  TicketIcon,
  VideoIcon,
  ZapIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import type { ArchivedBlock, Block, EffortHome, InboxItem, PR } from "../../../../../../engine/node/src/shared/effort";
import { useArchived } from "~/lib/api";
import { FilePathText } from "~/lib/fileLinks";
import { workPrs } from "~/lib/effortWork";
import { blockHierarchy, finished, isAgent, rowPr } from "~/lib/blocks";
import { useProfiles } from "~/hooks/useProfiles";
import { CollapsibleSectionHeader } from "../ui/collapsible-section-header";
import { cn } from "~/lib/utils";
import { StateDot, StatusDot } from "../BlockStateDot";
import { statusIn, statusLine } from "../../../../../../engine/node/src/shared/blockStatus";
import { Badge } from "../ui/badge";
import { ScrollArea } from "../ui/scroll-area";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import { prStatus } from "../PrStatusIcon.logic";
import { PrStatusIcon } from "../PrStatusIcon";
import { InboxCompletion, InboxNotificationActions } from "../InboxCompletion";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { useSeenVersion, notificationArchived, notificationRead } from "~/lib/blockSeen";
import { filterNotifications, type NotificationFilters } from "~/lib/blockSeen.logic";
import { staleLabel } from "~/lib/notifications.logic";
import { ThreadDetailsMeta, ThreadDetailsSection } from "./ThreadDetailsSection";
import { THREAD_DETAILS_PANEL_ICON_CLASS, THREAD_DETAILS_PANEL_LABEL_CLASS } from "./threadDetailsPanelStyles";

export type EffortPanelSurface = "inbox" | "work" | "blocks" | "bursts";

function EmptyRow({ children }: { children: ReactNode }) {
  return <p className="px-2.5 py-1.5 text-xs text-muted-foreground">{children}</p>;
}

/** Opens the block's chat on its Changes tab. */
function ChangesLink({ home, id }: { home: EffortHome; id: string }) {
  return (
    <ThreadDetailsControl
      part="meta"
      className="shrink-0"
      render={<Link to="/$host/$effort/$block" params={{ host: home.host, effort: home.name, block: id }} search={{ panel: "changes" }} />}
    >
      <FileDiffIcon className="size-3" />
      Changes
    </ThreadDetailsControl>
  );
}

/** ThreadDetailsPrRow's detail layout: the title wraps to two lines, #n and status below it. */
function PrRow({ pr, home }: { pr: PR; home: EffortHome }) {
  const status = prStatus(pr);
  return (
    <div className="pb-1.5">
      <ThreadDetailsControl
        part="title"
        render={<a href={pr.url} target="_blank" rel="noreferrer" />}
        aria-label={`#${pr.n} ${pr.title} · ${status.label}`}
        title={status.label}
      >
        <PrStatusIcon status={status} />
        <span className="line-clamp-2 min-w-0 flex-1 whitespace-normal text-left leading-4.5">{pr.title}</span>
      </ThreadDetailsControl>
      <ThreadDetailsMeta>
        <span className={cn("shrink-0 tabular-nums", status.color)} title={status.label}>#{pr.n}</span>
        {pr.review ? <span className="min-w-0 truncate">{pr.review}</span> : null}
        <span className="flex-1" />
        {pr.block ? <ChangesLink home={home} id={pr.block} /> : null}
        {status.kind === "ready" ? (
          <Badge size="sm" variant="success">
            ready
          </Badge>
        ) : null}
      </ThreadDetailsMeta>
    </div>
  );
}

/** A row that opens a block's chat. */
function BlockLink({ home, id, children, current }: { home: EffortHome; id: string; children: ReactNode; current?: boolean }) {
  return (
    <ThreadDetailsControl
      part="title"
      aria-current={current ? "page" : undefined}
      className={cn(current && "!bg-black/[0.035] dark:!bg-white/[0.08]")}
      render={<Link to="/$host/$effort/$block" params={{ host: home.host, effort: home.name, block: id }} />}
    >
      {children}
    </ThreadDetailsControl>
  );
}

function OpenInRex({ id }: { id: string }) {
  return (
    <SharedTooltipTrigger
      render={<ThreadDetailsControl part="icon" aria-label="Open in Rex" onClick={() => void openInRex(id)} />}
      label="Open in Rex"
    >
      <RexIcon />
    </SharedTooltipTrigger>
  );
}

const INBOX_ICON: Record<Exclude<InboxItem["kind"], "done">, ReactNode> = {
  ask: <MessageCircleQuestionIcon className={cn(THREAD_DETAILS_PANEL_ICON_CLASS, "text-warning")} />,
  merge: <GitMergeIcon className={cn(THREAD_DETAILS_PANEL_ICON_CLASS, "text-violet-500")} />,
};

const INBOX_SECTIONS: Array<[InboxItem["kind"], string]> = [
  ["ask", "Questions"],
  ["merge", "Merge decisions"],
  ["done", "Completion reports"],
];

const NOTIFICATION_FILTERS = [
  { key: "read", label: "Read status", options: [["all", "All"], ["unread", "Unread"], ["read", "Read"]] },
  { key: "archive", label: "Archive status", options: [["active", "Active"], ["archived", "Archived"], ["all", "All"]] },
  { key: "kind", label: "Notification type", options: [["all", "All types"], ["done", "Completion"], ["ask", "Question"], ["merge", "Merge"]] },
] as const;

function InboxSurface({ home }: { home: EffortHome }) {
  const [filters, setFilters] = useState<NotificationFilters>({ read: "all", archive: "active", kind: "all" });
  useSeenVersion();
  const shown = filterNotifications(home.inbox, filters,
    (item) => notificationRead(home, item), (item) => notificationArchived(home, item));
  return (
    <>
      <div className="grid grid-cols-3 gap-1 px-2.5 pt-2 pb-1">
        {NOTIFICATION_FILTERS.map(({ key, label, options }) => (
          <label key={key} className="min-w-0 text-2xs text-muted-foreground">
            {label}
            <Select value={filters[key]} onValueChange={(value) => {
              if (options.some(([id]) => id === value)) setFilters((previous) => ({ ...previous, [key]: value }));
            }}>
              <SelectTrigger size="compact" className="w-full min-w-0" aria-label={label}>
                <SelectValue>{options.find(([id]) => id === filters[key])?.[1]}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="start" alignItemWithTrigger={false}>
                {options.map(([value, title]) => <SelectItem key={value} value={value}>{title}</SelectItem>)}
              </SelectPopup>
            </Select>
          </label>
        ))}
      </div>
      {shown.length === 0 ? (
        <EmptyRow>{home.inbox.length === 0 ? "No notifications yet." : "No notifications match these filters. Change Archive status to find archived notifications."}</EmptyRow>
      ) : null}
      {INBOX_SECTIONS.map(([kind, title]) => {
        const items = shown.filter((item) => item.kind === kind);
        if (!items.length) return null;
        return (
          <ThreadDetailsSection key={kind} headingId={`inbox-${kind}`} title={title}>
            <div>
              {items.map((item) => {
                if (item.kind === "done") return <InboxCompletion key={item.id} home={home} item={item} />;
                const row = (
                  <>
                    {INBOX_ICON[item.kind]}
                    <span className="line-clamp-2 min-w-0 flex-1 whitespace-normal text-left leading-4.5">{item.title}</span>
                  </>
                );
                return (
                  <div key={item.id} className="pb-1.5">
                    {item.block ? (
                      <BlockLink home={home} id={item.block}>
                        {row}
                      </BlockLink>
                    ) : (
                      <ThreadDetailsControl part="title" disabled>
                        {row}
                      </ThreadDetailsControl>
                    )}
                    <ThreadDetailsMeta className="items-start">
                      <span className="line-clamp-3 min-w-0 flex-1 whitespace-normal">
                        <FilePathText effort={home.name} blockId={item.block} text={item.text} />
                      </span>
                      {item.kind === "merge" && item.block ? <ChangesLink home={home} id={item.block} /> : null}
                    </ThreadDetailsMeta>
                    <ThreadDetailsMeta>
                      <span>{notificationRead(home, item) ? "Read" : "Unread"}</span>
                      {staleLabel(item) ? <span>{staleLabel(item)}</span> : null}
                    </ThreadDetailsMeta>
                    <InboxNotificationActions home={home} item={item} />
                  </div>
                );
              })}
            </div>
          </ThreadDetailsSection>
        );
      })}
    </>
  );
}

function WorkSurface({ home }: { home: EffortHome }) {
  const { prsByUrl, loosePrs, otherPrs } = workPrs(home);
  if (home.tickets.length === 0 && home.prs.length === 0) return <>
    <WorkSourceStatus home={home} />
    {(!home.workSources || Object.values(home.workSources).every(s => s === "ready")) && <EmptyRow>No tickets or PRs yet.</EmptyRow>}
  </>;
  return (
    <>
      <WorkSourceStatus home={home} />
      <ThreadDetailsSection headingId="work-tickets" title="Tickets">
        <div>
          {home.tickets.map((t) => (
            <div key={t.id} className={cn("pb-1", t.parent && "ms-4 border-s border-border/65")}>
              <div className="flex h-8 min-w-0 items-center gap-2.5 px-2.5 text-[13px] font-medium text-foreground/80">
                <TicketIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} />
                <span className={cn("min-w-0 flex-1 truncate", THREAD_DETAILS_PANEL_LABEL_CLASS)}>{t.title}</span>
                <span className="shrink-0 text-xs font-normal text-muted-foreground">{t.state}</span>
              </div>
              {t.prs.map((url) => {
                const pr = prsByUrl.get(url);
                return pr ? <PrRow key={url} pr={pr} home={home} /> : null;
              })}
            </div>
          ))}
        </div>
      </ThreadDetailsSection>
      <ThreadDetailsSection headingId="work-prs" title="Pull requests">
        <div>
          {loosePrs.map((pr) => (
            <PrRow key={pr.url} pr={pr} home={home} />
          ))}
          <OtherPrs prs={otherPrs} home={home} />
        </div>
      </ThreadDetailsSection>
    </>
  );
}

/** Yours in these repos, naming a ticket this effort does not work on: folded, never a MERGE item. */
function OtherPrs({ prs, home }: { prs: PR[]; home: EffortHome }) {
  const [open, setOpen] = useState(false);
  if (!prs.length) return null;
  return (
    <>
      <div className="h-8 px-0.5">
        <CollapsibleSectionHeader
          expanded={open}
          tone="muted"
          onClick={() => setOpen((o) => !o)}
          accessory={<span className="font-normal tabular-nums">{prs.length}</span>}
        >
          Other PRs in these repos
        </CollapsibleSectionHeader>
      </div>
      {open ? prs.map((pr) => <PrRow key={pr.url} pr={pr} home={home} />) : null}
    </>
  );
}

const ROLE_SECTIONS: Array<[Block["role"], string, ReactNode]> = [
  ["service", "Services", <ServerIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} />],
  ["recorder", "Recorders", <VideoIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} />],
  ["shell", "Shells", <TerminalIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} />],
  ["cockpit", "Board", <LayoutDashboardIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} />],
];

function BlocksSurface({ home, current }: { home: EffortHome; current: string | null }) {
  if (!home.blocks.some((b) => ROLE_SECTIONS.some(([role]) => role === b.role)))
    return <EmptyRow>No services, recorders or shells.</EmptyRow>;
  return ROLE_SECTIONS.map(([role, title, icon]) => (
    <ThreadDetailsSection key={role} headingId={`blocks-${role}`} title={title}>
      <div>
        {home.blocks
          .filter((b) => b.role === role)
          .map((b) => {
            const holds = b.holds.filter((h) => !b.ports.some((p) => h === `:${p}`));
            return (
              <div key={b.id} className="pb-1.5">
                <div className="flex min-w-0 items-center gap-1 pe-1">
                  <div className="min-w-0 flex-1">
                    <BlockLink home={home} id={b.id} current={b.id === current}>
                      {icon}
                      <span className={cn("min-w-0 flex-1 truncate text-left", THREAD_DETAILS_PANEL_LABEL_CLASS)}>{b.name}</span>
                      <StateDot state={b.state} />
                    </BlockLink>
                  </div>
                  <OpenInRex id={b.id} />
                </div>
                {b.ports.length || holds.length ? (
                  <ThreadDetailsMeta className="flex-wrap gap-1">
                    {b.ports.map((port) => (
                      <Badge key={port} size="sm" variant="info" className="font-mono">
                        :{port}
                      </Badge>
                    ))}
                    {holds.map((h) => (
                      <Badge key={h} size="sm" variant="outline" className="font-mono">
                        {h}
                      </Badge>
                    ))}
                  </ThreadDetailsMeta>
                ) : null}
                {b.now ? (
                  <ThreadDetailsMeta>
                    <span className="min-w-0 truncate">{b.now}</span>
                  </ThreadDetailsMeta>
                ) : null}
              </div>
            );
          })}
      </div>
    </ThreadDetailsSection>
  ));
}

type BurstChildren = ReturnType<typeof blockHierarchy>["childrenOf"];

function BurstRow({ home, b, depth, current, childrenOf }: { home: EffortHome; b: Block; depth: number; current: string | null; childrenOf: BurstChildren }) {
  const pr = rowPr(b);
  const status = pr ? prStatus(pr) : null;
  const state = statusIn(b, home.inbox);
  return (
    <>
      <div className="pb-1" style={{ paddingInlineStart: depth * 16 }}>
        <BlockLink home={home} id={b.id} current={b.id === current}>
          <ZapIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} />
          <span className={cn("min-w-0 flex-1 truncate text-left", THREAD_DETAILS_PANEL_LABEL_CLASS)}>{b.name}</span>
          <StatusDot status={state} />
        </BlockLink>
        <ThreadDetailsMeta>
          {b.profile ? <span className="shrink-0">{b.profile}</span> : null}
          <span className={cn("min-w-0 flex-1 truncate", state === "unfinished" && "text-warning")}>
            {statusLine(b, state)}
          </span>
          {pr && status ? (
            <span className={cn("flex shrink-0 items-center gap-0.5 tabular-nums", status.color)} title={status.label}>
              <PrStatusIcon status={status} className="size-3" />#{pr.n}
              <span className="sr-only"> {status.label}</span>
            </span>
          ) : null}
        </ThreadDetailsMeta>
      </div>
      {childrenOf(b.id).map((c) => (
        <BurstRow childrenOf={childrenOf} key={c.id} home={home} b={c} depth={depth + 1} current={current} />
      ))}
    </>
  );
}

/** The open burst's own details: finish mode, checks, what is left, its PRs and child bursts. */
function BurstDetails({ home, block, childrenOf }: { home: EffortHome; block: Block; childrenOf: BurstChildren }) {
  // An archived parent is outside the live tree. Its children also appear at the top of that tree.
  const kids = block.state === "closed"
    ? home.blocks.filter(b => isAgent(b) && b.parent === block.id)
    : childrenOf(block.id);
  return (
    <ThreadDetailsSection headingId="burst-details" title={block.name} separated={false}>
      <div>
        <div className="flex h-8 min-w-0 items-center gap-2.5 px-2.5 text-[13px] font-medium text-foreground/80">
          <GitBranchIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} />
          <span className="min-w-0 flex-1 truncate">
            {block.profile ?? "no profile"}
            {block.until ? <span className="font-normal text-muted-foreground"> · until {block.until}</span> : null}
          </span>
          <StatusDot status={statusIn(block, home.inbox)} />
        </div>
        {block.checks.length ? (
          <ThreadDetailsMeta className="flex-wrap gap-1 pb-1">
            {block.checks.map((check) => (
              <Badge key={check} size="sm" variant="outline">
                {check}
              </Badge>
            ))}
          </ThreadDetailsMeta>
        ) : null}
        {block.unfinished && statusIn(block, home.inbox) === "unfinished" ? (
          <ThreadDetailsMeta className="items-start pb-1 text-warning">
            <span className="min-w-0 whitespace-normal">Unfinished: {block.unfinished}</span>
          </ThreadDetailsMeta>
        ) : null}
        {block.task ? (
          <ThreadDetailsMeta className="items-start pb-1.5">
            <span className="line-clamp-3 min-w-0 whitespace-normal">{block.task}</span>
          </ThreadDetailsMeta>
        ) : null}
        <BurstConfig home={home} block={block} />
        {block.prs.map((pr) => (
          <PrRow key={pr.url} pr={pr} home={home} />
        ))}
        {kids.map((c) => (
          <BurstRow childrenOf={childrenOf} key={c.id} home={home} b={c} depth={0} current={null} />
        ))}
      </div>
    </ThreadDetailsSection>
  );
}

/** What the burst was started with: its profile's harness, model, skills and prompt, its folder, branch, brief and report. */
function BurstConfig({ home, block }: { home: EffortHome; block: Block }) {
  const profile = useProfiles(home.name, 0)?.find((p) => p.name === block.profile) ?? null;
  const file = (path: string | null) => (path ? <FilePathText effort={home.name} blockId={block.id} text={path} /> : null);
  const rows: [string, ReactNode][] = [
    ["Profile", block.profile],
    ["Harness", profile ? <code className="font-mono text-2xs">{profile.command}</code> : null],
    ["Model", profile ? [profile.model, profile.effort].filter(Boolean).join(" · ") || "the harness's default" : null],
    ["Finish", block.until ? `until ${block.until}${block.checks.length ? ` (${block.checks.join(", ")})` : ""}` : null],
    ["Skills", profile?.skills.join(", ") || null],
    ["Prompt", profile?.prompt ?? null],
    ["Folder", block.cwd || null],
    ["Branch", block.branch],
    ["Brief", file(block.brief)],
    ["Report", file(block.report)],
  ];
  const shown = rows.filter(([, value]) => value);
  if (!shown.length) return null;
  return (
    <details className="group px-2.5 pb-1.5 text-xs" data-burst-config>
      <summary className="flex h-7 cursor-pointer list-none items-center gap-1 text-muted-foreground hover:text-foreground">
        <ChevronRightIcon className="size-3.5 transition-transform group-open:rotate-90" />
        Config
      </summary>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 pt-1 pl-4.5">
        {shown.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="min-w-0 [overflow-wrap:anywhere]">{value}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

/** A burst whose block is closed (retired, swept, or closed in Rex): read-only chat, its PRs. */
function ArchivedBurstRow({ home, a, current }: { home: EffortHome; a: ArchivedBlock; current: string | null }) {
  const pr = a.prs[0];
  const status = pr ? prStatus(pr) : null;
  return (
    <div className="pb-1">
      <BlockLink home={home} id={a.id} current={a.id === current}>
        <ZapIcon className={cn(THREAD_DETAILS_PANEL_ICON_CLASS, "opacity-60")} />
        <span className={cn("min-w-0 flex-1 truncate text-left text-muted-foreground", THREAD_DETAILS_PANEL_LABEL_CLASS)}>{a.name}</span>
      </BlockLink>
      <ThreadDetailsMeta>
        {a.profile ? <span className="shrink-0">{a.profile}</span> : null}
        <span className="min-w-0 flex-1 truncate">
          closed {new Date(a.closed_at).toLocaleString([], { dateStyle: "short", timeStyle: "short" })}
        </span>
        {pr && status ? (
          <span className={cn("flex shrink-0 items-center gap-0.5 tabular-nums", status.color)} title={status.label}>
            {status.kind === "merged" ? <PrStatusIcon status={status} className="size-3" /> : null}#{pr.n}
            <span className="sr-only"> {status.label}</span>
          </span>
        ) : null}
      </ThreadDetailsMeta>
    </div>
  );
}

function BurstsSurface({ home, block }: { home: EffortHome; block: Block | null }) {
  const { childrenOf } = blockHierarchy(home.blocks.filter(isAgent));
  const topLevel = childrenOf(null);
  const archived = (useArchived(home) ?? []).filter(isAgent);
  const [completedOpen, setCompletedOpen] = useState(false);
  const isBurst = block?.role === "agent";
  const current = block?.id ?? null;
  // A tree is Completed once nothing in it runs; a finished parent of a working child stays up top.
  const settled = (b: Block): boolean => finished(b, home.inbox) && childrenOf(b.id).every(settled);
  const running = topLevel.filter((b) => !settled(b));
  const done = topLevel.filter(settled);
  const completed = done.length + archived.length;
  return (
    <>
      {isBurst ? <BurstDetails childrenOf={childrenOf} home={home} block={block} /> : null}
      <ThreadDetailsSection headingId="bursts-all" title="All bursts" separated={isBurst}>
        <div>
          {running.length === 0 ? <EmptyRow>No bursts running.</EmptyRow> : null}
          {running.map((b) => (
            <BurstRow childrenOf={childrenOf} key={b.id} home={home} b={b} depth={0} current={current} />
          ))}
          {completed ? (
            <>
              <div className="h-8 px-0.5">
                <CollapsibleSectionHeader
                  expanded={completedOpen}
                  tone="muted"
                  onClick={() => setCompletedOpen((o) => !o)}
                  accessory={<span className="font-normal tabular-nums">{completed}</span>}
                >
                  Completed
                </CollapsibleSectionHeader>
              </div>
              {completedOpen ? (
                <>
                  {done.map((b) => (
                    <BurstRow childrenOf={childrenOf} key={b.id} home={home} b={b} depth={0} current={current} />
                  ))}
                  {archived.map((a) => (
                    <ArchivedBurstRow key={a.id} home={home} a={a} current={current} />
                  ))}
                </>
              ) : null}
            </>
          ) : null}
        </div>
      </ThreadDetailsSection>
    </>
  );
}

export function RightPanelSurfaceContent(props: { surface: EffortPanelSurface; home: EffortHome; block: Block | null }) {
  const { home, block } = props;
  return (
    <ScrollArea scrollFade className="min-h-0 flex-1">
      <div className="pb-4">
        {props.surface === "inbox" ? (
          <InboxSurface home={home} />
        ) : props.surface === "work" ? (
          <WorkSurface home={home} />
        ) : props.surface === "blocks" ? (
          <BlocksSurface home={home} current={block?.id ?? null} />
        ) : (
          <BurstsSurface home={home} block={block} />
        )}
      </div>
    </ScrollArea>
  );
}
