import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { usePageTitle } from "../../hooks/usePageTitle";
import { useProfiles } from "../../hooks/useProfiles";
import { api, useEffortsState, useLiveState } from "../../lib/api";
import { isElectron } from "../../env";
import { LoadError } from "../LoadError";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
  WorkspaceBreadcrumbText,
} from "../WorkspaceBreadcrumb";
import {
  SettingsPageContainer,
  SettingsRow,
  SettingsSection,
} from "../settings/settingsLayout";
import { Button } from "../ui/button";
import { SidebarInset } from "../ui/sidebar";
import { useLeadRecovery } from "../LeadRecovery";
import { ProjectSetup } from "./ProjectSetup";
import { needLine, projectMembers, projectNeeds } from "./projectDashboard.logic";
import { goneReason } from "../../lib/effortState.logic";
import { parseProjectKey, projectNotFoundCopy } from "../../lib/linkNotFound.logic";
import { LinkNotFound } from "../LinkNotFound";
import { configChanged, type EffortSummary } from "../../shared/effort";
import { useSeenVersion, visitedAt } from "../../lib/blockSeen";
import {
  attentionCount,
  effortAttentionSummary,
  projectAttentionSummary,
} from "../../lib/notifications.logic";

function ProjectContent({
  members,
  projectKey,
}: {
  members: EffortSummary[];
  projectKey: string;
}) {
  const representative =
    members.find((e) => e.live && !e.archived) ?? members[0]!;
  const local = representative.host === "local";
  const [stamp, setStamp] = useState(0);
  const config = useLiveState(
    local ? projectKey : null,
    () => {
      if (!api.projectConfig)
        throw new Error("Project setup requires an updated app bridge.");
      return api.projectConfig(representative.name, representative.host);
    },
    { onFocus: true, onChange: configChanged, keep: `projectConfig\n${projectKey}` },
  );
  const settings = useLiveState(
    local ? representative.name : null,
    () => api.settings!(representative.name),
    { onFocus: true, onChange: configChanged, keep: `settings\n${representative.name}` },
  );
  const profiles = useProfiles(local ? representative.name : null, stamp);
  const name = config.value?.name ?? representative.projectName ?? "Project";
  usePageTitle(`${name} · Project dashboard`);
  useSeenVersion();
  const active = members.filter((e) => !e.archived);
  const attention = projectAttentionSummary(active, visitedAt);
  const needs = projectNeeds(active);
  const named = members.filter((e) => !e.isProjectLead);
  return (
    <>
      <WorkspacePageHeader
        electron={isElectron}
        className="border-b border-border"
      >
        <WorkspaceBreadcrumb
          ariaLabel="Project breadcrumb"
          className="min-w-0 flex-1"
        >
          <WorkspaceBreadcrumbItem className="shrink">
            <WorkspaceBreadcrumbText>{name}</WorkspaceBreadcrumbText>
          </WorkspaceBreadcrumbItem>
          <WorkspaceBreadcrumbSeparator />
          <WorkspaceBreadcrumbItem current>
            <h1>
              <WorkspaceBreadcrumbText>
                Project dashboard
              </WorkspaceBreadcrumbText>
            </h1>
          </WorkspaceBreadcrumbItem>
        </WorkspaceBreadcrumb>
      </WorkspacePageHeader>
      <SettingsPageContainer width="expanded">
        <SettingsSection
          title={name}
          description="Project dashboard · Attention and outcomes across this project's efforts."
          variant="plain"
        >
          <dl className="grid grid-cols-2 gap-4 sm:grid-cols-5 px-3 py-3 text-sm sm:px-4">
            {[
              ["Needs you", attention.actionable],
              ["Problems", needs.filter((n) => n.problems.length).length],
              ["Unread reports", attention.unread],
              ["Ready to merge", active.reduce((n, e) => n + e.merge_ready, 0)],
              [
                "Active efforts",
                named.filter((e) => e.live && !e.archived).length,
              ],
            ].map(([label, count]) => (
              <div key={label}>
                <dt className="text-xs text-muted-foreground">{label}</dt>
                <dd className="mt-1 font-medium tabular-nums">{count}</dd>
              </div>
            ))}
          </dl>
        </SettingsSection>
        <SettingsSection
          title="Needs you"
          description="Questions, merge decisions and problems across the project, the Team Lead's too. Completion reports stay separate."
        >
          {needs.map((need) => (
            <SettingsRow
              key={`${need.effort.host}/${need.effort.name}`}
              title={need.effort.isProjectLead ? "Team lead" : need.effort.session}
              description={
                <span className={need.problems.length ? "text-warning-foreground" : undefined} title={need.problems.join("\n") || undefined}>
                  {needLine(need)}
                </span>
              }
              control={
                <Button
                  size="xs"
                  variant="outline"
                  render={
                    <Link
                      to="/$host/$effort"
                      params={{ host: need.effort.host, effort: need.effort.name }}
                    />
                  }
                >
                  Review
                </Button>
              }
            />
          ))}
          {!needs.length && (
            <p className="px-4 py-3 text-sm text-muted-foreground">
              Nothing needs you.
            </p>
          )}
        </SettingsSection>
        {attention.unread > 0 && (
          <SettingsSection
            title="Unread reports"
            description="Completed work to read; these reports do not count as asks."
          >
            {active
              .filter((e) => effortAttentionSummary(e, visitedAt).unread > 0)
              .map((e) => {
                const report = e.inbox?.find(
                  (i) =>
                    i.kind === "done" &&
                    i.block &&
                    effortAttentionSummary({ ...e, inbox: [i] }, visitedAt)
                      .unread > 0,
                );
                return (
                  <SettingsRow
                    key={`${e.host}/${e.name}`}
                    title={e.isProjectLead ? "Team lead" : e.session}
                    description={`${effortAttentionSummary(e, visitedAt).unread} unread reports`}
                    control={
                      <Button
                        size="xs"
                        variant="outline"
                        render={
                          report?.block ? (
                            <Link
                              to="/$host/$effort/$block"
                              params={{
                                host: e.host,
                                effort: e.name,
                                block: report.block,
                              }}
                            />
                          ) : (
                            <Link
                              to="/$host/$effort"
                              params={{ host: e.host, effort: e.name }}
                            />
                          )
                        }
                      >
                        Read report
                      </Button>
                    }
                  />
                );
              })}
          </SettingsSection>
        )}
        <SettingsSection
          title="Named efforts"
          description="Each effort has its own outcome, current work and handoff."
        >
          {named.map((e) => (
            <SettingsRow
              key={`${e.host}/${e.name}`}
              title={
                <Link
                  className="hover:underline"
                  to="/$host/$effort"
                  params={{ host: e.host, effort: e.name }}
                >
                  {e.session}
                </Link>
              }
              description={
                e.archived
                  ? "Archived · handoff and chats retained"
                  : e.live
                    ? `${e.live_bursts} bursts · ${attentionCount(e)} need attention`
                    : goneReason(e)
              }
              control={
                <Button
                  size="xs"
                  variant="ghost"
                  render={
                    <Link
                      to="/$host/$effort"
                      params={{ host: e.host, effort: e.name }}
                    />
                  }
                >
                  Dashboard
                </Button>
              }
            />
          ))}
          {!named.length && (
            <p className="px-4 py-3 text-sm text-muted-foreground">
              No named efforts yet.
            </p>
          )}
        </SettingsSection>
        {!local && <SettingsSection title="Project setup" description={`This project is on ${representative.host}. Editing remote project configuration is not supported by this app bridge.`}><p className="px-4 py-3 text-sm text-muted-foreground">Open Effort on that host to manage its folders and burst profiles.</p></SettingsSection>}
        {config.error && (
          <LoadError
            title="Could not load project setup"
            error={config.error}
            retry={config.retry}
          />
        )}
        {config.value ? (
          <ProjectSetup
            config={config.value}
            effort={representative.name}
            profiles={profiles}
            settings={settings.value}
            stamp={stamp}
            onEdited={() => {
              config.retry();
              settings.retry();
              setStamp((n) => n + 1);
            }}
          />
        ) : (
          local && !config.error && (
            <p className="px-4 text-sm text-muted-foreground">
              Loading project setup…
            </p>
          )
        )}
      </SettingsPageContainer>
    </>
  );
}

export function ProjectDashboard({ projectKey }: { projectKey: string }) {
  const recovery = useLeadRecovery();
  const selection = recovery.selections.get(projectKey);
  const portfolio = useEffortsState();
  const members = projectMembers(portfolio.value ?? [], projectKey);
  // Not a project key at all (a mistyped or cut-off link): say so, rather than "no efforts belong" (EFT-263).
  const parsed = parseProjectKey(projectKey);
  if (!members.length && !selection && !parsed)
    return <LinkNotFound heading="Project dashboard" title="Not a project link"
      description="This link does not name a project. It may be mistyped or cut off. Open a project from the project menu or Home." />;
  // A project key that names no project this app knows: say so, not "no efforts belong" to it (EFT-322). Only after
  // a portfolio read that succeeded: a failed refresh keeps the last value, and its error with Retry shows instead.
  if (!members.length && !selection && parsed && portfolio.value && !portfolio.error) return <LinkNotFound {...projectNotFoundCopy(parsed)} />;
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden bg-background">
        {members.length ? (
          <ProjectContent projectKey={projectKey} members={members} />
        ) : (
          <>
            <WorkspacePageHeader electron={isElectron}>
              <h1 className="text-sm font-medium">Project dashboard</h1>
            </WorkspacePageHeader>
            <SettingsPageContainer>
              {selection && <SettingsSection title={selection.name} description={selection.root}>
                <SettingsRow title="Team Lead" description="Continue opening the project conversation."
                  control={<Button size="sm" onClick={() => recovery.resume(selection)}>Open Team Lead</Button>} />
              </SettingsSection>}
              {portfolio.error ? (
                <LoadError
                  title="Could not load project"
                  error={portfolio.error}
                  retry={portfolio.retry}
                />
              ) : portfolio.value ? null : (
                <p className="px-4 text-sm text-muted-foreground">Loading project…</p>
              )}
            </SettingsPageContainer>
          </>
        )}
      </div>
    </SidebarInset>
  );
}
