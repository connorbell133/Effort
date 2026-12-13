// An effort's two pages, Dashboard and Orchestrator, as one segmented control at the top of both. The value is the
// route; the shown page is remembered per effort, so the effort's sidebar row opens it next time.
import { useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";

import type { Block, InboxItem } from "../../../../../engine/node/src/shared/effort";
import { cn } from "~/lib/utils";
import { doneReport } from "~/lib/blockSeen.logic";
import { needsYou } from "./Sidebar.logic";
import { TopStatusIcon, useBlockTopStatus } from "./sidebar/SidebarThreadRow";
import { ToggleGroup, ToggleGroupItem } from "./ui/toggle-group";

export type EffortTab = "dashboard" | "orchestrator";

const tabKey = (host: string, effort: string) => `rex-effort:effort-tab:${host}:${effort}`;

/** The tab last shown for the effort; the dashboard the first time. */
export function lastEffortTab(host: string, effort: string): EffortTab {
  try {
    return localStorage.getItem(tabKey(host, effort)) === "orchestrator" ? "orchestrator" : "dashboard";
  } catch {
    return "dashboard";
  }
}

export function EffortViewToggle(props: {
  host: string;
  effort: string;
  tab: EffortTab;
  orchestrator: Block;
  inbox: readonly InboxItem[];
  className?: string;
}) {
  const { host, effort, tab, orchestrator } = props;
  const navigate = useNavigate();
  const status = useBlockTopStatus(orchestrator, needsYou(orchestrator, props.inbox), doneReport(props.inbox, orchestrator.id));
  // On every shown tab, so a deep link counts too.
  useEffect(() => localStorage.setItem(tabKey(host, effort), tab), [host, effort, tab]);
  return (
    <ToggleGroup
      aria-label="Effort page"
      className={cn("shrink-0 [-webkit-app-region:no-drag]", props.className)}
      value={[tab]}
      onValueChange={(value) => {
        const next = value[0] as EffortTab | undefined;
        if (!next || next === tab) return;
        if (next === "dashboard") void navigate({ to: "/$host/$effort", params: { host, effort } });
        else void navigate({ to: "/$host/$effort/$block", params: { host, effort, block: orchestrator.id } });
      }}
    >
      <ToggleGroupItem value="dashboard">Dashboard</ToggleGroupItem>
      <ToggleGroupItem value="orchestrator" aria-label={`Orchestrator${status ? `, ${status.label}` : ""}`}>
        Orchestrator
        {status ? (
          <TopStatusIcon
            icon={status.icon}
            className={cn("size-3", status.className, status.icon === "working" && "animate-[spin_3s_linear_infinite]")}
          />
        ) : null}
      </ToggleGroupItem>
    </ToggleGroup>
  );
}
