// Ported from t3code apps/web/src/components/chat/TimelineWorkGroupRows.tsx: the virtualized expanded group,
// scroll fades, viewed-image strips, live/thinking rows and working timer are dropped. A group lists its
// entries, or folds behind WorkGroupHeader's summary.
import { useState } from "react";

import type { ChatMessage } from "../../../../../../engine/node/src/shared/effort";
import { useGT } from "~/lib/i18n";
import { WorkLogButton, WorkLogList } from "./WorkLog";
import { workGroupSummary } from "./MessagesTimeline.logic";
import { ToolActivityIconView } from "./TimelineToolActivityIcon";
import { TimelineRowTimestamp } from "./TimelineRowParts";
import { SimpleWorkEntryRow } from "./TimelineWorkEntryRow";

export function WorkGroupSection({
  entries,
  collapsible,
  createdAt,
}: {
  entries: ReadonlyArray<ChatMessage>;
  collapsible: boolean;
  createdAt: string | null;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const list = (
    <WorkLogList>
      {entries.map((workEntry) => (
        <SimpleWorkEntryRow key={workEntry.id} workEntry={workEntry} />
      ))}
    </WorkLogList>
  );
  if (!collapsible) return <section aria-label={gt`Activity`}>{list}</section>;
  return (
    <section aria-label={gt`Activity`}>
      <WorkGroupHeader
        label={workGroupSummary(entries)}
        toolName={entries[0]?.tool?.name ?? ""}
        expanded={expanded}
        createdAt={createdAt}
        onToggle={() => setExpanded((value) => !value)}
      />
      {expanded ? <div className="pb-1">{list}</div> : null}
    </section>
  );
}

function WorkGroupHeader(props: {
  label: string;
  toolName: string;
  expanded: boolean;
  createdAt: string | null;
  onToggle: () => void;
}) {
  return (
    <WorkLogButton
      aria-label={props.label}
      aria-expanded={props.expanded}
      onClick={props.onToggle}
      icon={<ToolActivityIconView toolName={props.toolName} className="size-4 shrink-0 stroke-2 text-icon-muted" />}
      label={<span className="block truncate">{props.label}</span>}
      trailing={props.createdAt ? <TimelineRowTimestamp createdAt={props.createdAt} /> : undefined}
    />
  );
}
