import { Link } from "@tanstack/react-router";
import { ChevronRightIcon, PlusIcon } from "lucide-react";
import { useState } from "react";

import { usePageTitle } from "../hooks/usePageTitle";
import { useRestoredScroll } from "../hooks/useRestoredScroll";

import type { RecoveryAgent } from "../shared/leadRecovery";
import { isElectron } from "../env";
import { api, sampleData, useEffortsState } from "../lib/api";
import { effortIconColor } from "../projectIconColors";
import { useSeenVersion, visitedAt } from "../lib/blockSeen";
import { projectAttentionSummary } from "../lib/notifications.logic";
import { LoadError } from "./LoadError";
import { NewProjectFolder } from "./NewProjectFolder";
import { ProjectMonogram } from "./ProjectMonogram";
import { WorkspacePageHeader } from "./WorkspacePageHeader";
import { useLeadRecovery } from "./LeadRecovery";
import { pickerProjects, projectPath } from "./ProjectPicker.logic";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { SidebarInset } from "./ui/sidebar";

const rowClass = "flex min-h-14 w-full min-w-0 items-center gap-3 rounded-(--control-radius) px-3 py-2 text-left text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

export function ProjectPicker() {
  const { open, opening } = useLeadRecovery();
  useSeenVersion();
  const { value: efforts, error, retry } = useEffortsState();
  const [agent, setAgent] = useState<RecoveryAgent>();
  const [newFolder, setNewFolder] = useState(false);
  const [changeAgent, setChangeAgent] = useState(false);
  const [query, setQuery] = useState("");
  const { projects, ungrouped } = pickerProjects(efforts ?? [], query);
  const loadError = error;
  usePageTitle("Projects");
  const scroller = useRestoredScroll();
  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden">
      {newFolder && <NewProjectFolder close={() => setNewFolder(false)} open={ticket => {
        setNewFolder(false); void open({ kind: "add", empty: true, ticket, agent });
      }} />}
      <WorkspacePageHeader electron={isElectron} className="border-b border-border">
        <h1 className="text-sm font-medium">Projects</h1>
      </WorkspacePageHeader>
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto px-5 py-6 sm:px-8 sm:py-8">
        <div className="mx-auto w-full max-w-xl space-y-4">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-sm font-medium">Choose a project</h2>
            {api.newEffort && !sampleData ? <Button variant="outline" size="sm" render={<Link to="/new" />}><PlusIcon />New effort</Button> : null}
          </div>
          {window.desktopBridge?.chooseProjectFolder && <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" onClick={() => void open({ kind: "add", agent })}>Open existing folder</Button>
            <Button size="sm" variant="outline" onClick={() => window.desktopBridge?.createProjectFolder ? setNewFolder(true) : void open({ kind: "add", empty: true, agent })}>Start in an empty folder</Button>
            {changeAgent ? <select aria-label="Agent for new Team Lead" className="rounded border bg-background px-2 py-1 text-xs"
              value={agent ?? ""} onChange={e => setAgent(e.target.value as RecoveryAgent || undefined)}>
              <option value="">Configured agent</option><option value="codex">Codex</option><option value="claude">Claude</option>
            </select> : <Button size="xs" variant="ghost-muted" onClick={() => setChangeAgent(true)}>Change agent</Button>}
          </div>}
          <Input
            type="search"
            aria-label="Search projects and sessions"
            placeholder="Search projects and sessions…"
            value={query}
            onChange={(e) => setQuery(e.currentTarget.value)}
            onKeyDown={(e) => { if (e.key === "Escape") setQuery(""); }}
          />
          {loadError ? <LoadError title="Could not list projects" error={loadError} retry={retry} /> : null}
          {!efforts && !loadError ? <p role="status" className="text-sm text-muted-foreground">Loading projects…</p> : null}
          {projects.length ? (
            <ul aria-label="Projects" className="space-y-1">
              {projects.map((project) => {
                const attention = projectAttentionSummary(project.lead ? [project.lead, ...project.efforts] : project.efforts, visitedAt);
                const path = projectPath(project);
                return (
                  <li key={project.key} className="flex min-w-0 items-center gap-1">
                    <button type="button" className={`${rowClass} flex-1 disabled:cursor-wait disabled:opacity-64`} onClick={() => void open({ kind: "project", project, agent })}>
                      <ProjectMonogram text={project.name.slice(0, 1).toUpperCase()} color={effortIconColor(`project:${project.key}`)} className="size-7" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate font-medium">{project.name}</span>
                        <span className="block truncate text-xs text-muted-foreground" title={path}>{project.host === "local" ? "This Mac" : project.host} · {path}</span>
                        {attention.actionable || attention.unread ? <span className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs">
                          {attention.actionable > 0 ? <span className="text-warning-foreground">Needs you · {attention.actionable}</span> : null}
                          {attention.unread > 0 ? <span className="text-success-foreground">Unread · {attention.unread}</span> : null}
                        </span> : null}
                      </span>
                      <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                    </button>
                    {(project.lead ?? project.efforts[0])?.projectKey && <Button size="xs" variant="ghost-muted" aria-label={`${project.name} project dashboard`} render={<Link to="/projects/$projectKey" params={{ projectKey: (project.lead ?? project.efforts[0])!.projectKey! }} />}>Dashboard</Button>}
                  </li>
                );
              })}
            </ul>
          ) : null}
          {opening ? <p role="status" className="text-xs text-muted-foreground">Opening team lead…</p> : null}
          {efforts && !loadError && !projects.length && !ungrouped.length ? (
            <p role="status" className="text-sm text-muted-foreground">
              {query.trim() ? "No projects or sessions match your search." : window.desktopBridge?.chooseProjectFolder ? "No projects yet."
                : api.addProject && api.folders ? "No projects yet. Choose Add project… from the sidebar project dropdown."
                : "No projects yet. Start a new effort in your project checkout."}
            </p>
          ) : null}
          {ungrouped.length ? (
            <section aria-labelledby="picker-sessions" className="space-y-2 border-t border-border pt-4">
              <h2 id="picker-sessions" className="px-3 text-xs font-medium text-muted-foreground">Other sessions</h2>
              <ul className="space-y-1">
                {ungrouped.map((effort) => (
                  <li key={`${effort.host}/${effort.name}`}>
                    <Link to="/$host/$effort" params={{ host: effort.host, effort: effort.name }} className={rowClass}>
                      <ProjectMonogram text={effort.session.slice(0, 1).toUpperCase()} color={effortIconColor(effort.name)} className="size-5" />
                      <span className="min-w-0 flex-1 truncate">{effort.session}</span>
                      <span className="text-xs text-muted-foreground">{effort.host === "local" ? "This Mac" : effort.host}</span>
                      <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </div>
      </div>
    </SidebarInset>
  );
}
