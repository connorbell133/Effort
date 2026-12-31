import { effortState, emptyEffortLine, goneReason, isEffort, plainSession } from "../lib/effortState.logic";
import { RexIcon } from "./RexIcon";
import { openInRex } from "../lib/openInRex";
import { SIDEBAR_RESULT_ATTRIBUTE, sidebarResultRows, stepSidebarResult } from "../lib/sidebarResults";
import { useSeenVersion, visitedAt } from "../lib/blockSeen";
import { doneReport, unreadCompletion } from "../lib/blockSeen.logic";
import { attentionStatus, effortAttentionSummary } from "../lib/notifications.logic";
import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { useLeadRecovery } from "./LeadRecovery";
import {
  ArchiveIcon,
  BotIcon,
  BrushCleaningIcon,
  CheckCheckIcon,
  CopyIcon,
  EyeIcon,
  EyeOffIcon,
  ListChecksIcon,
  LayoutDashboardIcon,
  MailIcon,
  PowerIcon,
  PlusIcon,
  TerminalIcon,
  XIcon,
  ZapIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";

import type { Block, EffortSummary } from "../shared/effort";
import { isElectron } from "../env";
import { api, refreshEfforts, useArchived, useEffortHomes, useEffortHomeState, useEffortsState } from "../lib/api";
import { archivedAsBlock } from "../lib/blocks";
import { markUnread, markVisited } from "../lib/blockSeen";
import { clearSelection, setSelecting, setSelection, useBlockSelection } from "../lib/blockSelection";
import { keepOnly, rangeTo, toggle } from "../lib/blockSelection.logic";
import { isMacPlatform } from "../lib/utils";
import { LoadError } from "./LoadError";
import { useGT } from "../lib/i18n";
import {
  agentRows,
  burstRestFoldKey,
  closeVerb,
  finishedAgents,
  activeEfforts,
  projectGroups,
  projectLocation,
  projectLeadTree,
  type SidebarProject,
  needsYou,
  sidebarTree,
  sidebarScopeForRoute,
  unreadAgentIds,
  type AgentShow,
  type AgentSort,
  effortSearch,
  searchMatches,
} from "./Sidebar.logic";
import { UpkeepDialog, type Upkeep } from "./dashboard/DashboardActions";
import type { HostStatus } from "../shared/hostIds";
import { useHosts } from "../hooks/useHosts";
import { cn } from "../lib/utils";
import { AddProjectDialog } from "./sidebar/AddProjectDialog";
import { CloseBlocksDialog, type CloseRequest } from "./sidebar/CloseBlocksDialog";
import type { RowAction } from "./sidebar/SidebarRowMenu";
import { Button } from "./ui/button";
import { toastManager } from "./ui/toast";
import { errorText } from "../lib/errorText";
import { SidebarChromeFooter, SidebarChromeHeader } from "./sidebar/SidebarChrome";
import { SidebarProjectFolderHeader, sidebarFolderRowId } from "./sidebar/SidebarProjectFolderHeader";
import { SidebarSectionHeader, type SectionMenuGroup } from "./sidebar/SidebarSectionHeader";
import { SidebarThreadHeader } from "./sidebar/SidebarThreadHeader";
import { SidebarThreadRow } from "./sidebar/SidebarThreadRow";
import { EffortIcon } from "./sidebar/EffortIcon";
import { CollapsibleSectionHeader } from "./ui/collapsible-section-header";
import { SidebarContent, SidebarGroup, useSidebar } from "./ui/sidebar";
import { Skeleton } from "./ui/skeleton";
import { Select, SelectItem, SelectPopup, SelectSeparator, SelectTrigger, SelectValue } from "./ui/select";

const FOLDERS_EXPANDED_KEY = "rex-effort:sidebar:folders-expanded";
const PROJECT_ACTIVITY_KEY = "rex-effort:sidebar:project-activity";
const PROJECT_GROUPS_COLLAPSED_KEY = "rex-effort:sidebar:projects-collapsed";
const HOSTS_COLLAPSED_KEY = "rex-effort:sidebar:hosts-collapsed";
/** The Archived efforts shelf's key in HOSTS_COLLAPSED_KEY (a host is never named so). */
const ARCHIVED_SHELF = "*archived";
const ADD_PROJECT = "*add-project";
const GROUPS_COLLAPSED_KEY = "rex-effort:sidebar:groups-collapsed";
// Older saved folds shared a preference between Completed and Other.
const BURST_REST_EXPANDED_KEY = "rex-effort:sidebar:burst-rest-expanded";
/** Show / Sort per section menu, keyed by section: only Agents has one. */
const SECTION_VIEW_KEY = "rex-effort:sidebar:section-view";
/** A group with more rows than this starts collapsed (Agents starts open whatever its size). */
const GROUP_OPEN_MAX = 3;

function readJson<T>(key: string, fallback: T): T {
  try {
    return (JSON.parse(localStorage.getItem(key) ?? "null") as T | null) ?? fallback;
  } catch {
    return fallback;
  }
}

function usePersistedRecord(key: string) {
  const [record, setRecord] = useState<Record<string, boolean>>(() => readJson(key, {}));
  const set = (id: string, value: boolean) =>
    setRecord((prev) => {
      const next = { ...readJson(key, prev), [id]: value };
      localStorage.setItem(key, JSON.stringify(next));
      return next;
    });
  return [record, set] as const;
}

type AgentsView = { show: AgentShow; sort: AgentSort };
const AGENTS_VIEW: AgentsView = { show: "active", sort: "status" };

/** The Agents section's Show and Sort: global, so every effort's folder reads the same. */
function useAgentsView() {
  const [view, setView] = useState<AgentsView>(() => ({
    ...AGENTS_VIEW,
    ...readJson<{ agents?: Partial<AgentsView> }>(SECTION_VIEW_KEY, {}).agents,
  }));
  const set = (patch: Partial<AgentsView>) =>
    setView((prev) => {
      const next = { ...prev, ...patch };
      localStorage.setItem(SECTION_VIEW_KEY, JSON.stringify({ ...readJson(SECTION_VIEW_KEY, {}), agents: next }));
      return next;
    });
  return [view, set] as const;
}

const effortKey = (e: Pick<EffortSummary, "host" | "name">) => `${e.host}:${e.name}`;
export const hostLabel = (host: string) => (host === "local" ? "This Mac" : host);

const connectionLive = (state: HostStatus["state"] | undefined) => state === "up" || state === "outdated";
/** A project's host, as its connection stands: green while it answers, amber for a password, grey when it does not. */
function HostDot({ state }: { state: HostStatus["state"] | undefined }) {
  const label = connectionLive(state) ? "Connected" : state === "locked" ? "Password needed" : state === "connecting" ? "Connecting" : "Not reachable";
  return <span role="img" aria-label={label} title={label}
    className={cn("size-1.5 shrink-0 rounded-full", connectionLive(state) ? "bg-success" : state === "locked" ? "bg-warning" : "bg-muted-foreground/50")} />;
}

function EffortFolderRows({
  effort,
  query,
  activeBlockId,
  agentsView,
  agentsMenu,
  mode = "effort",
  parentRowId,
  sectionKey,
}: {
  effort: EffortSummary;
  query: string;
  activeBlockId: string | null;
  agentsView: AgentsView;
  agentsMenu: readonly SectionMenuGroup[];
  mode?: "effort" | "quick";
  parentRowId?: string;
  sectionKey?: string;
}) {
  useSeenVersion(); // re-filter when a chat is opened (read) or a block finishes
  const navigate = useNavigate();
  const { value: home, error, retry } = useEffortHomeState(effort.name);
  // An effort whose session is gone, or archived: its chats, read only, from the archive.
  const chats = useArchived(effort.live ? null : home ?? null);
  const { selection, selecting } = useBlockSelection();
  const [closing, setClosing] = useState<CloseRequest | null>(null);
  const [making, setMaking] = useState(false);
  // Closed blocks leave the selection.
  useEffect(() => {
    if (home) setSelection((s) => (s.effort === effortKey(effort) ? keepOnly(s, new Set(home.blocks.map((b) => b.id))) : s));
  }, [home, effort.name]);
  const [groupsCollapsed, setGroupCollapsed] = usePersistedRecord(GROUPS_COLLAPSED_KEY);
  const [burstRestExpanded, setBurstRestExpanded] = usePersistedRecord(BURST_REST_EXPANDED_KEY);
  if (error)
    return (
      <li className="list-none px-2 py-1">
        <LoadError title={`Could not load ${effort.session}`} error={error} retry={retry} />
      </li>
    );
  if (!home) {
    return (
      <li className="list-none px-2.5 ps-9 py-2 text-xs text-sidebar-muted-foreground">Loading…</li>
    );
  }
  const leadTree = mode !== "effort" ? projectLeadTree(home.blocks, home.orchestrator) : null;
  const { orchestrator, agents, groups } = sidebarTree(leadTree ? leadTree.quick : home.blocks, home.orchestrator);
  const unreadIds = unreadAgentIds(agents, home.inbox, visitedAt);
  const markBlocksRead = (ids: Iterable<string>) => markVisited(...Array.from(ids, (id) => ({
    id, generation: doneReport(home.inbox, id)?.generation,
  })));
  // Its own name, session or orchestrator matched: every row under it shows.
  const effortMatches = !!query && effortSearch(effort, home, query, mode).self;
  const matches = (block: Block) => !query || effortMatches || block.name.toLowerCase().includes(query);
  // Searching turns the Show preset off: every match shows (all of them when the effort's name matches).
  const { rows, rest } = agentRows(agents, {
    inbox: home.inbox,
    sort: agentsView.sort,
    show: effortMatches ? "all" : agentsView.show,
    query: effortMatches ? "" : query,
    activeId: activeBlockId,
    unread: (b) => unreadIds.has(b.id),
  });
  // The effort's orchestrator, first under its folder as on the dashboard (a project's Team lead row stands for it).
  const orchestratorShown = mode === "effort" && orchestrator && matches(orchestrator) ? orchestrator : null;
  const shownGroups = (mode === "quick" ? [] : groups).map((g) => ({ ...g, blocks: g.blocks.filter(matches) })).filter((g) => g.blocks.length > 0);
  const folderRow = parentRowId ?? sidebarFolderRowId(effortKey(effort));
  // A plain Rex session: its blocks, and the one action that makes it an effort.
  const makeEffort =
    plainSession(effort) && api.init ? (
      <li key="init" className="list-none px-2.5 ps-9 py-1">
        <button
          type="button"
          className="min-h-6 text-xs text-sidebar-muted-foreground underline-offset-2 hover:text-sidebar-foreground hover:underline disabled:opacity-50"
          disabled={making}
          onClick={() => {
            setMaking(true);
            api
              .init!(effort.name)
              // The portfolio now lists the session as an effort.
              .then(refreshEfforts, (e) => alert(String(e))).finally(() => setMaking(false));
          }}
        >
          {making ? "Making it an effort…" : "Make this an effort"}
        </button>
      </li>
    ) : null;
  const open = (id: string) =>
    void navigate({ to: "/$host/$effort/$block", params: { host: effort.host, effort: effort.name, block: id } });
  const agentsKey = sectionKey ?? `${effortKey(effort)}:agents`;
  // Searching opens every section with a match.
  const agentsOpen = !!query || !(groupsCollapsed[agentsKey] ?? false);
  const restKey = burstRestFoldKey(agentsKey, agentsView.show);
  const restRowId = `group:burst-rest:${restKey}`;
  const restOpen = burstRestExpanded[restKey] ?? false;
  const groupOpen = (g: (typeof shownGroups)[number]) =>
    !!query || !(groupsCollapsed[`${effortKey(effort)}:${g.key}`] ?? g.blocks.length > GROUP_OPEN_MAX);
  // The rows on screen, top to bottom: what a shift-click selects between.
  const ordered = [
    ...(orchestratorShown ? [orchestratorShown.id] : []),
    ...(agentsOpen ? rows.map((r) => r.block.id) : []),
    ...shownGroups.flatMap((g) => (groupOpen(g) ? g.blocks.map((b) => b.id) : [])),
  ];
  const mine = selection.effort === effortKey(effort);
  const selectedBlocks = mine ? home.blocks.filter((b) => selection.ids.has(b.id)) : [];
  // t3code's rules: cmd-click toggles, shift-click selects a range, a tap in Select mode toggles; a plain click opens.
  const onActivate = (block: Block, event: MouseEvent | KeyboardEvent) => {
    if (isMacPlatform(navigator.platform) ? event.metaKey : event.ctrlKey)
      return setSelection((s) => toggle(s, effortKey(effort), block.id, activeBlockId));
    if (event.shiftKey) return setSelection((s) => rangeTo(s, effortKey(effort), block.id, ordered, activeBlockId));
    if (selecting === effortKey(effort)) return setSelection((s) => toggle(s, effortKey(effort), block.id));
    clearSelection();
    open(block.id);
  };
  const retire = (blocks: Block[]) => {
    const closable = blocks.filter((b) => closeVerb(b));
    if (closable.length) setClosing({ effort: effort.name, blocks: closable });
  };
  const copyId = (id: string) =>
    void navigator.clipboard.writeText(id).then(
      () => toastManager.add({ type: "success", title: "Copied the block id", description: id }),
      (e: unknown) => toastManager.add({ type: "error", title: "Could not copy", description: errorText(e) }),
    );
  const actionsOf = (block: Block): RowAction[] => {
    if (mine && selection.ids.has(block.id) && selection.ids.size > 1) {
      const n = selectedBlocks.length;
      return [
        { label: `Mark ${n} read`, icon: <CheckCheckIcon />, onClick: () => markBlocksRead(selectedBlocks.map((b) => b.id)) },
        { label: "Clear selection", icon: <XIcon />, onClick: clearSelection },
        "separator",
        {
          label: `Retire ${selectedBlocks.filter((b) => closeVerb(b)).length} selected`,
          icon: <PowerIcon />,
          destructive: true,
          disabled: !api.closeBlock || !selectedBlocks.some((b) => closeVerb(b)),
          onClick: () => retire(selectedBlocks),
        },
      ];
    }
    const verb = closeVerb(block);
    const report = doneReport(home.inbox, block.id);
    const isUnread = unreadCompletion(block, report, visitedAt(block.id, report));
    return [
      { label: "Open in Rex", icon: <RexIcon />, onClick: () => void openInRex(block.id) },
      isUnread
        ? { label: "Mark read", icon: <CheckCheckIcon />, onClick: () => markBlocksRead([block.id]) }
        : { label: "Mark unread", icon: <MailIcon />, onClick: () => markUnread(block.id) },
      { label: "Copy block id", icon: <CopyIcon />, onClick: () => copyId(block.id) },
      ...(verb
        ? (["separator", { label: `${verb}…`, icon: <PowerIcon />, destructive: true, disabled: !api.closeBlock, onClick: () => retire([block]) }] as RowAction[])
        : []),
    ];
  };
  const row = (block: Block, depth: number, receded = false, parent = folderRow) => (
    <SidebarThreadRow
      key={block.id}
      block={block}
      depth={depth}
      receded={receded}
      needsYou={needsYou(block, home.inbox)}
      report={doneReport(home.inbox, block.id)}
      isActive={block.id === activeBlockId}
      selected={mine && selection.ids.has(block.id)}
      navigationParent={parent}
      onActivate={(event) => onActivate(block, event)}
      actions={actionsOf(block)}
    />
  );
  const closeDialog = closing ? <CloseBlocksDialog key="close-dialog" request={closing} onClose={() => setClosing(null)} /> : null;
  if (mode !== "quick" && !orchestratorShown && agents.length === 0 && shownGroups.length === 0 && !query) {
    if (!effort.live && chats?.length)
      // Orchestrator first, then its blocks, newest first: each opens its chat read only.
      return [
        ...[...chats].sort((a, b) => Number(b.role === "orchestrator") - Number(a.role === "orchestrator")).map((a) => (
          <SidebarThreadRow
            key={a.id}
            block={archivedAsBlock(a)}
            depth={0}
            receded
            ownerLabel="read only"
            isActive={a.id === activeBlockId}
            navigationParent={folderRow}
            onActivate={() => open(a.id)}
          />
        )),
        makeEffort,
      ];
    return [
      <li key="empty" className="list-none px-2.5 ps-9 py-2 text-xs text-sidebar-muted-foreground">
        {emptyEffortLine(effort, chats)}
      </li>,
      makeEffort,
    ];
  }
  const finished = finishedAgents(agents, home.inbox);
  const markAllRead = {
    label: "Mark all read",
    icon: <CheckCheckIcon aria-hidden />,
    disabled: unreadIds.size === 0,
    onClick: () => markBlocksRead(unreadIds),
  };
  const agentsActions = [
    {
      label: `Retire finished (${finished.length})`,
      icon: <PowerIcon />,
      disabled: !finished.length || !api.closeBlock,
      onClick: () => retire(finished),
    },
    markAllRead,
    selecting === effortKey(effort)
      ? { label: "Done selecting", icon: <XIcon />, onClick: clearSelection }
      : { label: "Select…", icon: <ListChecksIcon />, onClick: () => setSelecting(effortKey(effort)) },
  ];
  // While some rows are selected (or in Select mode): what to do with them, at the foot of the folder.
  const selectionBar =
    mine && (selection.ids.size > 0 || selecting === effortKey(effort)) ? (
      <li
        key="selection"
        className="sticky bottom-0 z-[2] mx-1 my-1 flex list-none items-center gap-1 rounded-lg border border-sidebar-border bg-sidebar px-2 py-1 shadow-xs"
      >
        <span className="min-w-0 flex-1 truncate ps-1 text-xs text-sidebar-muted-foreground">
          {selectedBlocks.length ? `${selectedBlocks.length} selected` : "Tap rows to select"}
        </span>
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label="Mark read"
          title="Mark read"
          disabled={!selectedBlocks.length}
          onClick={() => markBlocksRead(selectedBlocks.map((b) => b.id))}
        >
          <CheckCheckIcon />
        </Button>
        <Button
          size="xs"
          variant="destructive-outline"
          disabled={!api.closeBlock || !selectedBlocks.some((b) => closeVerb(b))}
          onClick={() => retire(selectedBlocks)}
        >
          Retire
        </Button>
        <Button size="icon-xs" variant="ghost-muted" aria-label="Clear selection" onClick={clearSelection}>
          <XIcon />
        </Button>
      </li>
    ) : null;
  const agentsSection =
    (agents.length > 0 || mode === "quick") && (mode === "quick" || !query || rows.length > 0)
      ? [
          <SidebarSectionHeader
            key="group:agents"
            label="Bursts"
            projectLevel={mode === "quick"}
            count={rows.length}
            expanded={agentsOpen}
            onToggle={() => setGroupCollapsed(agentsKey, agentsOpen)}
            rowId={`group:${agentsKey}`}
            parentRowId={folderRow}
            menu={agentsMenu}
            actions={agentsActions}
            quickAction={markAllRead}
          />,
          ...(agentsOpen ? rows.map((r) => row(r.block, r.depth, r.receded, `group:${agentsKey}`)) : []),
          // What the Show preset leaves out, folded under the live ones: every burst stays one click away.
          ...(agentsOpen && rest.length > 0
            ? [
                <li key={restRowId} className="relative h-7 list-none ps-9 pe-2">
                  <CollapsibleSectionHeader
                    data-sidebar-row={restRowId}
                    data-sidebar-parent={`group:${agentsKey}`}
                    expanded={restOpen}
                    tone="muted"
                    onClick={() => setBurstRestExpanded(restKey, !restOpen)}
                    accessory={<span className="font-normal tabular-nums">{rest.length}</span>}
                  >
                    {agentsView.show === "active" ? "Completed" : "Other"}
                  </CollapsibleSectionHeader>
                </li>,
                ...(restOpen ? rest.map((b) => row(b, 1, false, restRowId)) : []),
              ]
            : []),
        ]
      : [];
  return [
    makeEffort,
    orchestratorShown ? row(orchestratorShown, 0) : null,
    ...agentsSection,
    ...shownGroups.flatMap((g) => {
      const key = `${effortKey(effort)}:${g.key}`;
      const open = groupOpen(g);
      return [
        <SidebarSectionHeader
          key={`group:${g.key}`}
          label={g.label}
          count={g.blocks.length}
          expanded={open}
          onToggle={() => setGroupCollapsed(key, open)}
          rowId={`group:${key}`}
          parentRowId={folderRow}
        />,
        ...(open ? g.blocks.map((b) => row(b, 0, false, `group:${key}`)) : []),
      ];
    }),
    selectionBar,
    closeDialog,
  ];
}

export default function Sidebar() {
  useSeenVersion();
  const gt = useGT();
  const navigate = useNavigate();
  const { setOpenMobile } = useSidebar();
  const { value: efforts, error: effortsError, retry: retryEfforts } = useEffortsState();
  const params = useParams({ strict: false }) as { host?: string; effort?: string; block?: string; projectKey?: string };
  const routeEffortKey = params.host && params.effort ? `${params.host}:${params.effort}` : null;
  const [expanded, setExpanded] = usePersistedRecord(FOLDERS_EXPANDED_KEY);
  const [activityByProject, setActivity] = usePersistedRecord(PROJECT_ACTIVITY_KEY);
  const [projectsCollapsed, setProjectCollapsed] = usePersistedRecord(PROJECT_GROUPS_COLLAPSED_KEY);
  const [selectedScope, setSelectedScope] = useState<string | null>(null);
  const [hostsCollapsed, setHostCollapsed] = usePersistedRecord(HOSTS_COLLAPSED_KEY);
  const [groupsCollapsed, setGroupCollapsed] = usePersistedRecord(GROUPS_COLLAPSED_KEY);
  const [searchQuery, setSearchQuery] = useState("");
  const [agentsView, setAgentsView] = useAgentsView();
  const agentsMenu: SectionMenuGroup[] = [
    {
      label: "Show",
      value: agentsView.show,
      defaultValue: AGENTS_VIEW.show,
      options: [
        { value: "active", label: "Open" },
        { value: "working", label: "Working" },
        { value: "needs-you", label: "Needs you" },
        { value: "all", label: "All" },
      ],
      onChange: (v) => setAgentsView({ show: v as AgentShow }),
    },
    {
      label: "Sort",
      value: agentsView.sort,
      defaultValue: AGENTS_VIEW.sort,
      options: [
        { value: "status", label: "Status" },
        { value: "recent", label: "Recent" },
        { value: "name", label: "Name" },
      ],
      onChange: (v) => setAgentsView({ sort: v as AgentSort }),
    },
  ];
  const [upkeep, setUpkeep] = useState<{ effort: string; kind: Upkeep } | null>(null);
  const [making, setMaking] = useState<string | null>(null);
  const effortActions = (e: EffortSummary): RowAction[] => {
    if (e.archived) return []; // its session is gone: nothing to open, sweep or archive
    const live = e.live && isEffort(e);
    return [
      {
        label: "Open in Rex",
        icon: <RexIcon />,
        disabled: !e.live || !e.orchestrator,
        onClick: () => e.orchestrator && void openInRex(e.orchestrator),
      },
      ...(isEffort(e)
        ? [{ label: "Sweep finished work…", icon: <BrushCleaningIcon />, disabled: !live || !api.sweep, onClick: () => setUpkeep({ effort: e.name, kind: "sweep" }) }]
        : [
            {
              label: making === e.session ? "Making it an effort…" : "Make this an effort",
              icon: <ZapIcon />,
              disabled: !e.live || !api.init || making !== null,
              onClick: () => {
                setMaking(e.session);
                api
                  .init!(e.name)
                  .then(refreshEfforts, (err: unknown) => toastManager.add({ type: "error", title: "Could not make it an effort", description: errorText(err) }))
                  .finally(() => setMaking(null));
              },
            },
          ]),
      ...(isEffort(e)
        ? (["separator", { label: "Archive effort…", icon: <ArchiveIcon />, destructive: true, disabled: !api.closeEffort, /* its session may be gone already */ onClick: () => setUpkeep({ effort: e.name, kind: "close" }) }] as RowAction[])
        : []),
    ];
  };
  const searchInputRef = useRef<HTMLInputElement>(null);
  const rowsRef = useRef<HTMLUListElement>(null);
  // The search field and the rows it finds work from the keyboard (EFT-322): Enter opens the first, arrows move.
  const moveFocus = (index: number, key: string, event: { preventDefault(): void }) => {
    const rows = sidebarResultRows(rowsRef.current);
    const next = stepSidebarResult(rows.length, index, key);
    if (next === null) return;
    event.preventDefault();
    if (next === "field") searchInputRef.current?.focus();
    else rows[next]?.focus();
  };
  const onSearchKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" && query) {
      event.preventDefault();
      sidebarResultRows(rowsRef.current)[0]?.click();
    } else if (event.key === "ArrowDown") moveFocus(-1, event.key, event);
  };
  const onRowsKey = (event: KeyboardEvent<HTMLUListElement>) => {
    // Only from a row itself: a row's menu, portalled, bubbles here too.
    const target = event.target as HTMLElement;
    if (!target.hasAttribute(SIDEBAR_RESULT_ATTRIBUTE)) return;
    moveFocus(sidebarResultRows(rowsRef.current).indexOf(target), event.key, event);
  };
  const query = searchQuery.trim().toLowerCase();

  // The open effort's folder starts open; every other folder opens on a click, since its board is a CLI run.
  const isOpen = (e: EffortSummary) => expanded[effortKey(e)] ?? false;
  // The route's block; null on an effort's dashboard, where the folder itself is the current row (as it is on the
  // orchestrator's page, whose block is no row).
  const activeBlockId = params.block ?? null;

  const current: EffortSummary[] = (efforts ?? []).filter((e) => !e.archived);
  const archivedEfforts = (efforts ?? []).filter((e) => e.archived).sort((a, b) => b.archived!.localeCompare(a.archived!));
  const hosts = [...new Set(current.map((e) => e.host))].sort((a, b) => Number(b === "local") - Number(a === "local") || a.localeCompare(b));
  // Archived starts folded; a search looks inside it anyway.
  const archivedOpen = query.length > 0 || !(hostsCollapsed[ARCHIVED_SHELF] ?? true);

  const recovery = useLeadRecovery();
  const inLeadShell = useSearch({ strict: false }).lead === true;
  const { projects, ungrouped } = projectGroups(current);
  for (const selection of recovery.selections.values()) {
    const key = JSON.stringify([selection.host, selection.key]);
    if (!projects.some(p => p.key === key))
      projects.push({ key, name: selection.name, host: selection.host, efforts: [], lead: null });
  }
  const provisional = (project: SidebarProject) => [...recovery.selections.values()]
    .find(s => JSON.stringify([s.host, s.key]) === project.key);
  const selectedShell = params.projectKey ? recovery.selections.get(params.projectKey) : null;
  const routeScope = sidebarScopeForRoute(efforts ?? [], params.host, params.effort, params.projectKey) ??
    (selectedShell ? JSON.stringify([selectedShell.host, selectedShell.key]) : null);
  const selectedProject = projects.find((p) => p.key === selectedScope);
  const connections = useHosts();
  const connectionStates = new Map((connections.value ?? []).map((h) => [h.name, h.state]));
  const selectedLabel = selectedProject?.name ?? (selectedScope === "*sessions" ? "Other sessions" : selectedScope === "*archived" ? "Archived" : "Choose project");
  useEffect(() => {
    if (routeScope) setSelectedScope(routeScope);
    if (routeScope === "*archived") setHostCollapsed(ARCHIVED_SHELF, false);
  }, [routeEffortKey, routeScope]);
  // A search hides what it does not find, so it reads the boards of the efforts in the chosen scope.
  const scopeEfforts = selectedProject ? [...(selectedProject.lead ? [selectedProject.lead] : []), ...selectedProject.efforts]
    : selectedScope === "*sessions" ? ungrouped : selectedScope === "*archived" ? archivedEfforts : [];
  const scopeHomes = useEffortHomes(query ? scopeEfforts.map((e) => e.name) : []);
  const found = (e: EffortSummary, mode: "effort" | "quick" = "effort") =>
    effortSearch(e, scopeHomes[scopeEfforts.indexOf(e)] ?? null, query, mode);
  const shownInSearch = (e: EffortSummary) => {
    const f = found(e);
    return !query || f.self || f.blocks || f.loading;
  };
  const noMatches = <li key="no-matches" className="list-none px-2.5 py-2 text-xs text-sidebar-muted-foreground">{gt`No matches`}</li>;
  const { open: openProject, opening: openingLead } = recovery;
  // A route change reveals its own ancestry; a chevron can still fold it manually afterwards.
  useEffect(() => {
    // Wait for the portfolio to identify the owner before changing its saved hierarchy on a deep link.
    if (!routeEffortKey || !routeScope || activityByProject[routeScope]) return;
    const project = projects.find((p) => p.key === routeScope);
    setExpanded(routeEffortKey, true);
    if (project) {
      if (project.lead && effortKey(project.lead) === routeEffortKey) {
        if (params.block && params.block !== project.lead.orchestrator) setGroupCollapsed(`${project.key}:bursts`, false);
      } else setProjectCollapsed(`${project.key}:efforts`, false);
      setHostCollapsed(project.host, false);
    }
  }, [routeEffortKey, params.block, routeScope]);

  const openEffort = (e: Pick<EffortSummary, "name" | "host" | "orchestrator">) => {
    const previous = current.find((p) => effortKey(p) === routeEffortKey);
    if (previous && previous.projectKey && !previous.isProjectLead && effortKey(previous) !== effortKey(e))
      setExpanded(effortKey(previous), false);
    setExpanded(effortKey(e), true);
    setOpenMobile(false);
    if (e.orchestrator) void navigate({ to: "/$host/$effort/$block", params: { host: e.host, effort: e.name, block: e.orchestrator } });
    else void navigate({ to: "/$host/$effort", params: { host: e.host, effort: e.name } });
  };
  const openLead = (project: SidebarProject, reason = "item-press") => {
    if (reason !== "item-press") return;
    const saved = !project.lead && !project.efforts.length && provisional(project);
    if (saved) recovery.resume(saved);
    else void openProject({ kind: "project", project });
  };
  const [adding, setAdding] = useState(false);
  // A Mac with no other hosts chooses the folder natively (owning-root check, Git setup); with hosts, the folder
  // browser picks the host too.
  const nativeAdd = !!window.desktopBridge?.chooseProjectFolder && !connections.value?.length;
  const addProject = async (where?: { host: string; path: string }) => {
    if (await openProject(where ? { kind: "add", ...where } : { kind: "add" })) setSearchQuery("");
  };

  const effortRows = (effort: EffortSummary, parentRowId?: string, folderQuery = query, forceOpen = false) => {
    const f = folderQuery ? found(effort) : null;
    // Searching opens a folder only to show the rows that match in it.
    const open = !!f?.blocks || forceOpen || isOpen(effort);
    const key = effortKey(effort);
    const summary = effortAttentionSummary(effort, visitedAt);
    // An open folder lists the orchestrator's own row, which is the current row on its page.
    const onEffortPage = key === routeEffortKey && (!params.block || (params.block === effort.orchestrator && !open));
    return [
      <SidebarProjectFolderHeader
        key={`folder:${key}`}
        title={effort.session}
        icon={isEffort(effort) ? <EffortIcon /> : <TerminalIcon aria-hidden strokeWidth={1.5} className="size-3 shrink-0 text-sidebar-muted-foreground/60" />}
        rowId={sidebarFolderRowId(key)}
        parentRowId={parentRowId}
        live={effort.live}
        colorKey={effort.name}
        dot={effortState(effort) === "gone" ? "gone" : attentionStatus(summary, effort.problems.length > 0)}
        dotTitle={effortState(effort) === "gone" ? goneReason(effort) : undefined}
        summary={summary}
        problems={effort.problems}
        collapsed={!open}
        active={onEffortPage}
        hiddenCount={effort.live_bursts}
        actions={effortActions(effort)}
        onOpen={() => openEffort(effort)}
        onToggle={() => setExpanded(key, !open)}
      />,
      open ? <EffortFolderRows key={`rows:${key}`} effort={effort} query={folderQuery}
        activeBlockId={key === routeEffortKey ? activeBlockId : null}
        agentsView={agentsView} agentsMenu={agentsMenu} /> : null,
    ];
  };
  const projectRows = (project: SidebarProject) => {
    const rowId = `project:${project.key}`;
    const projectMatches = !!query && project.name.toLowerCase().includes(query);
    const lead = project.lead;
    const projectKey = (lead ?? project.efforts[0])?.projectKey ?? provisional(project)?.key;
    const leadSummary = lead ? effortAttentionSummary(lead, visitedAt) : undefined;
    const effortsKey = `${project.key}:efforts`;
    const active = activityByProject[project.key] ?? false;
    // Active only: the efforts that are working, need you or have a problem, opened so their bursts show.
    const shownEfforts = active ? activeEfforts(project.efforts, visitedAt) : project.efforts;
    const foldKey = active ? `${project.key}:activity` : effortsKey;
    const effortsOpen = !!query || !(projectsCollapsed[foldKey] ?? false);
    const burstsKey = `${project.key}:bursts`;
    const burstsOpen = !!query || !(groupsCollapsed[burstsKey] ?? false);
    // A search keeps the rows it finds: the Team lead (or its orchestrator), the Dashboard, efforts and bursts.
    const searching = !!query && !projectMatches;
    const leadFound = lead ? found(lead, "quick") : null;
    const leadShown = !searching || searchMatches("Team lead", query) || !!leadFound?.self;
    const dashboardShown = !searching || searchMatches("Dashboard", query);
    const listedEfforts = searching ? shownEfforts.filter(shownInSearch) : shownEfforts;
    const burstsShown = !searching || (!!leadFound && (leadFound.blocks || leadFound.loading));
    const nothing = searching && !leadShown && !dashboardShown && !listedEfforts.length && !burstsShown;
    return [
      <li key={`${rowId}:children`} className="list-none">
        <ul aria-label={project.name} className="flex flex-col gap-px">
          {nothing ? noMatches : null}
          {leadShown ? <SidebarProjectFolderHeader title={openingLead === project.key ? "Starting team lead…" : "Team lead"}
            icon={<BotIcon aria-hidden strokeWidth={1.5} className="size-3 shrink-0 text-sidebar-muted-foreground/60" />}
            rowId={`${rowId}:lead`} parentRowId={rowId} collapsed={false} hiddenCount={0}
            active={(inLeadShell && params.projectKey === projectKey) || (!!lead && effortKey(lead) === routeEffortKey && params.block === lead.orchestrator)}
            live={lead?.live} dot={leadSummary ? attentionStatus(leadSummary, !!lead?.problems.length) : null}
            summary={leadSummary} problems={lead?.problems}
            actions={lead ? effortActions(lead) : []}
            disabled={!lead && !api.openProjectLead}
            onOpen={() => void openLead(project)} /> : null}
          {dashboardShown ? <SidebarProjectFolderHeader title="Dashboard"
            icon={<LayoutDashboardIcon aria-hidden strokeWidth={1.5} className="size-3 shrink-0 text-sidebar-muted-foreground/60" />}
            rowId={`${rowId}:dashboard`} parentRowId={rowId} collapsed={false} hiddenCount={0}
            active={!inLeadShell && !!projectKey && params.projectKey === projectKey}
            onOpen={() => { if (projectKey) { setOpenMobile(false); void navigate({ to: "/projects/$projectKey", params: { projectKey }, search: {} }); } }} /> : null}
          {!searching || listedEfforts.length ? <SidebarSectionHeader label="Efforts" count={listedEfforts.length} projectLevel
            expanded={effortsOpen} onToggle={() => setProjectCollapsed(foldKey, effortsOpen)}
            quickAction={{
              // The label names what a press does; aria-pressed says the filter is on.
              label: active ? "Show all efforts" : "Show active efforts only", pressed: active,
              title: active
                ? "Showing efforts that are working, need you or have problems. Show all efforts"
                : "Show only efforts that are working, need you or have problems",
              icon: active ? <EyeIcon aria-hidden /> : <EyeOffIcon aria-hidden />,
              onClick: () => setActivity(project.key, !active),
            }}
            rowId={`group:${effortsKey}`} parentRowId={rowId} /> : null}
          {effortsOpen && (!searching || listedEfforts.length) ? <li className="list-none"><ul aria-label={`${project.name} efforts`} className="flex flex-col gap-px ps-3.5">
            {listedEfforts.flatMap((e) => effortRows(e, `group:${effortsKey}`, projectMatches ? "" : query, active))}
            {active && !shownEfforts.length && !searching ? (
              <li className="px-2.5 ps-5.5 py-2 text-xs text-sidebar-muted-foreground">
                No efforts are working, need you or have problems.
              </li>
            ) : null}
          </ul></li> : null}
          {!burstsShown ? null : lead ? <EffortFolderRows effort={lead} mode="quick" parentRowId={rowId} sectionKey={burstsKey}
            query={projectMatches ? "" : query} activeBlockId={effortKey(lead) === routeEffortKey ? activeBlockId : null}
            agentsView={agentsView} agentsMenu={agentsMenu} /> : <SidebarSectionHeader label="Bursts" count={0}
            projectLevel
            expanded={burstsOpen} onToggle={() => setGroupCollapsed(burstsKey, burstsOpen)}
            rowId={`group:${burstsKey}`} parentRowId={rowId} />}
        </ul>
      </li>,
    ];
  };

  return (
    <>
      <SidebarChromeHeader isElectron={isElectron} />
      <AddProjectDialog open={adding} onOpenChange={setAdding} onChoose={(host, path) => void addProject({ host, path })} />
      <SidebarContent
        className="min-h-full"
        fixedHeader={
          <SidebarGroup className="z-[1] gap-1">
            <Select value={selectedScope} onValueChange={(key, details) => {
              if (!key) return;
              if (key === ADD_PROJECT) {
                if (details.reason === "item-press") { if (nativeAdd) void addProject(); else setAdding(true); }
                return;
              }
              if (details.reason !== "item-press") return;
              setSelectedScope(key);
              setSearchQuery("");
              const project = projects.find((p) => p.key === key);
              if (project) void openLead(project, details.reason);
            }}>
              <SelectTrigger variant="ghost" aria-label="Project" data-sidebar-row={selectedProject ? `project:${selectedProject.key}` : undefined}
                className="h-8 w-full min-w-0 px-2 text-sm text-sidebar-foreground">
                <SelectValue>
                  <span className="flex min-w-0 items-center gap-1.5">
                    {selectedProject && selectedProject.host !== "local" ? <HostDot state={connectionStates.get(selectedProject.host)} /> : null}
                    <span className="min-w-0 truncate">{selectedLabel}</span>
                  </span>
                </SelectValue>
              </SelectTrigger>
              <SelectPopup alignItemWithTrigger={false} className="max-w-(--anchor-width)">
                {projects.map((p) => <SelectItem key={p.key} value={p.key}>
                  <span className="block truncate">{p.name}</span>
                  {projects.filter((other) => other.name === p.name).length > 1 || p.host !== "local"
                    ? <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                      {p.host !== "local" ? <HostDot state={connectionStates.get(p.host)} /> : null}
                      <span className="min-w-0 truncate"><span className={connectionLive(connectionStates.get(p.host)) ? "text-success-foreground" : undefined}>{hostLabel(p.host)}</span> · {projectLocation(p) || provisional(p)?.root}</span>
                    </span> : null}
                </SelectItem>)}
                {ungrouped.length > 0 ? <SelectItem value="*sessions">Other sessions</SelectItem> : null}
                {archivedEfforts.length > 0 ? <SelectItem value="*archived">Archived</SelectItem> : null}
                {nativeAdd || (api.addProject && api.folders) ? <>
                  {projects.length > 0 || ungrouped.length > 0 || archivedEfforts.length > 0 ? <SelectSeparator /> : null}
                  <SelectItem value={ADD_PROJECT}>
                    <span className="flex items-center gap-2"><PlusIcon aria-hidden />Add project…</span>
                  </SelectItem>
                </> : null}
              </SelectPopup>
            </Select>
            <SidebarThreadHeader
              searchInputRef={searchInputRef}
              searchQuery={searchQuery}
              onSearchQueryChange={setSearchQuery}
              isSearching={query.length > 0}
              onClearSearch={() => setSearchQuery("")}
              onSearchKey={onSearchKey}
              {...(api.newEffort ? {
                onNewEffort: () => {
                  setOpenMobile(false);
                  // The chosen project's folder is where its new effort starts.
                  void navigate({ to: "/new", search: selectedProject ? { project: selectedProject.key } : {} });
                },
              } : {})}
            />
          </SidebarGroup>
        }
      >
        <SidebarGroup className="flex-1" role="presentation">
          {effortsError ? (
            <LoadError className="mx-2 mb-2" title="Could not list efforts" error={effortsError} retry={retryEfforts} />
          ) : null}
          {efforts && efforts.length === 0 ? (
            <div className="flex flex-col items-center gap-2 px-2 py-6 text-center text-xs text-muted-foreground/60">
              {gt`No efforts yet`}
            </div>
          ) : null}
          {/* The first portfolio is a CLI run of up to ~30 s: folder-shaped skeletons, never an empty list. */}
          {efforts === null && !effortsError ? (
            <ul aria-busy="true" aria-label={gt`Loading efforts`} className="flex flex-col gap-2">
              {["w-28", "w-20", "w-24"].map((w) => (
                <li key={w} className="flex h-8 list-none items-center gap-2.5 px-(--sidebar-row-content-inset)">
                  <Skeleton className="size-4 shrink-0" />
                  <Skeleton shape="pill" className={`h-3 ${w}`} />
                </li>
              ))}
            </ul>
          ) : null}
          <ul ref={rowsRef} role="presentation" className="relative flex flex-1 flex-col gap-px" onKeyDown={onRowsKey}>
            {selectedProject ? projectRows(selectedProject) : null}
            {selectedScope === "*sessions" ? hosts.map((host) => {
              const hostEfforts = ungrouped.filter((e) => e.host === host && shownInSearch(e));
              if (!hostEfforts.length) return null;
              const collapsed = hostsCollapsed[host] ?? false;
              return [
                hosts.length > 1 || host !== "local" ? (
                  <li key={`host:${host}`} className="relative mx-0.5 h-8 list-none">
                    <CollapsibleSectionHeader
                      data-sidebar-row={`shelf:${host}`}
                      expanded={!collapsed}
                      tone="muted"
                      onClick={() => setHostCollapsed(host, !collapsed)}
                      accessory={<span className="font-normal tabular-nums">{hostEfforts.length}</span>}
                    >
                      {hostLabel(host)}
                    </CollapsibleSectionHeader>
                  </li>
                ) : null,
                ...(collapsed && !query ? [] : [
                  ...hostEfforts.flatMap((e) => effortRows(e)),
                ]),
              ];
            }) : null}
            {selectedScope === "*archived" && archivedEfforts.length ? (
              <li key="shelf:archived" className="relative mx-0.5 mt-3 h-8 list-none">
                <CollapsibleSectionHeader
                  data-sidebar-row={`shelf:${ARCHIVED_SHELF}`}
                  expanded={archivedOpen}
                  tone="muted"
                  onClick={() => setHostCollapsed(ARCHIVED_SHELF, archivedOpen)}
                  accessory={<span className="font-normal tabular-nums">{archivedEfforts.length}</span>}
                >
                  Archived
                </CollapsibleSectionHeader>
              </li>
            ) : null}
            {selectedScope === "*archived" && archivedOpen ? archivedEfforts.filter(shownInSearch).flatMap((e) => effortRows(e)) : null}
            {query && !selectedProject && scopeEfforts.length && !scopeEfforts.some(shownInSearch) ? noMatches : null}
          </ul>
        </SidebarGroup>
      </SidebarContent>
      {upkeep ? <UpkeepDialog kind={upkeep.kind} effort={upkeep.effort} onClose={() => setUpkeep(null)} /> : null}
      <SidebarChromeFooter />
    </>
  );
}
