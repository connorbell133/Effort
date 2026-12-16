// Ported from t3code apps/web/src/components/chat/MessagesTimeline.tsx: LegendList virtualization, the
// minimap, find, citations, history paging, folds, approvals and the activity announcer are dropped. The
// row frames, lanes, per-kind spacing, work-log blocks, empty state and footer inset stay; a plain
// scroller follows the end while it is scrolled to the end. A chat holds its tail: scrolling near the top (or
// "Earlier messages") loads the page before it, and the rows in view stay where they were.
import ChatMarkdown from "../ChatMarkdown";
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { LoaderCircleIcon } from "lucide-react";

import type { ChatMessage } from "../../shared/effort";
import { clearLeadDelivery, refreshChat } from "../../lib/chat";
import type { PendingSend } from "../../lib/chat.logic";
import { T, useGT } from "../../lib/i18n";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { deriveTimelineRows, elapsed, historyMarker, reuseRows, withoutHint, type TimelineRow } from "./MessagesTimeline.logic";
import { TimelineSystemDivider } from "./TimelineSystemDivider";
import { SentMessageRow } from "./SentMessageRow";
import { UserMessageRow } from "./TimelineUserMessageRow";
import { AssistantTimelineRow } from "./TimelineAssistantRows";
import { WorkGroupSection } from "./TimelineWorkGroupRows";
import { WorkLogBlock } from "./WorkLog";
import { ActionCards } from "./ActionCards";

const TIMELINE_LIST_FADE_HEADER = <div className="h-[var(--workspace-titlebar-scroll-fade-height)]" />;
const AT_END_PX = 24;
/** How near the top a scroll back loads the earlier page. */
const EARLIER_PX = 600;
const NO_PENDING: PendingSend[] = [];

export function MessagesTimeline({
  messages,
  author,
  emptyText,
  contentInsetEnd,
  earlier = 0,
  onEarlier,
  marker = false,
  pending = NO_PENDING,
  onRetry,
  onDiscard,
  working = null,
}: {
  /** Set while the agent works: what it is doing now (the block's own line) and when this turn began. */
  working?: { now: string; since: string | null } | null;
  /** null while loading. */
  messages: ReadonlyArray<ChatMessage> | null;
  author: string;
  emptyText?: string;
  /** Room under the last row for the composer that floats over the timeline. */
  contentInsetEnd: number;
  /** Messages before the first one held. */
  earlier?: number;
  /** Load the page before; resolves once it is held. */
  onEarlier?: () => Promise<void>;
  /** Mark the top once everything is loaded: where the conversation starts, or that earlier history is missing. */
  marker?: boolean;
  /** Sent from here, not in the transcript yet. */
  pending?: ReadonlyArray<PendingSend>;
  onRetry?: (key: string) => void;
  onDiscard?: (key: string) => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  const prevRows = useRef<TimelineRow[]>([]);
  // Rows equal to the last render's keep their objects, so the memoized rows below skip.
  const rows = useMemo(() => (prevRows.current = reuseRows(prevRows.current, deriveTimelineRows(messages ?? []))), [messages]);
  // While an earlier page loads: the distance from the content's bottom, kept when the page lands above.
  const fromBottom = useRef<number | null>(null);
  const showEarlier = () => {
    const el = scroller.current;
    if (!el || !onEarlier || fromBottom.current !== null) return;
    fromBottom.current = el.scrollHeight - el.scrollTop;
    void onEarlier().finally(() => requestAnimationFrame(() => (fromBottom.current = null)));
  };

  // oxlint-disable-next-line -- follows the end after each commit while the reader is at the end
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (fromBottom.current !== null) el.scrollTop = el.scrollHeight - fromBottom.current;
    else if (atEnd.current) el.scrollTop = el.scrollHeight;
  }, [messages, pending, contentInsetEnd]);

  // A row that changes height after it is on screen (file links resolving, code highlighting, an image) must not move
  // what the reader is looking at: the first row in view keeps its place, and at the end the end is followed.
  const anchor = useRef<{ el: Element; top: number } | null>(null);
  const markAnchor = (el: HTMLElement) => {
    const frames = el.querySelectorAll(":scope > .messages-timeline-row-frame");
    const edge = el.getBoundingClientRect().top;
    let lo = 0;
    let hi = frames.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (frames[mid]!.getBoundingClientRect().bottom > edge) hi = mid;
      else lo = mid + 1;
    }
    const f = frames[lo];
    anchor.current = f ? { el: f, top: f.getBoundingClientRect().top } : null;
  };
  const loading = messages === null;
  const top = marker ? historyMarker(earlier, messages) : null;
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const observer = new ResizeObserver(() => {
      const a = anchor.current;
      if (atEnd.current) el.scrollTop = el.scrollHeight;
      else if (a?.el.isConnected) {
        const moved = a.el.getBoundingClientRect().top - a.top;
        if (Math.abs(moved) >= 1) el.scrollTop += moved;
      }
    });
    for (const child of el.children) observer.observe(child);
    return () => observer.disconnect();
  }, [rows, pending, loading, !!working]);

  if (messages === null) return <TimelineSkeleton contentInsetEnd={contentInsetEnd} />;

  if (rows.length === 0 && pending.length === 0) {
    return (
      <div
        className="relative flex h-full min-h-0 items-center justify-center ps-(--chat-lane-inset-start) pe-(--chat-lane-inset-end)"
        style={{ paddingBottom: contentInsetEnd }}
      >
        <p className="text-sm text-muted-foreground">
          {emptyText ?? <T>Send a message to start the conversation.</T>}
        </p>
      </div>
    );
  }

  return (
    <div className="relative h-full min-h-0">
      <div
        ref={scroller}
        tabIndex={-1}
        data-workspace-focus-default
        onScroll={(event) => {
          const el = event.currentTarget;
          atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < AT_END_PX;
          markAnchor(el);
          if (earlier > 0 && el.scrollTop < EARLIER_PX) showEarlier();
        }}
        className="messages-timeline-scroll topbar-scroll-fade h-full min-h-0 overflow-x-hidden overflow-y-auto overscroll-y-contain [overflow-anchor:none]"
      >
        {TIMELINE_LIST_FADE_HEADER}
        {earlier > 0 ? (
          <div className="flex justify-center pb-4">
            <Button size="xs" variant="ghost-muted" data-timeline-earlier={earlier} onClick={showEarlier}>
              <T>Earlier messages</T>
            </Button>
          </div>
        ) : null}
        {top ? (
          <p data-timeline-start className="pb-4 text-center text-xs text-muted-foreground">
            {top}
          </p>
        ) : null}
        {rows.map((row) => (
          <div key={row.id} className="messages-timeline-row-frame">
            <div className="chat-content-lane overflow-x-clip" data-timeline-root="true">
              <TimelineRowContent row={row} author={author} />
            </div>
          </div>
        ))}
        {pending.map((p) => (
          <div key={p.key} className="messages-timeline-row-frame">
            <div className="chat-content-lane overflow-x-clip" data-timeline-root="true">
              <PendingSendRow send={p} onRetry={onRetry} onDiscard={onDiscard} />
            </div>
          </div>
        ))}
        {working ? (
          <div className="messages-timeline-row-frame">
            <div className="chat-content-lane overflow-x-clip" data-timeline-root="true">
              <WorkingLine now={working.now} since={working.since} />
            </div>
          </div>
        ) : null}
        <div className="relative min-h-4 overflow-clip">
          <div aria-hidden style={{ height: contentInsetEnd }} />
          <div aria-hidden className="h-3 sm:h-4" />
        </div>
      </div>
    </div>
  );
}

const TimelineRowContent = memo(function TimelineRowContent({ row, author }: { row: TimelineRow; author: string }) {
  return (
    <div
      className={cn(
        row.kind === "work" || row.kind === "actions"
          ? undefined
          : row.kind === "message" && row.groupedWithNext
            ? "pb-1"
            : row.kind === "system" || row.kind === "raw" || row.kind === "output" || row.kind === "thinking" || row.message.role === "assistant"
              ? "pb-2"
              : "pb-4",
        row.kind === "message" && row.message.role === "assistant" ? "group/assistant" : null,
      )}
      data-timeline-row-id={row.id}
      data-timeline-row-kind={row.kind}
      data-message-id={row.kind === "message" ? row.message.id : undefined}
      data-message-role={row.kind === "message" ? row.message.role : undefined}
    >
      {row.kind === "work" ? (
        <WorkLogBlock>
          <WorkGroupSection entries={row.entries} collapsible={row.collapsible} createdAt={row.createdAt} />
        </WorkLogBlock>
      ) : null}
      {row.kind === "actions" ? <ActionCards message={row.message} /> : null}
      {row.kind === "message" && row.message.role === "user" ? <UserMessageRow row={row} /> : null}
      {row.kind === "sent" && row.message.sender ? <SentMessageRow message={row.message} sender={row.message.sender} /> : null}
      {row.kind === "message" && row.message.role === "assistant" ? (
        <AssistantTimelineRow row={row} author={author} />
      ) : null}
      {row.kind === "system" ? <TimelineSystemDivider label={row.message.text} /> : null}
      {row.kind === "output" ? (
        <details className="px-1 text-muted-foreground">
          <summary className="cursor-pointer select-none text-2xs">command output</summary>
          <pre className="mt-1 max-h-96 overflow-auto rounded-md bg-muted/40 p-2 font-mono text-2xs leading-snug whitespace-pre">
            {row.message.text}
          </pre>
        </details>
      ) : null}
      {row.kind === "thinking" ? (
        // The agent's running summary of what it is doing: quieter than an answer, as the terminal shows it.
        <div className="px-1 text-sm text-muted-foreground [&_*]:text-muted-foreground">
          <ChatMarkdown text={row.message.text} />
        </div>
      ) : null}
      {row.kind === "raw" ? (
        <p
          className="truncate px-1 font-mono text-2xs text-muted-foreground/70"
          title={row.message.text}
        >
          {row.message.text}
        </p>
      ) : null}
    </div>
  );
});

/** A message sent from here that the transcript has not recorded: sending, queued for the agent, or failed. */
function PendingSendRow({ send, onRetry, onDiscard }: { send: PendingSend; onRetry?: (key: string) => void; onDiscard?: (key: string) => void }) {
  const gt = useGT();
  const row = useMemo(
    () =>
      ({
        kind: "message",
        id: send.key,
        message: { id: send.key, role: "user", text: send.text, at: null },
        groupedWithPrevious: false,
        groupedWithNext: false,
      }) as const,
    [send.key, send.text],
  );
  return (
    <div className="pb-4" data-timeline-row-kind="message" data-message-role="user" data-pending-send={send.state}>
      <UserMessageRow
        row={row}
        status={
          send.binding ? (
            <span className="flex flex-wrap items-center gap-2 text-muted-foreground" role="status">
              {send.state === "checking" ? "Delivery unconfirmed. Your message is saved." : "Waiting for the recorded message."}
              <Button size="xs" variant="outline" onClick={() => void refreshChat(send.binding!.block)}>Check conversation</Button>
              <Button size="xs" variant="ghost-muted" onClick={() => void clearLeadDelivery({ ...send, binding: send.binding! })}>Clear saved delivery</Button>
            </span>
          ) : send.state === "failed" ? (
            <span className="flex items-center gap-2 text-destructive" role="alert">
              <span className="min-w-0 truncate" title={send.error}>
                {gt`Not sent`}
                {send.error ? `: ${send.error}` : ""}
              </span>
              <Button size="xs" variant="outline" onClick={() => onRetry?.(send.key)}>
                <T>Retry</T>
              </Button>
              <Button size="xs" variant="ghost-muted" onClick={() => onDiscard?.(send.key)}>
                <T>Discard</T>
              </Button>
            </span>
          ) : (
            <span className="text-muted-foreground" aria-live="polite">
              {send.state === "checking" ? <>Checking delivery… <Button size="xs" variant="outline" onClick={() => onRetry?.(send.key)}>Check conversation</Button></> :
                send.state === "sending" ? gt`Sending…` : gt`Queued`}
            </span>
          )
        }
      />
    </div>
  );
}

/** A chat whose messages have not come yet: the shape of one, never a blank pane. */
/**
 * The agent is working: a line at the end of the chat, in the family of the timeline's other status lines. How long
 * this turn has run, and the block's own word on what it is doing now.
 */
function WorkingLine({ now, since }: { now: string; since: string | null }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, []);
  const ran = since ? elapsed(Date.now() - Date.parse(since)) : "";
  now = withoutHint(now);
  return (
    <div
      role="status"
      data-timeline-working
      className="mx-auto flex w-full min-w-0 max-w-(--chat-content-max-width) items-center gap-1.5 px-1 pt-1 pb-2 text-xs text-muted-foreground"
    >
      <LoaderCircleIcon aria-hidden className="size-3.5 shrink-0 animate-spin text-info-foreground motion-reduce:animate-none" />
      <span className="shrink-0 font-medium text-foreground/80">
        <T>Working</T>
      </span>
      {ran ? <span className="shrink-0 tabular-nums">{ran}</span> : null}
      {now ? <span className="min-w-0 truncate text-muted-foreground/70">{now}</span> : null}
    </div>
  );
}

function TimelineSkeleton({ contentInsetEnd }: { contentInsetEnd: number }) {
  return (
    <div className="relative flex h-full min-h-0 flex-col justify-end overflow-hidden" style={{ paddingBottom: contentInsetEnd }} aria-busy="true" data-timeline-skeleton="">
      <div className="chat-content-lane flex flex-col gap-4 pb-4">
        {["ms-auto w-2/5", "w-4/5", "w-3/5", "ms-auto w-1/3", "w-2/3"].map((c) => (
          <div key={c} className={cn("h-12 animate-pulse rounded-2xl bg-muted/60", c)} />
        ))}
      </div>
    </div>
  );
}
