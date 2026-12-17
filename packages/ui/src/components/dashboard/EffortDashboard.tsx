import { WorkSourceStatus } from "../WorkSourceStatus";
import { RexIcon } from "../RexIcon";
import { openInRex } from "../../lib/openInRex";
// The effort's own page: the Board (engine/boardTui.ts) laid out as a t3code workspace page (UsagePage's header,
// breadcrumb and metrics row; settings sections and rows for the groups). Everything comes from `board --json`;
// a block row opens that block's chat.
import { Link, useNavigate } from "@tanstack/react-router";
import {
  BotIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  FileDiffIcon,
  GitMergeIcon,
  LayoutDashboardIcon,
  MessageCircleQuestionIcon,
  SendHorizontalIcon,
  ServerIcon,
  TerminalIcon,
  TicketIcon,
  VideoIcon,
  ZapIcon,
} from "lucide-react";
import { useLayoutEffect, useRef, useState, type ComponentType, type CSSProperties, type ReactNode } from "react";

import { usePageTitleUnless } from "../../hooks/usePageTitle";

import type { Block, EffortHome, InboxItem, PR, TerminalPrompt } from "../../shared/effort";
import { api, refreshEfforts, useEffortHomeState, useEfforts } from "../../lib/api";
import { sessionKind, type SessionKind } from "../../lib/effortState.logic";
import { burstConfirmationRow, watchBurstDashboard } from "../../lib/burstConfirmation";
import { actionable, staleLabel } from "../../lib/notifications.logic";
import { FileLinksContext, FilePathText } from "../../lib/fileLinks";
import { LoadError } from "../LoadError";
import { cn } from "../../lib/utils";
import { isElectron } from "../../env";
import { prStatus } from "../PrStatusIcon.logic";
import { PrStatusIcon } from "../PrStatusIcon";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "../settings/settingsLayout";
import { HarnessIcon } from "../HarnessIcon";
import { useSeenVersion, visitedAt } from "../../lib/blockSeen";
import { doneReport, unreadReports } from "../../lib/blockSeen.logic";
import { InboxCompletion } from "../InboxCompletion";
import { TopStatusIcon, useBlockTopStatus } from "../sidebar/SidebarThreadRow";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarInset } from "../ui/sidebar";
import { toastManager } from "../ui/toast";
import { errorText } from "../../lib/errorText";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
  WorkspaceBreadcrumbText,
} from "../WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { EffortViewToggle } from "../EffortViewToggle";
import { HeaderActions } from "./DashboardActions";
import { EffortBurstRecovery } from "./BurstRecovery";
import { useProfiles } from "../../hooks/useProfiles";
import { DashboardSetup } from "./DashboardSetup";
import { HandoffSection } from "./HandoffSection";
import { ClosedEffortPage } from "./ClosedEffortPage";
import { BoardObservationAge } from "./BoardObservationAge";
import { CheckoutMapSection, type CheckoutProposal } from "./CheckoutMap";
import { CheckoutChip } from "../CheckoutChip";
import { agentRows, dashboardIntro, effortKpis, engineMetric, listed, needsYou, otherBlocks, pageOf } from "./dashboard.logic";
import { STATUS_LABEL, statusIn, statusLine } from "../../shared/blockStatus";
import { needsYou as needsYouIn } from "../Sidebar.logic";
import { rowPr } from "../../lib/blocks";
import { type Stage, type WorkParent, workTree } from "../../lib/effortWork";
import { SessionNotFound } from "../LinkNotFound";
import { effortMissing } from "../../lib/linkNotFound.logic";
import { hostUnavailableCode } from "../../shared/hostUnavailable";

export const ROLE_ICON: Record<Block["role"], ComponentType<{ className?: string }>> = {
  orchestrator: BotIcon,
  agent: ZapIcon,
  service: ServerIcon,
  recorder: VideoIcon,
  shell: TerminalIcon,
  cockpit: LayoutDashboardIcon,
};

/** "4m ago", from an ISO time. */
function ago(iso: string | null, now = Date.now()) {
  if (!iso) return "—";
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86_400)}d ago`;
}

/** t3code UsagePage's Metric. */
function Metric({ label, value, tone, title }: { label: string; value: ReactNode; tone?: string; title?: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5" title={title}>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={cn("text-base font-medium text-foreground tabular-nums", tone)}>{value}</dd>
    </div>
  );
}

function Kpis({ home, lastActivity, kind }: { home: EffortHome; lastActivity: string | null; kind: SessionKind | null }) {
  const k = effortKpis(home);
  const engine = home.engine === undefined ? null : engineMetric(home.engine, kind);
  return (
    <section aria-label="At a glance">
      <dl className="grid grid-cols-3 gap-x-6 gap-y-4 px-3 py-1 sm:px-4 md:grid-cols-4 xl:grid-cols-8">
        <Metric label="Working" value={k.working} tone={k.working ? "text-info-foreground" : undefined} />
        <Metric label="Needs you" value={k.needsYou} tone={k.needsYou ? "text-warning-foreground" : undefined} />
        <Metric label="Done" value={k.done} tone={k.done ? "text-success-foreground" : undefined} />
        <Metric label="Ready to merge" value={k.mergeReady} tone={k.mergeReady ? "text-success-foreground" : undefined} />
        <Metric label="Live bursts" value={k.liveBursts} />
        <Metric label="Last activity" value={ago(lastActivity)} />
        {home.prs_at !== undefined && <Metric label="PRs checked" value={ago(home.prs_at)} />}
        {engine && <Metric label="Engine" value={engine.value} title={engine.title} tone={engine.warn ? "text-warning-foreground" : undefined} />}
      </dl>
    </section>
  );
}

/** A block's status, as the sidebar shows it; a status the sidebar leaves blank (idle, read Done) is spelled out. */
export function StatePill({ block, inbox }: { block: Block; inbox: readonly InboxItem[] }) {
  const status = useBlockTopStatus(block, needsYouIn(block, inbox), doneReport(inbox, block.id));
  if (!status) return <span className="text-xs text-muted-foreground">{STATUS_LABEL[statusIn(block, inbox)]}</span>;
  return (
    <span className={cn("inline-flex items-center gap-1 text-xs font-medium whitespace-nowrap", status.className)}>
      <TopStatusIcon
        icon={status.icon}
        className={cn("size-3", status.icon === "working" && "animate-[spin_3s_linear_infinite]")}
      />
      {status.label}
    </span>
  );
}

function OpenInRexButton({ id, name }: { id: string; name: string }) {
  return (
    <SharedTooltipTrigger
      render={
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={`Open ${name} in Rex`}
          onClick={(e) => {
            e.stopPropagation();
            void openInRex(id);
          }}
        />
      }
      label="Open in Rex"
    >
      <RexIcon />
    </SharedTooltipTrigger>
  );
}

function PrChip({ pr }: { pr: PR }) {
  const status = prStatus(pr);
  return (
    <a
      href={pr.url}
      target="_blank"
      rel="noreferrer"
      title={`${pr.title} · ${status.label}`}
      aria-label={`PR #${pr.n} ${pr.title} · ${status.label}`}
      onClick={(e) => e.stopPropagation()}
      className={cn(
        "inline-flex min-h-6 shrink-0 items-center gap-1 rounded-sm font-mono text-xs tabular-nums text-muted-foreground",
        status.color ?? "hover:text-foreground",
        "hover:underline focus-visible:underline",
      )}
    >
      <PrStatusIcon status={status} className="size-3.5" />#{pr.n}
    </a>
  );
}

const blockParams = (home: EffortHome, id: string) => ({ host: home.host, effort: home.name, block: id });

// ---------- Needs you ----------

const INBOX_ICON: Record<Exclude<InboxItem["kind"], "done">, ReactNode> = {
  ask: <MessageCircleQuestionIcon className="size-4 shrink-0 text-warning" />,
  merge: <GitMergeIcon className="size-4 shrink-0 text-violet-500" />,
};

function ReplyBox({ home, block }: { home: EffortHome; block: Block }) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const send = async () => {
    const t = text.trim();
    if (!t) return;
    setSending(true);
    try {
      await api.send(home.name, block.id, t);
      setText("");
      toastManager.add({ type: "success", title: `Sent to ${block.name}` });
    } catch (e) {
      toastManager.add({ type: "error", title: `Could not send to ${block.name}`, description: errorText(e) });
    } finally {
      setSending(false);
    }
  };
  return (
    <form
      className="w-full sm:max-w-xl"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <InputGroup>
        <InputGroupInput
          size="sm"
          value={text}
          disabled={sending}
          onChange={(e) => setText(e.currentTarget.value)}
          placeholder={`Reply to ${block.name}…`}
          aria-label={`Reply to ${block.name}`}
        />
        <InputGroupAddon align="inline-end">
          <Button type="submit" size="icon-xs" variant="ghost" aria-label="Send" disabled={!text.trim() || sending}>
            <SendHorizontalIcon />
          </Button>
        </InputGroupAddon>
      </InputGroup>
    </form>
  );
}

/**
 * A prompt the harness shows in its terminal (Codex's "Hooks need review"): its choices. The bridge presses a choice's
 * keys only while that prompt is still on the block's screen. A choice that trusts code asks once more before it presses anything.
 */
function PromptChoices({ home, block, prompt }: { home: EffortHome; block: Block; prompt: TerminalPrompt }) {
  const [arming, setArming] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const press = async (choice: TerminalPrompt["choices"][number]) => {
    if (choice.trust && arming !== choice.label) return setArming(choice.label);
    setArming(null);
    setBusy(true);
    try {
      await api.answerPrompt!(home.name, block.id, prompt.kind, choice.label);
      toastManager.add({ type: "success", title: `${choice.label}: sent to ${block.name}` });
    } catch (e) {
      toastManager.add({ type: "error", title: `Could not answer ${block.name}`, description: errorText(e) });
    } finally {
      setBusy(false);
    }
  };
  if (!api.answerPrompt) return <p className="text-xs text-muted-foreground">Answer it in {block.name}'s Terminal.</p>;
  return (
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label={`${block.name}'s choices`}>
      {prompt.choices.map((c) => (
        <Button key={c.label} size="xs" variant={c.trust && arming === c.label ? "destructive" : "outline"} disabled={busy} onClick={() => void press(c)}>
          {c.trust && arming === c.label ? `Confirm: ${c.label.toLowerCase()}` : c.label}
        </Button>
      ))}
      <span className="text-xs text-muted-foreground">or answer it in its Terminal.</span>
    </div>
  );
}

function InboxSection({ home, reports = false }: { home: EffortHome; reports?: boolean }) {
  const navigate = useNavigate();
  useSeenVersion();
  const byId = new Map(home.blocks.map((b) => [b.id, b]));
  const items = reports ? unreadReports(home.inbox, visitedAt) : needsYou(home);
  if (reports && !items.length) return null;
  const count = reports ? items.length : items.filter(actionable).length;
  return (
    <SettingsSection
      title={reports ? "Unread reports" : "Needs you"}
      titleAction={count ? <Badge variant={reports ? "secondary" : "warning"}>{count}</Badge> : null}
    >
      {items.length === 0 ? <p className="px-4 py-3 text-sm text-muted-foreground">Nothing needs you.</p> : null}
      {items.map((item) => {
        if (item.kind === "done") return <InboxCompletion key={item.id} home={home} item={item} />;
        const block = item.block ? byId.get(item.block) : undefined;
        const pr =
          item.kind === "merge" ? home.prs.find((p) => p.merge_ready && (p.block === item.block || item.title.includes(`#${p.n}`))) : undefined;
        const status = pr ? prStatus(pr) : null;
        return (
          <div key={item.id} data-slot="settings-row" className="flex gap-3 px-3 py-3 sm:px-4">
            <span className="flex h-5 items-center">{INBOX_ICON[item.kind]}</span>
            <div className="min-w-0 flex-1 space-y-2">
              <div className="flex min-w-0 items-center gap-2">
                <h3 className="min-w-0 truncate text-sm font-medium text-foreground" title={item.title}>{item.title}</h3>
                {staleLabel(item) ? <Badge variant="secondary">{staleLabel(item)}</Badge> : null}
                {block ? (
                  <Link
                    to="/$host/$effort/$block"
                    params={blockParams(home, block.id)}
                    className="shrink-0 text-xs text-muted-foreground hover:text-foreground hover:underline"
                  >
                    Open chat
                  </Link>
                ) : null}
                <span className="flex-1" />
                {item.kind === "merge" && listed(home, item.block) ? (
                  <Button
                    size="xs"
                    variant="outline"
                    render={<Link to="/$host/$effort/$block" params={blockParams(home, item.block)} search={{ panel: "changes" }} />}
                  >
                    <FileDiffIcon />
                    Changes
                  </Button>
                ) : null}
                {pr ? (
                  <Button size="xs" variant="outline" render={<a href={pr.url} target="_blank" rel="noreferrer" />} title={status?.label} className={status?.color}>
                    {status ? <PrStatusIcon status={status} /> : null}
                    Open #{pr.n}
                    <span className="sr-only"> {status?.label}</span>
                  </Button>
                ) : null}
              </div>
              <p className="max-w-3xl text-xs leading-normal text-pretty text-muted-foreground">
                {/* A file it names opens in that block's chat, in the panel's File tab. */}
                <FileLinksContext.Provider
                  value={{
                    open: (file) => void navigate({ to: "/$host/$effort/$block", params: blockParams(home, item.block!), search: { file } }),
                  }}
                >
                  <FilePathText effort={home.name} blockId={item.block} text={item.text} />
                </FileLinksContext.Provider>
              </p>
              {block && item.kind === "ask" ? (
                item.prompt ? <PromptChoices home={home} block={block} prompt={item.prompt} /> : <ReplyBox home={home} block={block} />
              ) : null}
            </div>
          </div>
        );
      })}
    </SettingsSection>
  );
}

// ---------- Blocks ----------

function BlocksSection({ home }: { home: EffortHome }) {
  const navigate = useNavigate();
  const rows = agentRows(home);
  const open = (id: string) => void navigate({ to: "/$host/$effort/$block", params: blockParams(home, id) });
  return (
    <SettingsSection
      title="Blocks"
      description="The orchestrator and every burst, nested under whoever started it. A row opens its chat."
    >
      {rows.length === 0 ? <p className="px-4 py-3 text-sm text-muted-foreground">No orchestrator or bursts.</p> : null}
      {rows.map(({ block: b, depth }) => {
        const Icon = ROLE_ICON[b.role];
        const pr = rowPr(b);
        const holds = [...b.ports.map((p) => `:${p}`), ...b.holds.filter((h) => !b.ports.some((p) => h === `:${p}`))];
        const status = statusIn(b, home.inbox);
        const now = statusLine(b, status);
        return (
          <div
            key={b.id}
            ref={burstConfirmationRow(home.name, "block", b.id)}
            data-burst-confirmation-row
            data-slot="settings-row"
            onClick={() => open(b.id)}
            style={{ "--depth": `${depth * 16}px` } as CSSProperties}
            className="group/block grid cursor-pointer grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-3 gap-y-0.5 px-3 py-2 hover:bg-black/[0.035] sm:grid-cols-[minmax(0,13rem)_6.5rem_minmax(0,1fr)_auto] sm:gap-x-4 sm:px-4 dark:hover:bg-white/[0.04]"
          >
            <div className="flex min-w-0 items-center gap-2 ps-(--depth)">
              {/* the harness it runs, as the sidebar marks it; a block whose harness is unknown keeps its role's icon */}
              {b.harness ? (
                <HarnessIcon harness={b.harness} className="size-4 text-muted-foreground" />
              ) : (
                <Icon className="size-4 shrink-0 text-muted-foreground" />
              )}
              <Link
                to="/$host/$effort/$block"
                params={blockParams(home, b.id)}
                onClick={(e) => e.stopPropagation()}
                className="min-w-0 truncate text-sm leading-6 font-medium text-foreground outline-none focus-visible:underline"
                title={b.name}
              >
                {b.name}
              </Link>
              {b.profile ? <span className="shrink-0 text-xs text-muted-foreground">{b.profile}</span> : null}
            </div>
            <StatePill block={b} inbox={home.inbox} />
            {/* Phones: name, state and PR on the first line; what it is doing below, under the name. */}
            <div className="col-span-full row-start-2 min-w-0 space-y-0.5 ps-[calc(var(--depth)+1.5rem)] sm:col-span-1 sm:row-start-auto sm:ps-0">
              <p className={cn("truncate text-xs", status === "unfinished" ? "text-warning-foreground" : "text-foreground/80")} title={now}>
                {now || "—"}
              </p>
              {b.ticket || holds.length || b.checkout ? (
                <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                  <CheckoutChip block={b} checkouts={home.checkouts} />
                  {b.ticket ? (
                    <span className="inline-flex min-w-0 items-center gap-1 truncate" title={b.ticket}>
                      <TicketIcon className="size-3 shrink-0" />
                      {b.ticket}
                    </span>
                  ) : null}
                  {holds.map((h) => (
                    <Badge key={h} size="sm" variant={h.startsWith(":") ? "info" : "outline"} className="font-mono">
                      {h}
                    </Badge>
                  ))}
                </div>
              ) : null}
            </div>
            <div className="flex items-center gap-2">
              {pr ? <PrChip pr={pr} /> : null}
              <OpenInRexButton id={b.id} name={b.name} />
            </div>
          </div>
        );
      })}
    </SettingsSection>
  );
}

// ---------- Work ----------

const STAGE_CLASS: Record<Stage, string> = {
  done: "bg-success",
  review: "bg-info",
  doing: "bg-info/45",
  todo: "bg-muted-foreground/25",
};

function Progress({ counts }: { counts: Record<Stage, number> }) {
  const total = counts.done + counts.review + counts.doing + counts.todo;
  if (!total) return null;
  return (
    <div className="flex items-center gap-2">
      <div className="flex h-1.5 w-24 overflow-hidden rounded-full bg-muted" aria-hidden>
        {(["done", "review", "doing", "todo"] as const).map((s) =>
          counts[s] ? <span key={s} className={STAGE_CLASS[s]} style={{ width: `${(counts[s] / total) * 100}%` }} /> : null,
        )}
      </div>
      <span className="text-xs whitespace-nowrap text-muted-foreground tabular-nums">
        {counts.done} done · {counts.review + counts.doing} review · {counts.todo} todo
      </span>
    </div>
  );
}

function PrLine({ pr, home, indent = false }: { pr: PR; home: EffortHome; indent?: boolean }) {
  const status = prStatus(pr);
  return (
    <div className={cn("flex min-w-0 items-center gap-2 py-0.5 text-xs", indent && "ps-6")}>
      <a href={pr.url} target="_blank" rel="noreferrer" title={status.label} className="flex min-h-6 min-w-0 flex-1 items-center gap-2 hover:text-foreground">
        <PrStatusIcon status={status} className="size-3.5" />
        <span className={cn("shrink-0 font-mono text-muted-foreground tabular-nums", status.color)}>#{pr.n}</span>
        <span className="sr-only"> {status.label}</span>
        <span className="min-w-0 truncate text-foreground/80" title={pr.title}>{pr.title}</span>
        {pr.review ? <span className="shrink-0 text-muted-foreground">{pr.review}</span> : null}
        {status.kind === "ready" ? (
          <Badge size="sm" variant="success">
            ready
          </Badge>
        ) : null}
      </a>
      {listed(home, pr.block) ? (
        <Link
          to="/$host/$effort/$block"
          params={blockParams(home, pr.block)}
          search={{ panel: "changes" }}
          className="flex min-h-6 shrink-0 items-center gap-1 text-muted-foreground hover:text-foreground hover:underline"
        >
          <FileDiffIcon className="size-3" />
          Changes
        </Link>
      ) : null}
    </div>
  );
}

/** Previous / Next under a paged list, with where it is; nothing when everything fits on one page. */
function Pager({ label, page, pages, onPage }: { label: string; page: number; pages: number; onPage: (page: number) => void }) {
  if (pages <= 1) return null;
  return (
    <nav aria-label={`${label} pages`} data-slot="settings-row" className="flex items-center justify-end gap-2 px-3 py-2 sm:px-4">
      <span className="me-auto text-xs text-muted-foreground tabular-nums" aria-live="polite">
        Page {page + 1} of {pages}
      </span>
      <Button size="xs" variant="outline" disabled={page === 0} aria-label={`Previous page of ${label}`} onClick={() => onPage(page - 1)}>
        <ChevronLeftIcon />
        Previous
      </Button>
      <Button size="xs" variant="outline" disabled={page >= pages - 1} aria-label={`Next page of ${label}`} onClick={() => onPage(page + 1)}>
        Next
        <ChevronRightIcon />
      </Button>
    </nav>
  );
}

/** Top-level Work items a page holds: a parent ticket (with its children and PRs) or a PR no ticket names. */
const WORK_PAGE = 5;
const OTHER_PRS_PAGE = 10;

function WorkSection({ home }: { home: EffortHome }) {
  const { parents, loosePrs, otherPrs } = workTree(home);
  const [page, setPage] = useState(0);
  const [otherPage, setOtherPage] = useState(0);
  const prsByUrl = new Map(home.prs.map((p) => [p.url, p]));
  const prsOf = (urls: string[]) => urls.flatMap((u) => prsByUrl.get(u) ?? []);
  const items: Array<WorkParent | PR> = [...parents, ...loosePrs];
  const shown = pageOf(items, page, WORK_PAGE);
  const shownParents = shown.items.filter((i): i is WorkParent => "ticket" in i);
  const shownLoose = shown.items.filter((i): i is PR => !("ticket" in i));
  const others = pageOf(otherPrs, otherPage, OTHER_PRS_PAGE);
  return (
    <SettingsSection title="Work" description="Parent tickets and their children's progress; PRs with CI and review.">
      <WorkSourceStatus home={home} />
      {items.length === 0 && (!home.workSources || Object.values(home.workSources).every(s => s === "ready")) ? <p className="px-4 py-3 text-sm text-muted-foreground">No tickets or PRs yet.</p> : null}
      {shownParents.map(({ ticket, children, counts }) => (
        <div key={ticket.id} data-slot="settings-row" className="space-y-1.5 px-3 py-3 sm:px-4">
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
            <TicketIcon className="size-4 shrink-0 text-muted-foreground" />
            <span className="shrink-0 font-mono text-xs text-muted-foreground">{ticket.id}</span>
            <h3 className="min-w-0 flex-1 truncate text-sm font-medium text-foreground" title={ticket.title}>{ticket.title}</h3>
            <Progress counts={counts} />
          </div>
          {prsOf(ticket.prs).map((pr) => (
            <PrLine key={pr.url} pr={pr} home={home} indent />
          ))}
          {children.map(({ ticket: c, stage }) => (
            <div key={c.id} className="ms-2 space-y-0.5 border-s border-border/65 ps-4">
              <div className="flex min-w-0 items-center gap-2 text-xs">
                <span className={cn("size-1.5 shrink-0 rounded-full", STAGE_CLASS[stage])} title={stage} />
                <span className="shrink-0 font-mono text-muted-foreground">{c.id}</span>
                <span className="min-w-0 flex-1 truncate text-foreground/80" title={c.title}>{c.title}</span>
                <span className="shrink-0 text-muted-foreground">{c.state}</span>
              </div>
              {prsOf(c.prs).map((pr) => (
                <PrLine key={pr.url} pr={pr} home={home} indent />
              ))}
            </div>
          ))}
        </div>
      ))}
      {shownLoose.length ? (
        <div data-slot="settings-row" className="space-y-1 px-3 py-3 sm:px-4">
          <h3 className="text-xs font-medium text-muted-foreground">Pull requests without a ticket</h3>
          {shownLoose.map((pr) => (
            <PrLine key={pr.url} pr={pr} home={home} />
          ))}
        </div>
      ) : null}
      <Pager label="work" page={shown.page} pages={shown.pages} onPage={setPage} />
      {otherPrs.length ? (
        // Yours in these repos, naming a ticket this effort does not work on: folded, never a MERGE item.
        <details data-slot="settings-row" className="group">
          <summary className="flex cursor-pointer list-none items-center gap-1.5 px-3 py-3 text-xs font-medium text-muted-foreground hover:text-foreground sm:px-4">
            <ChevronRightIcon className="size-3.5 transition-transform group-open:rotate-90" />
            Other PRs in these repos
            <span className="font-normal tabular-nums">{otherPrs.length}</span>
          </summary>
          <div className="space-y-1 px-3 pb-3 sm:px-4">
            {others.items.map((pr) => (
              <PrLine key={pr.url} pr={pr} home={home} />
            ))}
          </div>
          <Pager label="other PRs" page={others.page} pages={others.pages} onPage={setOtherPage} />
        </details>
      ) : null}
    </SettingsSection>
  );
}

// ---------- Services, recorders, shells ----------

function ServicesSection({ home }: { home: EffortHome }) {
  const blocks = otherBlocks(home);
  return (
    <SettingsSection title="Services and recorders">
      {blocks.length === 0 ? <p className="px-4 py-3 text-sm text-muted-foreground">No services, recorders or shells.</p> : null}
      {blocks.map((b) => {
        const Icon = ROLE_ICON[b.role];
        const holds = b.holds.filter((h) => !b.ports.some((p) => h === `:${p}`));
        return (
          <div key={b.id} data-slot="settings-row" className="flex min-w-0 items-center gap-2.5 px-3 py-2 sm:px-4">
            <Icon className="size-4 shrink-0 text-muted-foreground" />
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-center gap-2">
                <Link
                  to="/$host/$effort/$block"
                  params={blockParams(home, b.id)}
                  className="min-w-0 truncate text-sm font-medium text-foreground hover:underline"
                  title={b.name}
                >
                  {b.name}
                </Link>
                <StatePill block={b} inbox={home.inbox} />
              </div>
              {b.now ? (
                <p className="truncate text-xs text-muted-foreground" title={b.now}>
                  {b.now}
                </p>
              ) : null}
            </div>
            {b.ports.map((p) => (
              <Badge key={p} size="sm" variant="info" className="font-mono">
                :{p}
              </Badge>
            ))}
            {holds.map((h) => (
              <Badge key={h} size="sm" variant="outline" className="font-mono">
                {h}
              </Badge>
            ))}
            <OpenInRexButton id={b.id} name={b.name} />
          </div>
        );
      })}
    </SettingsSection>
  );
}

/** A plain Rex session's way to become an effort (`init`), as the sidebar offers it. */
function MakeEffortRow({ name, live }: { name: string; live: boolean }) {
  const [making, setMaking] = useState(false);
  return (
    <SettingsRow
      title="Make this an effort"
      description="Effort then keeps its blocks, bursts and PRs, and offers Sweep, Retire and Archive."
      control={
        <Button
          size="xs"
          variant="outline"
          disabled={!api.init || !live || making}
          onClick={() => {
            setMaking(true);
            api
              .init!(name)
              .then(refreshEfforts, (err: unknown) => toastManager.add({ type: "error", title: "Could not make it an effort", description: errorText(err) }))
              .finally(() => setMaking(false));
          }}
        >
          {making ? "Making it an effort…" : "Make this an effort"}
        </Button>
      }
    />
  );
}

// ---------- Page ----------

export function EffortDashboard({ host, effort }: { host: string; effort: string }) {
  const { value: home, error, errorCode, retry } = useEffortHomeState(effort);
  const portfolio = useEfforts();
  // Its portfolio row, by config name, else by session label: `init` names a made effort's config after its session.
  const summary = portfolio?.find((e) => e.name === effort && e.host === host) ??
    portfolio?.find((e) => e.session === effort && e.host === host);
  // Effort or plain Rex session: the engine's one answer on the portfolio row, the same one the sidebar and chat read.
  const kind = sessionKind(summary);
  const intro = dashboardIntro(kind);
  const dashboard = useRef<HTMLElement>(null);
  const committed = useRef<EffortHome | null>(null);
  const closed = summary?.archived || (summary && !summary.live && !summary.away) || (home && home.blocks.length === 0 && !summary?.live && !summary?.away);
  useLayoutEffect(() => { committed.current = home; }, [home]);
  useLayoutEffect(() => {
    if (dashboard.current && !closed) return watchBurstDashboard(effort, dashboard.current, () => committed.current);
  }, [effort, closed]);
  const [stamp, setStamp] = useState(0);
  const [proposal, setProposal] = useState<CheckoutProposal | null>(null);
  const profiles = useProfiles(host === "local" ? effort : null, stamp);
  // The Rex session label is what the user reads; the route keeps the config name.
  const label = home?.session ?? summary?.session ?? effort;
  const orchestrator = home?.blocks.find((b) => b.id === home.orchestrator) ?? null;
  const pageToggle = orchestrator && !summary?.isProjectLead;
  // A link to a session this host does not have (a typo, an old link): say so, not the engine's error (EFT-263).
  // An engine that is not running says so instead (EFT-277): its host's efforts are not listed while it is away.
  const missing = !home && !hostUnavailableCode(errorCode) && effortMissing(host, effort, error, portfolio);
  usePageTitleUnless(missing, label);
  if (missing) return <SessionNotFound host={host} effort={effort} />;
  // Archived, or its Rex session is gone: one state, what it left behind, and a way out.
  if (closed)
    return <ClosedEffortPage host={host} effort={effort} label={label} home={home ?? null} summary={summary} />;

  return (
    <SidebarInset ref={dashboard} className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden bg-background">
        <WorkspacePageHeader electron={isElectron} className="border-b border-border">
          <WorkspaceBreadcrumb ariaLabel="Effort breadcrumb" className="min-w-0 flex-1">
            {/* Phones keep the toggle whole: the effort's name is in the sidebar and the page title. */}
            <WorkspaceBreadcrumbItem className={cn("shrink", pageToggle && "max-sm:hidden")}>
              {/* Its tooltip names the effort first, as the chat header's does: the label is what truncates (EFT-350). */}
              <WorkspaceBreadcrumbText title={`${label} · ${host === "local" ? "This Mac" : host}`}>{label}</WorkspaceBreadcrumbText>
            </WorkspaceBreadcrumbItem>
            {pageToggle ? (
              <WorkspaceBreadcrumbItem current>
                <h1 className="sr-only">Dashboard</h1>
                <EffortViewToggle host={host} effort={effort} tab="dashboard" orchestrator={orchestrator} inbox={home!.inbox} />
              </WorkspaceBreadcrumbItem>
            ) : (
              <>
                <WorkspaceBreadcrumbSeparator />
                <WorkspaceBreadcrumbItem current>
                  <h1>
                    <WorkspaceBreadcrumbText>Dashboard</WorkspaceBreadcrumbText>
                  </h1>
                </WorkspaceBreadcrumbItem>
              </>
            )}
          </WorkspaceBreadcrumb>
          {home && !summary?.away ? <HeaderActions home={home} kind={kind} profiles={profiles} onProposal={setProposal} /> : null}
        </WorkspacePageHeader>
        {home ? (
          <SettingsPageContainer width="expanded">
            <EffortBurstRecovery effort={effort} />
            {/* The engine went away after this Board loaded: it is the last one seen, and the cause is said (EFT-277). */}
            {summary?.away || (error && hostUnavailableCode(errorCode)) ? (
              <LoadError className="mx-3 sm:mx-4" title={`Showing the last Board of ${label}`} error={error ?? `${host} is not reachable.`} retry={retry} />
            ) : null}
            <SettingsSection title={label} description={intro.description} variant="plain">
              {intro.makeEffort && summary && <MakeEffortRow name={summary.name} live={summary.live} />}
              {summary?.projectKey && <SettingsRow title={summary.projectName ?? "Project"} description="Shared context folders and burst profiles" control={<Button size="xs" variant="outline" render={<Link to="/projects/$projectKey" params={{ projectKey: summary.projectKey }} />}>Project dashboard</Button>} />}
              {orchestrator?.task && <p className="whitespace-pre-wrap px-3 py-3 text-sm sm:px-4">{orchestrator.task}</p>}
            </SettingsSection>
            <Kpis home={home} lastActivity={summary?.last_activity ?? home.at} kind={kind} />
            <BoardObservationAge revision={home.revision} />
            <InboxSection home={home} />
            <InboxSection home={home} reports />
            <BlocksSection home={home} />
            <CheckoutMapSection home={home} proposal={proposal} />
            <div className="grid grid-cols-[minmax(0,1fr)] gap-8 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
              {/* A new effort starts on the first page. */}
              <WorkSection key={`${home.host}/${home.name}`} home={home} />
              <ServicesSection home={home} />
            </div>
            {host === "local" && kind === "effort" && <DashboardSetup home={home} onEdited={() => setStamp((n) => n + 1)} />}
            <HandoffSection effort={effort} />
          </SettingsPageContainer>
        ) : (
          <SettingsPageContainer width="expanded">
            <EffortBurstRecovery effort={effort} />
            {error ? (
              <LoadError className="mx-3 sm:mx-4" title={`Could not load ${label}`} error={error} retry={retry} />
            ) : (
              <p className="px-3 text-sm text-muted-foreground sm:px-4">Loading…</p>
            )}
          </SettingsPageContainer>
        )}
      </div>
    </SidebarInset>
  );
}
