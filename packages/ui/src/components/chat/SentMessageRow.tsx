// A user turn that Effort or another block typed into this block (ChatMessage.sender): the harness records it as the
// person's, so without its sender it was a "You" bubble holding a role prompt or a nudge (EFT-68). It reads as what it
// is instead: left-aligned, headed by who sent it and why, and a kickoff or handoff folded to its first line.
import { Link } from "@tanstack/react-router";
import { ChevronRightIcon, SendIcon } from "lucide-react";
import { useContext, useId, useState } from "react";

import effortMark from "../../assets/effort-mark.svg";
import { useEfforts } from "../../lib/api";
import { cn } from "../../lib/utils";
import ChatMarkdown from "../ChatMarkdown";
import type { ChatMessage, MessageSender } from "../../shared/effort";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { CardsHomeContext } from "./ActionCards";
import { conversationDestination, recipientBlock } from "./ActionCards.logic";
import { MessageCopyButton } from "./MessageCopyButton";
import { sentFolded, sentLabel, sentPreview } from "./SentMessageRow.logic";
import { formatTimestamp, formatTimestampTooltip } from "./TimelineRowParts";

/** The sending block as this chat names it now ("Team Lead"), with a link to its conversation when it is live. */
function useSenderBlock(sender: MessageSender) {
  const home = useContext(CardsHomeContext);
  const summaries = useEfforts();
  if (sender.kind !== "block" || !home) return null;
  const endpoint = { host: home.host, effort: sender.effort, block: sender.block, name: sender.name };
  const summary = summaries?.find((e) => e.host === home.host && e.name === sender.effort);
  const block = home.name === sender.effort ? recipientBlock(home.blocks, sender.block) : undefined;
  return conversationDestination(endpoint, home, summary, block);
}

export function SentMessageRow({ message, sender }: { message: ChatMessage; sender: MessageSender }) {
  const { text } = message;
  const from = useSenderBlock(sender);
  const label = sentLabel(sender, from?.label);
  const foldable = sentFolded(sender, text);
  const [open, setOpen] = useState(false);
  const body = useId();
  const icon =
    sender.kind === "effort" ? (
      <span aria-hidden className="size-3 shrink-0 bg-current" style={{ mask: `url("${effortMark}") center / contain no-repeat` }} />
    ) : (
      <SendIcon aria-hidden className="size-3 shrink-0" />
    );
  return (
    <section
      aria-label={label}
      data-sent-message={sender.kind === "effort" ? sender.purpose : "block"}
      className="group min-w-0 rounded-xl border border-border/65 bg-card px-3 py-2"
    >
      <div className="flex min-h-5 min-w-0 items-center gap-1.5 text-2xs font-medium text-muted-foreground">
        {icon}
        {from?.route ? (
          <Link to="/$host/$effort/$block" params={from.route} className="min-w-0 truncate hover:text-foreground hover:underline">
            {label}
          </Link>
        ) : (
          <span className="min-w-0 truncate">{label}</span>
        )}
        <span className="flex-1" />
        <span className="flex shrink-0 items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 pointer-coarse:opacity-100">
          {message.at ? (
            <SharedTooltipTrigger render={<span className="tabular-nums" />} label={formatTimestampTooltip(message.at)}>
              {formatTimestamp(message.at)}
            </SharedTooltipTrigger>
          ) : null}
          <MessageCopyButton text={text} variant="ghost" />
        </span>
      </div>
      {foldable ? (
        <>
          <button
            type="button"
            aria-expanded={open}
            aria-controls={body}
            onClick={() => setOpen((o) => !o)}
            className="mt-1 flex w-full min-w-0 cursor-pointer items-start gap-1 rounded-md text-left text-sm text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/70"
          >
            <ChevronRightIcon aria-hidden className={cn("mt-0.5 size-3.5 shrink-0 transition-transform", open && "rotate-90")} />
            <span className={cn("min-w-0 flex-1", !open && "truncate")}>{open ? "Hide" : sentPreview(text)}</span>
          </button>
          {open ? (
            <div id={body} dir="auto" className="mt-1 min-w-0 text-sm wrap-anywhere">
              <ChatMarkdown text={text} />
            </div>
          ) : null}
        </>
      ) : (
        <div dir="auto" className="mt-1 min-w-0 text-sm wrap-anywhere">
          <ChatMarkdown text={text} />
        </div>
      )}
    </section>
  );
}
