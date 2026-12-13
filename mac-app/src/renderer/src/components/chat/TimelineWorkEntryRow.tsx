// Ported from t3code apps/web/src/components/chat/TimelineWorkEntryRow.tsx: approvals, MCP sign-in, errors
// with retry, reasoning traces, subagent links, viewed images, question answers and lazy detail fetches are
// dropped. A tool call is one WorkLogRow: icon, name and input, expanding to its input and output.
import { useState, type KeyboardEvent } from "react";

import type { ChatMessage } from "../../../../../../engine/node/src/shared/effort";
import { cn } from "~/lib/utils";
import { WorkLogDetails, WorkLogRow } from "./WorkLog";
import { ToolActivityIconView } from "./TimelineToolActivityIcon";
import { imageLabel, toolInputSummary } from "./MessagesTimeline.logic";
import { ImageIcon } from "lucide-react";
import { ToolImages } from "./ToolImages";

const toolCallExpandedBodyClassName =
  "max-h-64 cursor-text overflow-auto whitespace-pre-wrap break-words font-mono text-secondary-label text-(length:--font-size-code,var(--text-2xs)) leading-relaxed select-text";

export function SimpleWorkEntryRow({ workEntry }: { workEntry: ChatMessage }) {
  const [expanded, setExpanded] = useState(false);
  const tool = workEntry.tool ?? { name: "Tool", input: workEntry.text };
  const toggleExpanded = () => setExpanded((value) => !value);
  const canExpand = Boolean(tool.input.trim() || tool.output?.trim());
  const images = tool.images ?? [];
  // An image result: its file name and size, not its JSON input; the image itself when opened.
  const summary = images.length ? imageLabel(tool.input, images.reduce((n, i) => n + i.bytes, 0)) : toolInputSummary(tool.input);
  const previewText = `${tool.name} ${summary}`;

  return (
    <WorkLogRow
      data-work-entry-id={workEntry.id}
      onClick={canExpand ? toggleExpanded : undefined}
      toggle={
        canExpand
          ? {
              role: "button",
              tabIndex: 0,
              "aria-label": previewText,
              "aria-expanded": expanded,
              onKeyDown: (e: KeyboardEvent<HTMLDivElement>) => {
                if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
                  e.preventDefault();
                  toggleExpanded();
                }
              },
            }
          : undefined
      }
      icon={
        <span className="flex size-4 items-center justify-center text-icon-muted">
          <ToolActivityIconView toolName={tool.name} className="block size-4 shrink-0 stroke-2" />
        </span>
      }
      label={
        <div className="min-w-0 flex-1 overflow-hidden">
          <p className="flex min-w-0 w-full items-baseline gap-1.5 text-sm leading-relaxed">
            <span className="shrink-0 text-secondary-label">{tool.name}</span>
            {images.length ? <ImageIcon aria-label="image" className="size-3.5 shrink-0 self-center text-muted-foreground" /> : null}
            <span className={cn("min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground")} data-tool-summary>
              {summary}
            </span>
          </p>
        </div>
      }
    >
      {expanded ? (
        <WorkLogDetails>
          {images.length ? <ToolImages images={images} /> : null}
          <pre className={toolCallExpandedBodyClassName}>
            {tool.input}
            {tool.output ? `\n\n${tool.output}` : ""}
          </pre>
        </WorkLogDetails>
      ) : null}
    </WorkLogRow>
  );
}
