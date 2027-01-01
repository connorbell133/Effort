// The sidebar on real data: the portfolio, and the board of each effort that is open. Where a row leads is the
// caller's: `current` is what the main pane shows and `onOpen` opens a block there.
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";

import { useSetup } from "../../hooks/useSetup";
import { api, useEffortHomeState, useEffortsState } from "../../lib/api";
import { markUnread, markVisited, useSeenVersion, visitedAt } from "../../lib/blockSeen";
import { doneReport } from "../../lib/blockSeen.logic";
import { errorText } from "../../lib/errorText";
import { openInRex } from "../../lib/openInRex";
import { isSetupReminderDismissed } from "../../lib/setupReminders.store";
import type { EffortSummary } from "../../shared/effort";
import { setupProgress } from "../../shared/setup";
import { projectGroups, type SidebarProject } from "../Sidebar.logic";
import { ConfirmDialog } from "./Floating";
import { EffortsZone, Sidebar, type SidebarAction, SidebarGroup } from "./Sidebar";
import { FooterBar, HealthLine, SetupGuide } from "./SidebarFooter";
import { burstRows, effortRow, projectCounts, type SidebarRow } from "./Sidebar.logic";

export type SidebarTarget = { host: string; effort: string; block: string | null };

const OTHER_SESSIONS = "*sessions";
const keyOf = (e: Pick<EffortSummary, "host" | "name">) => `${e.host}:${e.name}`;

function LiveGroup({
  effort,
  lead = false,
  open,
  onToggle,
  query,
  topLevel,
  current,
  onOpen,
}: {
  effort: EffortSummary;
  lead?: boolean;
  open: boolean;
  onToggle: () => void;
  query: string;
  topLevel: boolean;
  current: Partial<SidebarTarget>;
  onOpen: (to: SidebarTarget) => void;
}) {
  // A search reads the boards of closed efforts too, to find the rows inside them.
  const { value: home, error, retry } = useEffortHomeState(open || query ? effort.name : null);
  const [closing, setClosing] = useState<SidebarRow | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const here = current.host === effort.host && current.effort === effort.name;
  const nameMatches = !!query && (lead ? "team lead" : effort.session.toLowerCase()).includes(query);
  const lists = home
    ? burstRows(home, { visitedAt, activeId: here ? current.block : null, query: nameMatches ? "" : query, topLevel, lead })
    : null;
  const found = !!lists && lists.rows.length + lists.finished.length + lists.shells.length > 0;
  // Nothing in it matches: it leaves the list. While its board loads it stays.
  if (query && !nameMatches && lists && !found) return null;
  const shown = open || (!!query && found && !nameMatches);

  const fail = (what: string) => (e: unknown) => setFailure(`Could not ${what}: ${errorText(e)}`);
  const actions = (r: SidebarRow): SidebarAction[] => {
    if (!r.id) return [];
    const id = r.id;
    const inRex: SidebarAction = { label: "Open in Rex", onClick: () => void openInRex(id).catch(fail(`open ${r.name} in Rex`)) };
    if (r.kind === "effort" || r.kind === "lead") return effort.live ? [inRex] : [];
    const close = r.close;
    return [
      inRex,
      ...(r.kind === "burst"
        ? [r.unread
            ? { label: "Mark read", onClick: () => markVisited({ id, generation: doneReport(home?.inbox ?? [], id)?.generation }) }
            : { label: "Mark unread", onClick: () => markUnread(id) }]
        : []),
      { label: "Copy block id", onClick: () => void navigator.clipboard.writeText(id).catch(fail("copy the block id")) },
      ...(close && api.closeBlock ? ["divider" as const, { label: `${close}…`, danger: true, onClick: () => setClosing(r) }] : []),
    ];
  };

  return (
    <>
      <SidebarGroup
        row={effortRow(effort, { visitedAt, open: shown, lead })}
        open={shown}
        onToggle={onToggle}
        onOpen={(r) => onOpen({ host: effort.host, effort: effort.name, block: r.id })}
        selected={here ? (current.block ?? null) : null}
        rows={lists?.rows}
        finished={lists?.finished}
        shells={lists?.shells}
        state={home ? "ready" : "loading"}
        revealed={!!query}
        notice={
          failure
            ? { text: failure, action: { label: "Dismiss", onClick: () => setFailure(null) } }
            : error
              ? { text: `Could not load ${effort.session}: ${error}`, action: { label: "Retry", onClick: retry } }
              : undefined
        }
        actions={actions}
        onReply={(r, text) => void api.send(effort.name, r.id!, text).catch(fail(`send your reply to ${r.name}`))}
      />
      <ConfirmDialog
        open={closing !== null}
        onOpenChange={(o) => !o && setClosing(null)}
        title={`${closing?.close} ${closing?.name}?`}
        body="Closes the Rex block, ending what runs there. Its chat or screen stays readable under Archived; worktrees and branches stay for sweep."
        confirm={closing?.close ?? ""}
        onConfirm={() => {
          if (closing?.id) void api.closeBlock!(effort.name, closing.id).catch(fail(`${closing.close === "Stop" ? "stop" : "retire"} ${closing.name}`));
        }}
      />
    </>
  );
}

export function SidebarLive({ current, onOpen, framed = false }: { current: Partial<SidebarTarget>; onOpen: (to: SidebarTarget) => void; framed?: boolean }) {
  useSeenVersion(); // re-read what is unread when a chat is opened or a block finishes
  const navigate = useNavigate();
  const efforts = useEffortsState();
  const setup = useSetup();
  const routeKey = current.host && current.effort ? `${current.host}:${current.effort}` : null;
  const [chosen, setChosen] = useState<string | null>(null);
  const [openKey, setOpenKey] = useState<string | null>(routeKey);
  const [leadOpen, setLeadOpen] = useState(true);
  const [search, setSearch] = useState("");
  const [topLevel, setTopLevel] = useState(false);
  const query = search.trim().toLowerCase();

  const grouped = projectGroups((efforts.value ?? []).filter((e) => !e.archived));
  // Sessions whose project is not known get a place of their own in the picker, as the current sidebar gives them.
  const projects: SidebarProject[] = grouped.ungrouped.length
    ? [...grouped.projects, { key: OTHER_SESSIONS, host: "", name: "Other sessions", lead: null, efforts: grouped.ungrouped }]
    : grouped.projects;
  const members = (p: SidebarProject) => [...(p.lead ? [p.lead] : []), ...p.efforts];
  const project = projects.find((p) => p.key === chosen) ?? projects.find((p) => members(p).some((e) => keyOf(e) === routeKey)) ?? projects[0] ?? null;
  const counts = new Map(projects.map((p) => [p.key, projectCounts(p)]));
  const projectKey = project ? members(project)[0]?.projectKey : undefined;
  const progress = setupProgress(setup.value, setup.error, false, false, isSetupReminderDismissed);
  const group = { query, topLevel, current, onOpen };

  return (
    <Sidebar
      framed={framed}
      project={project?.name ?? (efforts.value || efforts.error ? "No project" : "Loading…")}
      projects={projects.map((p) => ({ key: p.key, name: p.name, note: counts.get(p.key)!.text || undefined }))}
      onProject={(key) => {
        setChosen(key);
        setSearch("");
      }}
      summary={project ? counts.get(project.key)!.text : undefined}
      elsewhere={projects.some((p) => p !== project && counts.get(p.key)!.needsYou > 0)}
      search={search}
      onSearch={setSearch}
      footer={
        <>
          {efforts.error ? (
            <HealthLine label={efforts.errorCode === "engine_stopped" ? "Engine stopped" : `Could not list efforts: ${efforts.error}`} action={{ label: "Retry", onClick: efforts.retry }} />
          ) : null}
          {progress.complete !== null && progress.complete < progress.total ? (
            <SetupGuide done={progress.complete} total={progress.total} onOpen={() => void navigate({ to: "/settings/setup" })} />
          ) : null}
          <FooterBar
            onProject={projectKey ? () => void navigate({ to: "/projects/$projectKey", params: { projectKey }, search: {} }) : undefined}
            onSettings={() => void navigate({ to: "/settings" })}
          />
        </>
      }
    >
      {project?.lead ? <LiveGroup effort={project.lead} lead open={leadOpen} onToggle={() => setLeadOpen((o) => !o)} {...group} /> : null}
      {project ? (
        <>
          <EffortsZone
            topLevel={topLevel}
            onTopLevel={setTopLevel}
            onNewEffort={api.newEffort ? () => void navigate({ to: "/new", search: project.key === OTHER_SESSIONS ? {} : { project: project.key } }) : undefined}
          />
          {project.efforts.map((e) => {
            const key = keyOf(e);
            return (
              <LiveGroup
                key={key}
                effort={e}
                open={openKey === key}
                onToggle={() => setOpenKey(openKey === key ? null : key)}
                {...group}
                onOpen={(to) => {
                  // Opening an effort's own row opens its bursts and closes the effort that was open.
                  if (to.block === e.orchestrator) setOpenKey(key);
                  onOpen(to);
                }}
              />
            );
          })}
          {project.efforts.length === 0 ? <p className="px-(--space-pad) py-1.75 text-menu leading-5 text-quiet">No efforts yet</p> : null}
        </>
      ) : null}
    </Sidebar>
  );
}
