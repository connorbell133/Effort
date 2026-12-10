import { Link } from "@tanstack/react-router";
import { Settings2Icon, ChevronLeftIcon } from "lucide-react";
import { useMemo, useState } from "react";
import { usePageTitle } from "~/hooks/usePageTitle";
import { useProfiles } from "~/hooks/useProfiles";
import { api, useEffortsState, useLiveState } from "~/lib/api";
import { isElectron } from "../../env";
import { LoadError } from "../LoadError";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
  WorkspaceBreadcrumbText,
} from "../WorkspaceBreadcrumb";
import { SettingsPageContainer, SettingsSection } from "../settings/settingsLayout";
import { Button } from "../ui/button";
import { SidebarInset } from "../ui/sidebar";
import { unreadReports } from "~/lib/blockSeen.logic";
import { DeliveryActivity, Outcome } from "./ProjectActivity";
import { delivery } from "./projectActivity.logic";
import { ProjectSetup } from "./ProjectSetup";
import { projectMembers } from "./projectDashboard.logic";
import type { EffortSummary, InboxItem } from "../../../../shared/effort";
import { useKnownFiles } from "~/lib/fileLinks";
import { markVisited, useSeenVersion, visitedAt } from "~/lib/blockSeen";
import { attentionCount } from "~/lib/notifications.logic";

type SettingsNavigation = { settingsOpen: boolean; setSettings: (open: boolean) => void };

function InboxAction({ effort, item }: { effort: EffortSummary; item: InboxItem }) {
  const params = { host: effort.host, effort: effort.name };
  const report = item.kind === "done";
  const known = useKnownFiles(
    effort.host === "local" && report ? effort.name : null,
    report ? item.block : null,
    report ? [item.text] : [],
  );
  const file = known.values().next().value;
  const url = item.kind === "merge" && item.id.startsWith("pr:https://") ? item.id.slice(3) : null;
  const target = url ? (
    <a href={url} target="_blank" rel="noreferrer" />
  ) : item.block ? (
    <Link
      to="/$host/$effort/$block"
      params={{ ...params, block: item.block }}
      search={file ? { file } : {}}
      onClick={() => {
        if (report && item.block) markVisited({ id: item.block, generation: item.generation });
      }}
    />
  ) : (
    <Link to="/$host/$effort" params={params} />
  );
  return (
    <div className="flex items-start justify-between gap-3 border-b border-border/50 py-2.5 last:border-0">
      <div className="min-w-0">
        <p className="break-words text-sm font-medium">{item.text || item.title}</p>
        <p className="text-xs text-muted-foreground">
          {effort.isProjectLead ? "Team lead" : effort.session} · {item.title}
        </p>
      </div>
      <Button variant="outline" size="xs" render={target}>
        {item.kind === "merge" ? "Review PR" : report ? (file ? "View report" : "Open conversation") : "Open question"}
      </Button>
    </div>
  );
}

function ProjectContent({
  members,
  projectKey,
  settingsOpen,
  setSettings,
}: {
  members: EffortSummary[];
  projectKey: string;
} & SettingsNavigation) {
  const representative = members.find((e) => e.live && !e.archived) ?? members[0]!;
  const local = representative.host === "local";
  const [stamp, setStamp] = useState(0);
  const config = useLiveState(
    local ? projectKey : null,
    () => {
      if (!api.projectConfig) throw new Error("Project setup requires an updated app bridge.");
      return api.projectConfig(representative.name, representative.host);
    },
    { onFocus: true },
  );
  const activity = useLiveState(
    local && !settingsOpen ? JSON.stringify([projectKey, representative.name, stamp]) : null,
    async () => {
      if (!api.projectActivity) throw Error("Project activity requires an updated app bridge.");
      const result = await api.projectActivity(representative.name, representative.host);
      if (result.project_key !== projectKey) throw Error("The effort's project changed. Reopen its dashboard.");
      return result;
    },
    { everyMs: 300_000 },
  );
  const settings = useLiveState(
    local && settingsOpen ? representative.name : null,
    () => api.settings!(representative.name),
    { onFocus: true },
  );
  const profiles = useProfiles(local && settingsOpen ? representative.name : null, stamp);
  const name = config.value?.name ?? representative.projectName ?? "Project";
  usePageTitle(`${name} · Project dashboard`);
  useSeenVersion();
  const active = members.filter((e) => !e.archived);
  const decisions = active.flatMap((e) =>
    (e.inbox ?? []).filter((i) => i.kind !== "done").map((item) => ({ e, item })),
  );
  const summaries = active.filter((e) => !e.inbox && attentionCount(e) > 0);
  const reports = active.flatMap((e) => unreadReports(e.inbox ?? [], visitedAt).map((item) => ({ e, item })));
  const outcomes = useMemo(
    () =>
      activity.value
        ? [...activity.value.prs.map(delivery), ...activity.value.issues.map(delivery)].sort(
            (a, b) => Date.parse(b.at) - Date.parse(a.at),
          )
        : [],
    [activity.value],
  );
  const report = active
    .flatMap((e) => (e.inbox ?? []).filter((i) => i.kind === "done" && i.at).map((item) => ({ e, item })))
    .sort((a, b) => Date.parse(b.item.at!) - Date.parse(a.item.at!))[0];
  const latest = outcomes[0];
  const named = members.filter((e) => !e.isProjectLead);
  return (
    <>
      <WorkspacePageHeader electron={isElectron} className="border-b border-border">
        <WorkspaceBreadcrumb ariaLabel="Project breadcrumb" className="min-w-0 flex-1">
          <WorkspaceBreadcrumbItem className="shrink">
            <WorkspaceBreadcrumbText>{name}</WorkspaceBreadcrumbText>
          </WorkspaceBreadcrumbItem>
          <WorkspaceBreadcrumbSeparator />
          <WorkspaceBreadcrumbItem current>
            <h1>
              <WorkspaceBreadcrumbText>Project dashboard</WorkspaceBreadcrumbText>
            </h1>
          </WorkspaceBreadcrumbItem>
        </WorkspaceBreadcrumb>
      </WorkspacePageHeader>
      <SettingsPageContainer key={settingsOpen ? "settings" : "overview"} width="expanded" className="gap-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-2xl font-semibold tracking-tight">{settingsOpen ? "Project settings" : name}</h2>
          <Button size="compact" variant="outline" onClick={() => setSettings(!settingsOpen)}>
            {settingsOpen ? <ChevronLeftIcon /> : <Settings2Icon />}
            {settingsOpen ? "Overview" : "Project settings"}
          </Button>
        </div>
        {!settingsOpen && (
          <>
            <div className="@container">
              <div className="grid gap-5 @min-[40rem]:grid-cols-2">
                <section className="min-w-0 border-t border-border/70 pt-4">
                  <h2 className="mb-2 text-base font-semibold">Latest outcome</h2>
                  {latest && (!report || Date.parse(latest.at) >= Date.parse(report.item.at!)) ? (
                    <Outcome item={latest} zone="UTC" />
                  ) : report ? (
                    <InboxAction effort={report.e} item={report.item} />
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      {local && !activity.value && !activity.error
                        ? "Loading outcomes…"
                        : "No dated outcome available."}
                    </p>
                  )}
                </section>
                <section className="min-w-0 border-t border-border/70 pt-4">
                  <h2 className="text-base font-semibold">Needs you</h2>
                  {decisions.map(({ e, item }) => (
                    <InboxAction key={JSON.stringify([e.name, item.id])} effort={e} item={item} />
                  ))}
                  {summaries.map((e) => (
                    <Link
                      key={e.name}
                      className="block py-2 text-sm underline"
                      to="/$host/$effort"
                      params={{ host: e.host, effort: e.name }}
                    >
                      {e.session} · {attentionCount(e)} pending decisions
                    </Link>
                  ))}
                  {!decisions.length && !summaries.length && (
                    <p className="mt-2 text-sm text-muted-foreground">No pending decisions.</p>
                  )}
                </section>
              </div>
            </div>
            {activity.error && (
              <LoadError title="Could not load project activity" error={activity.error} retry={activity.retry} />
            )}
            {activity.value ? (
              <DeliveryActivity data={activity.value} members={members} openSettings={() => setSettings(true)} />
            ) : (
              !activity.error && (
                <p className="text-sm text-muted-foreground">
                  {local
                    ? "Loading project activity…"
                    : "Open Effort on " + representative.host + " to view integration history."}
                </p>
              )
            )}
            <section className="border-t border-border/70 pt-5">
              <h2 className="mb-2 text-base font-semibold">Efforts</h2>
              {named.map((e) => {
                const item = outcomes.find((o) => o.efforts.includes(e.name));
                return (
                  <div
                    key={e.name}
                    className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 border-b border-border/50 py-2.5"
                  >
                    <Link
                      className="text-sm font-medium hover:underline"
                      to="/$host/$effort"
                      params={{ host: e.host, effort: e.name }}
                    >
                      {e.session}
                    </Link>
                    <span className="text-xs text-muted-foreground">
                      {e.archived ? "Archived" : e.live ? "Live" : "Stopped"}
                    </span>
                    {item && (
                      <div className="w-full break-words text-xs text-muted-foreground">
                        <a className="underline underline-offset-2" href={item.url} target="_blank" rel="noreferrer">
                          {item.reference} · {item.title}
                        </a>
                      </div>
                    )}
                  </div>
                );
              })}
              {!named.length && <p className="text-sm text-muted-foreground">No named efforts yet.</p>}
            </section>
            {reports.length > 0 && (
              <section className="border-t border-border/70 pt-5">
                <h2 className="text-base font-semibold">Unread reports</h2>
                {reports.map(({ e, item }) => (
                  <InboxAction key={JSON.stringify([e.name, item.id])} effort={e} item={item} />
                ))}
              </section>
            )}
          </>
        )}
        {settingsOpen && (
          <>
            {!local && (
              <SettingsSection
                title="Project setup"
                description={`This project is on ${representative.host}. Editing remote project configuration is not supported by this app bridge.`}
              >
                <p className="px-4 py-3 text-sm text-muted-foreground">
                  Open Effort on that host to manage its folders and burst profiles.
                </p>
              </SettingsSection>
            )}
            {config.error && (
              <LoadError title="Could not load project setup" error={config.error} retry={config.retry} />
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
              local && !config.error && <p className="px-4 text-sm text-muted-foreground">Loading project setup…</p>
            )}
          </>
        )}
      </SettingsPageContainer>
    </>
  );
}

export function ProjectDashboard({ projectKey, ...navigation }: { projectKey: string } & SettingsNavigation) {
  const portfolio = useEffortsState();
  const members = projectMembers(portfolio.value ?? [], projectKey);
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden bg-background">
        {members.length ? (
          <ProjectContent {...navigation} projectKey={projectKey} members={members} />
        ) : (
          <>
            <WorkspacePageHeader electron={isElectron}>
              <h1 className="text-sm font-medium">Project dashboard</h1>
            </WorkspacePageHeader>
            <SettingsPageContainer>
              {portfolio.error ? (
                <LoadError title="Could not load project" error={portfolio.error} retry={portfolio.retry} />
              ) : (
                <p className="px-4 text-sm text-muted-foreground">
                  {portfolio.value ? "No known efforts belong to this project." : "Loading project…"}
                </p>
              )}
            </SettingsPageContainer>
          </>
        )}
      </div>
    </SidebarInset>
  );
}
