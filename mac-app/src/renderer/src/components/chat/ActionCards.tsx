// rex-effort actions in a block's chat as cards (the effort's action log, placed by placeActions; a block's DONE / NEEDS
// YOU signal is one), in the right panel's row look: ThreadDetailsControl rows, Meta lines, the state dot
// and CI mark. A block's state is the board's now, not the action's.
import { Link } from "@tanstack/react-router";
import {
  ArchiveIcon,
  CheckCircle2Icon,
  ChevronRightIcon,
  FileTextIcon,
  FolderPlusIcon,
  GitBranchIcon,
  MessageCircleQuestionIcon,
  NotebookPenIcon,
  SendIcon,
  SparklesIcon,
  Trash2Icon,
} from "lucide-react";
import { createContext, useContext, useState, type ReactNode } from "react";

import type { ChatMessage, EffortAction, EffortHome } from "../../../../../../engine/node/src/shared/effort";
import { isActionRow } from "../../../../../../engine/node/src/shared/effortActions.logic";
import { FileLinkChip, useFileLinks } from "~/lib/fileLinks";
import { useArchived, useEffortHome, useEfforts } from "~/lib/api";
import { cn } from "~/lib/utils";
import { StateDot } from "../BlockStateDot";
import { HarnessIcon } from "../HarnessIcon";
import { ToolImageBlockContext } from "./ToolImages";
import { actionTitle, cardBlock, recipientBlock, conversationDestination, sendDirection, reportPath, sweepItems, type CardBlock } from "./ActionCards.logic";
import { prStatus } from "../PrStatusIcon.logic";
import { PrStatusIcon } from "../PrStatusIcon";
import { ThreadDetailsMeta } from "./ThreadDetailsSection";
import { ThreadDetailsControl } from "./ThreadDetailsControl";
import { THREAD_DETAILS_PANEL_ICON_CLASS, THREAD_DETAILS_PANEL_LABEL_CLASS } from "./threadDetailsPanelStyles";
import { SimpleWorkEntryRow } from "./TimelineWorkEntryRow";
import { WorkLogList } from "./WorkLog";

/** The effort whose chat this is: the cards read their blocks' live state from it. */
export const CardsHomeContext = createContext<EffortHome | null>(null);

function Card({ title, icon, children }: { title: string; icon: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={title} data-card className="rounded-xl border border-border/65 bg-card px-1 pt-1.5 pb-1.5">
      <h3 className="flex min-h-5 items-center gap-1.5 px-2.5 text-2xs font-medium text-muted-foreground select-none">
        {icon}
        {title}
      </h3>
      {children}
    </section>
  );
}

const ICON = cn(THREAD_DETAILS_PANEL_ICON_CLASS, "size-3.5");

/** A row that opens a block's chat: a live one's, or a closed one's from the archive. */
function BlockRow({ b, host, children }: { b: CardBlock; host: string; children: ReactNode }) {
  if (!b.id)
    return (
      <ThreadDetailsControl part="title" disabled>
        {children}
      </ThreadDetailsControl>
    );
  return (
    <ThreadDetailsControl
      part="title"
      render={<Link to="/$host/$effort/$block" params={{ host, effort: b.effort, block: b.id }} />}
    >
      {children}
    </ThreadDetailsControl>
  );
}

function BlockName({ b, harness }: { b: CardBlock; harness?: string | null }) {
  const h = b.live?.harness ?? harness;
  return (
    <>
      {h ? <HarnessIcon harness={h} className="mt-0.5 size-4" /> : <SparklesIcon className={THREAD_DETAILS_PANEL_ICON_CLASS} />}
      <span className={cn("min-w-0 flex-1 truncate text-left", THREAD_DETAILS_PANEL_LABEL_CLASS)}>{b.name}</span>
      {b.live ? <StateDot state={b.live.state} className="mt-1.5" /> : <span className="text-xs font-normal text-muted-foreground">closed</span>}
    </>
  );
}

/** A path as a file link when the chat knows it is a file it may open, else as text. */
function PathLink({ path, label }: { path: string | null | undefined; label: string }) {
  const links = useFileLinks();
  if (!path) return null;
  const real = links?.known?.get(path);
  return real ? (
    <FileLinkChip path={real}>{label}</FileLinkChip>
  ) : (
    <span className="inline-flex min-w-0 items-center gap-1 truncate" title={path}>
      <FileTextIcon aria-hidden className="size-3" />
      {label}
    </span>
  );
}

function Clamped({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <button
      type="button"
      onClick={() => setOpen((o) => !o)}
      aria-expanded={open}
      className={cn("min-w-0 flex-1 cursor-pointer text-left whitespace-pre-wrap", !open && "line-clamp-3")}
    >
      {text}
    </button>
  );
}

function SentCard({ action, current, title }: { action: Extract<EffortAction, { action: "send" }>; current: EffortHome | null; title: string }) {
  const viewing = useContext(ToolImageBlockContext);
  const { received, endpoint, self } = sendDirection(action, current, viewing);
  const summary = useEfforts()?.find(e => e.host === endpoint?.host && e.name === endpoint.effort);
  const local = current && current.name === endpoint?.effort && current.host === endpoint.host;
  const other = useEffortHome(!local && summary ? summary.name : null);
  const home = local ? current : other?.host === endpoint?.host ? other : null;
  const live = recipientBlock(home?.blocks, endpoint?.block ?? "");
  const archive = useArchived(home && !live && endpoint?.block ? home : null);
  const closed = recipientBlock(archive, endpoint?.block ?? "");
  const destination = endpoint ? conversationDestination(endpoint, home, summary, live ?? closed) : null;
  const route = !self && destination?.route;
  const label = destination?.label ?? (action.by === "app" ? "Effort app" : action.by === "board" ? "Board" : "Sender unknown");
  const session = destination?.session ?? "Received in this conversation";
  const status = self ? "This conversation" : closed ? "Archived" : endpoint && !route ? "Conversation unavailable" : null;
  const content = <>
    <span className="shrink-0 text-muted-foreground">{received ? "From" : "To"}</span>
    <span className="min-w-0 flex-1 text-left">
      <span className="block truncate">{label}</span>
      <span className="block truncate text-xs font-normal text-muted-foreground">{session}</span>
    </span>
    {status && <span className="shrink-0 text-xs font-normal text-muted-foreground">{status}</span>}
    {live && <StateDot state={live.state} className="mt-1.5" />}
    {route && <ChevronRightIcon aria-hidden className={ICON} />}
  </>;
  return (
    <Card title={received ? "Received" + (action.cut ? " (cut)" : "") : title} icon={<SendIcon className="size-3" />}>
      <ThreadDetailsControl part="title" disabled={!route} render={route ? <Link to="/$host/$effort/$block" params={route} /> : undefined}>
        {content}
      </ThreadDetailsControl>
      <ThreadDetailsMeta className="items-start"><Clamped text={action.text} /></ThreadDetailsMeta>
    </Card>
  );
}

function ActionCard({ a, home }: { a: EffortAction; home: EffortHome | null }) {
  const host = home?.host ?? "local";
  // In the chat of the block that signalled, the card says what it did; "Needs you" and "Done" are for whoever it told.
  const viewing = useContext(ToolImageBlockContext); // the block whose chat this is
  const own = (a.action === "done" || a.action === "ask") && a.block === viewing;
  const title = actionTitle(a, own) + (a.cut ? " (cut)" : "");
  switch (a.action) {
    case "burst": {
      const b = cardBlock(home, a.effort, a.block, a.name);
      const status = b.pr ? prStatus(b.pr) : null;
      return (
        <Card title={title} icon={<SparklesIcon className="size-3" />}>
          <BlockRow b={b} host={host}>
            <BlockName b={b} harness={a.harness} />
          </BlockRow>
          <ThreadDetailsMeta>
            {a.profile ? <span className="shrink-0">{a.profile}</span> : null}
            {a.branch ? (
              <span className="flex min-w-0 items-center gap-0.5 truncate font-mono">
                <GitBranchIcon className="size-3 shrink-0" />
                {a.branch}
              </span>
            ) : null}
            <span className="flex-1" />
            {b.pr && status ? (
              <span className={cn("flex shrink-0 items-center gap-0.5 tabular-nums", status.color)} title={status.label}>
                <PrStatusIcon status={status} className="size-3" />#{b.pr.n}
                <span className="sr-only"> {status.label}</span>
              </span>
            ) : null}
          </ThreadDetailsMeta>
          {a.brief || a.report ? (
            <ThreadDetailsMeta className="gap-3">
              <PathLink path={a.brief} label="Brief" />
              <PathLink path={a.report} label="Report" />
            </ThreadDetailsMeta>
          ) : null}
        </Card>
      );
    }
    case "send":
      return <SentCard title={title} action={a} current={home} />;
    case "retire": {
      const b = cardBlock(home, a.effort, a.block, a.name);
      return (
        <Card title={title} icon={<ArchiveIcon className="size-3" />}>
          <BlockRow b={b} host={host}>
            <BlockName b={b} />
          </BlockRow>
          {a.screen ? (
            <ThreadDetailsMeta>
              <PathLink path={a.screen} label="Saved screen" />
            </ThreadDetailsMeta>
          ) : null}
        </Card>
      );
    }
    case "sweep": {
      const items = sweepItems(a);
      return (
        <Card title={title} icon={<Trash2Icon className="size-3" />}>
          {items.length === 0 ? <ThreadDetailsMeta className="ps-2.5">Nothing to sweep.</ThreadDetailsMeta> : null}
          {items.map((i, n) => (
            <div key={n} className="flex min-h-6 min-w-0 items-baseline gap-2 px-2.5 text-xs">
              <span className={cn("w-16 shrink-0 text-muted-foreground", i.kind === "kept" && "text-warning")}>{i.kind}</span>
              {i.block ? (
                <Link
                  to="/$host/$effort/$block"
                  params={{ host, effort: a.effort, block: i.block }}
                  className="min-w-0 truncate font-medium text-foreground/80 hover:underline"
                >
                  {i.label}
                </Link>
              ) : (
                <span className="min-w-0 truncate font-mono text-foreground/80" title={i.label}>
                  {i.label}
                </span>
              )}
              {i.detail ? <span className="min-w-0 flex-1 truncate text-muted-foreground">{i.detail}</span> : null}
            </div>
          ))}
        </Card>
      );
    }
    case "done":
    case "ask": {
      const b = cardBlock(home, a.effort, a.block, a.name);
      const report = reportPath(a);
      return (
        <div data-signal-card={a.action} data-signal-own={own || undefined} data-via={a.via ?? undefined}>
          <Card
            title={title}
            icon={
              a.action === "done" ? (
                <CheckCircle2Icon className={cn("size-3", own ? "text-muted-foreground" : "text-success")} />
              ) : (
                <MessageCircleQuestionIcon className={cn("size-3", own ? "text-muted-foreground" : "text-warning")} />
              )
            }
          >
            {own ? null : (
              <BlockRow b={b} host={host}>
                <BlockName b={b} />
              </BlockRow>
            )}
            <ThreadDetailsMeta className="items-start">
              {report ? <PathLink path={report} label={report.split("/").pop()!} /> : <Clamped text={a.text} />}
            </ThreadDetailsMeta>
          </Card>
        </div>
      );
    }
    case "archive":
    case "note":
    case "new": {
      const icon = a.action === "archive" ? <ArchiveIcon className={ICON} /> : a.action === "note" ? <NotebookPenIcon className={ICON} /> : <FolderPlusIcon className={ICON} />;
      const label =
        a.action === "archive"
          ? `${a.session}: ${a.closed.length} block${a.closed.length === 1 ? "" : "s"}`
          : a.action === "note"
            ? (a.text ?? `note ${a.cleared}`)
            : a.session;
      return (
        <Card title={title} icon={null}>
          <ThreadDetailsControl part="title" render={<Link to="/$host/$effort" params={{ host, effort: a.effort }} />}>
            {icon}
            <span className="line-clamp-2 min-w-0 flex-1 text-left whitespace-normal">{label}</span>
          </ThreadDetailsControl>
          {a.action === "new" && a.repo ? (
            <ThreadDetailsMeta>
              <span className="min-w-0 truncate font-mono">{a.repo}</span>
            </ThreadDetailsMeta>
          ) : null}
        </Card>
      );
    }
  }
}

/** A tool call that ran rex-effort actions: its cards in order, the call itself (command, output) under them; an action
 * no call of this chat ran (the app, the Board): its card alone. */
export function ActionCards({ message }: { message: ChatMessage }) {
  const home = useContext(CardsHomeContext);
  return (
    <div className="flex flex-col gap-1.5 pb-2" data-action-cards>
      {(message.tool?.actions ?? []).map((a, i) => (
        <ActionCard key={i} a={a} home={home} />
      ))}
      {isActionRow(message) ? null : (
        <WorkLogList>
          <SimpleWorkEntryRow workEntry={message} />
        </WorkLogList>
      )}
    </div>
  );
}
