// The page of an effort whose Rex session is gone, or that was archived: one state, what it left behind (its last
// handoff, its chats read only, from the archive) and, for a gone one, a way out (archive it, or back to its project).
import { Link } from "@tanstack/react-router";
import { ArchiveIcon, ArrowLeftIcon } from "lucide-react";
import { useState } from "react";

import type { EffortHome, EffortSummary } from "../../../../../../engine/node/src/shared/effort";
import { useArchived } from "~/lib/api";
import { EFFORT_STATE_LABEL, effortState, goneReason } from "~/lib/effortState.logic";
import { isElectron } from "../../env";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "../settings/settingsLayout";
import { Button } from "../ui/button";
import { SidebarInset } from "../ui/sidebar";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem, WorkspaceBreadcrumbSeparator, WorkspaceBreadcrumbText } from "../WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { HandoffSection } from "./HandoffSection";
import { UpkeepDialog } from "./DashboardActions";
import { EffortBurstRecovery } from "./BurstRecovery";
import { BoardObservationAge } from "./BoardObservationAge";

const when = (iso: string) => new Date(iso).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });

export function ClosedEffortPage({ host, effort, label, home, summary }: {
  host: string;
  effort: string;
  label: string;
  home: EffortHome | null;
  summary: Pick<EffortSummary, "live" | "archived" | "session" | "problems" | "projectKey" | "projectName"> | undefined;
}) {
  const state = summary ? effortState(summary) : "gone";
  const chats = useArchived(home);
  const [archiving, setArchiving] = useState(false);
  const ordered = [...(chats ?? [])].sort((a, b) => Number(b.role === "orchestrator") - Number(a.role === "orchestrator"));
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden bg-background">
        <WorkspacePageHeader electron={isElectron} className="border-b border-border">
          <WorkspaceBreadcrumb ariaLabel="Effort breadcrumb" className="min-w-0 flex-1">
            <WorkspaceBreadcrumbItem className="shrink">
              <WorkspaceBreadcrumbText title={host === "local" ? "This Mac" : host}>{label}</WorkspaceBreadcrumbText>
            </WorkspaceBreadcrumbItem>
            <WorkspaceBreadcrumbSeparator />
            <WorkspaceBreadcrumbItem current>
              <h1>
                <WorkspaceBreadcrumbText>{EFFORT_STATE_LABEL[state]}</WorkspaceBreadcrumbText>
              </h1>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>
        </WorkspacePageHeader>
        <SettingsPageContainer width="expanded">
          <EffortBurstRecovery effort={effort} />
          <SettingsSection
            title={label}
            description={
              state === "archived" && summary?.archived
                ? `Archived ${when(summary.archived)}. Its last handoff and its chats, read only, are below and under the effort in the sidebar.`
                : `${summary ? goneReason(summary) : "Session gone."} Nothing runs here any more. Its last handoff and its chats, read only, are below.`
            }
            variant="plain"
          >
            {state === "gone" || summary?.projectKey ? (
              <div className="flex flex-wrap gap-2 px-3 py-3 sm:px-4">
                {state === "gone" ? (
                  <Button size="sm" onClick={() => setArchiving(true)}>
                    <ArchiveIcon />
                    Archive effort
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  variant="outline"
                  render={summary?.projectKey ? <Link to="/projects/$projectKey" params={{ projectKey: summary.projectKey }} /> : <Link to="/" />}
                >
                  <ArrowLeftIcon />
                  {summary?.projectKey ? `Back to ${summary.projectName ?? "the project"}` : "Back to projects"}
                </Button>
              </div>
            ) : null}
          </SettingsSection>
          <BoardObservationAge revision={home?.revision} />
          <SettingsSection title="Chats" description="Read only. The orchestrator first, then every block it ran.">
            {ordered.map((a) => (
              <SettingsRow
                key={a.id}
                title={
                  <Link className="hover:underline" to="/$host/$effort/$block" params={{ host, effort, block: a.id }}>
                    {a.name}
                  </Link>
                }
                description={[a.role, a.profile, a.closed_at ? `ended ${when(a.closed_at)}` : null].filter(Boolean).join(" · ")}
                control={
                  <Button size="xs" variant="ghost" render={<Link to="/$host/$effort/$block" params={{ host, effort, block: a.id }} />}>
                    Open chat
                  </Button>
                }
              />
            ))}
            {chats && !chats.length ? <p className="px-4 py-3 text-sm text-muted-foreground">No chats were recorded for this effort.</p> : null}
            {!chats ? <p className="px-4 py-3 text-sm text-muted-foreground">Loading chats…</p> : null}
          </SettingsSection>
          <HandoffSection effort={effort} archived />
        </SettingsPageContainer>
      </div>
      {archiving ? <UpkeepDialog kind="close" effort={effort} onClose={() => setArchiving(false)} /> : null}
    </SidebarInset>
  );
}
