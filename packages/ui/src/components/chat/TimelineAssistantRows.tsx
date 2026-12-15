// Ported from t3code apps/web/src/components/chat/TimelineAssistantRows.tsx: read aloud, citations, fork,
// reply, status badges, plans, HTML renders and MCP apps are dropped. The prose row and its hover meta
// (copy, time) stay; the meta shows under the last of consecutive assistant messages.
import { cn } from "../../lib/utils";
import ChatMarkdown from "../ChatMarkdown";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import type { TimelineRow } from "./MessagesTimeline.logic";
import { MessageCopyButton } from "./MessageCopyButton";
import { MessageAuthorHeading, formatTimestamp, formatTimestampTooltip } from "./TimelineRowParts";

export function AssistantTimelineRow({
  row,
  author,
}: {
  row: Extract<TimelineRow, { kind: "message" }>;
  /** The block's name, read out as the message author. */
  author: string;
}) {
  const { message } = row;
  return (
    <div className="relative min-w-0 px-1 py-0.5">
      <MessageAuthorHeading>{author}</MessageAuthorHeading>
      <div data-thread-find-text="true">
        <ChatMarkdown text={message.text.trim() ? message.text : "(empty response)"} />
      </div>
      {row.groupedWithNext ? null : (
        <div
          className={cn(
            "mt-1.5 flex items-center gap-2 text-xs tabular-nums transition-opacity duration-200",
            "opacity-0 pointer-coarse:opacity-100 focus-within:opacity-100 group-hover/assistant:opacity-100",
          )}
        >
          {message.text.trim() ? <MessageCopyButton text={message.text} variant="ghost" /> : null}
          {message.at ? (
            <SharedTooltipTrigger
              render={<p className="text-muted-foreground text-xs tabular-nums" />}
              label={formatTimestampTooltip(message.at)}
            >
              {formatTimestamp(message.at)}
            </SharedTooltipTrigger>
          ) : null}
        </div>
      )}
    </div>
  );
}
