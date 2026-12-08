// Ported from t3code apps/web/src/components/Sidebar.tsx: the "boring sidebar" with project folders, reduced to
// what rex-effort has: hosts (shelf headers) → efforts (project folders; the row stands for the effort and its
// orchestrator) → blocks in collapsible sections: Agents (bursts and hand-started agents nested by parent, with a
// Show / Sort menu), Services, Shells, Recorders. Dropped: drafts, pinned / working / snoozed / settled
// shelves, drag and drop, project scope, thread search over messages (search filters names here), jump hints,
// context menus, rename, settle / snooze, provider stacks, file drops and the add-project flow.
import { useSeenVersion, visitedAt } from "~/lib/blockSeen";
import { unread } from "~/lib/blockSeen.logic";
import { useNavigate, useParams } from "@tanstack/react-router";
import {
  ArchiveIcon,
  BrushCleaningIcon,
  CheckCheckIcon,
  CopyIcon,
  ListChecksIcon,
  MailIcon,
  PowerIcon,
  SquareArrowOutUpRightIcon,
  XIcon,
  ZapIcon,
} from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";

import type { Block, EffortSummary } from "../../../shared/effort";
import { isElectron } from "../env";
import { api, refreshEfforts, useEffortHomeState, useEffortsState } from "../lib/api";
import { markUnread, markVisited } from "../lib/blockSeen";
import { clearSelection, setSelecting, setSelection, useBlockSelection } from "../lib/blockSelection";
import { keepOnly, rangeTo, toggle } from "../lib/blockSelection.logic";
import { isMacPlatform } from "../lib/utils";
import { LoadError } from "./LoadError";
import { useGT } from "../lib/i18n";
import { lastEffortTab } from "./EffortViewToggle";
import {
  agentRows,
  closeVerb,
  finishedAgents,
  needsYou,
  sidebarTree,
  type AgentShow,
  type AgentSort,
} from "./Sidebar.logic";
import { UpkeepDialog, type Upkeep } from "./dashboard/DashboardActions";
import { CloseBlocksDialog, type CloseRequest } from "./sidebar/CloseBlocksDialog";
import { NewEffortDialog } from "./sidebar/NewEffortDialog";
import type { RowAction } from "./sidebar/SidebarRowMenu";
import { Button } from "./ui/button";
import { toastManager } from "./ui/toast";
import { SidebarChromeFooter, SidebarChromeHeader } from "./sidebar/SidebarChrome";
import { SidebarProjectFolderHeader, sidebarFolderRowId } from "./sidebar/SidebarProjectFolderHeader";
import { SidebarSectionHeader, type SectionMenuGroup } from "./sidebar/SidebarSectionHeader";
import { SidebarThreadHeader } from "./sidebar/SidebarThreadHeader";
import { SidebarThreadRow } from "./sidebar/SidebarThreadRow";
import { CollapsibleSectionHeader } from "./ui/collapsible-section-header";
import { SidebarContent, SidebarGroup } from "./ui/sidebar";
import { Skeleton } from "./ui/skeleton";

const FOLDERS_EXPANDED_KEY = "rex-effort:sidebar:folders-expanded";
const HOSTS_COLLAPSED_KEY = "rex-effort:sidebar:hosts-collapsed";
/** The Archived efforts shelf's key in HOSTS_COLLAPSED_KEY (a host is never named so). */
const ARCHIVED_SHELF = "*archived";
const GROUPS_COLLAPSED_KEY = "rex-effort:sidebar:groups-collapsed";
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

function EffortFolderRows({
  effort,
  query,
  activeBlockId,
  agentsView,
  agentsMenu,
}: {
  effort: EffortSummary;
  query: string;
  activeBlockId: string | null;
  agentsView: AgentsView;
  agentsMenu: readonly SectionMenuGroup[];
}) {
  useSeenVersion(); // re-filter when a chat is opened (read) or a block finishes
  const navigate = useNavigate();
  const { value: home, error, retry } = useEffortHomeState(effort.name);
  const { selection, selecting } = useBlockSelection();
  const [closing, setClosing] = useState<CloseRequest | null>(null);
  const [making, setMaking] = useState(false);
  // Closed blocks leave the selection.
  useEffect(() => {
    if (home) setSelection((s) => (s.effort === effort.name ? keepOnly(s, new Set(home.blocks.map((b) => b.id))) : s));
  }, [home, effort.name]);
  const [groupsCollapsed, setGroupCollapsed] = usePersistedRecord(GROUPS_COLLAPSED_KEY);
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
  const { agents, groups } = sidebarTree(home.blocks, home.orchestrator);
  const effortMatches = !!query && effort.name.toLowerCase().includes(query);
  const matches = (block: Block) => !query || effortMatches || block.name.toLowerCase().includes(query);
  // Searching turns the Show preset off: every match shows (all of them when the effort's name matches).
  const { rows, rest } = agentRows(agents, {
    inbox: home.inbox,
    sort: agentsView.sort,
    show: effortMatches ? "all" : agentsView.show,
    query: effortMatches ? "" : query,
    activeId: activeBlockId,
    unread: (b) => b.state === "done" && unread(b.since, visitedAt(b.id)),
  });
  const shownGroups = groups.map((g) => ({ ...g, blocks: g.blocks.filter(matches) })).filter((g) => g.blocks.length > 0);
  const folderRow = sidebarFolderRowId(effortKey(effort));
  // A plain Rex session: its blocks, and the one action that makes it an effort.
  const makeEffort =
    !effort.effort && api.init ? (
      <li key="init" className="list-none px-2.5 ps-9 py-1">
        <button
          type="button"
          className="text-xs text-sidebar-muted-foreground underline-offset-2 hover:text-sidebar-foreground hover:underline disabled:opacity-50"
          disabled={making}
          onClick={() => {
            setMaking(true);
            api
              .init!(effort.session)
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
  const agentsKey = `${effortKey(effort)}:agents`;
  // Searching opens every section with a match.
  const agentsOpen = !!query || !(groupsCollapsed[agentsKey] ?? false);
  // Completed starts folded.
  const completedKey = `${effortKey(effort)}:completed`;
  const completedOpen = !(groupsCollapsed[completedKey] ?? true);
  const groupOpen = (g: (typeof shownGroups)[number]) =>
    !!query || !(groupsCollapsed[`${effortKey(effort)}:${g.key}`] ?? g.blocks.length > GROUP_OPEN_MAX);
  // The rows on screen, top to bottom: what a shift-click selects between.
  const ordered = [
    ...(agentsOpen ? rows.map((r) => r.block.id) : []),
    ...shownGroups.flatMap((g) => (groupOpen(g) ? g.blocks.map((b) => b.id) : [])),
  ];
  const mine = selection.effort === effort.name;
  const selectedBlocks = mine ? home.blocks.filter((b) => selection.ids.has(b.id)) : [];
  // t3code's rules: cmd-click toggles, shift-click selects a range, a tap in Select mode toggles; a plain click opens.
  const onActivate = (block: Block, event: MouseEvent | KeyboardEvent) => {
    if (isMacPlatform(navigator.platform) ? event.metaKey : event.ctrlKey)
      return setSelection((s) => toggle(s, effort.name, block.id, activeBlockId));
    if (event.shiftKey) return setSelection((s) => rangeTo(s, effort.name, block.id, ordered, activeBlockId));
    if (selecting === effort.name) return setSelection((s) => toggle(s, effort.name, block.id));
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
      (e: unknown) => toastManager.add({ type: "error", title: "Could not copy", description: String(e) }),
    );
  const actionsOf = (block: Block): RowAction[] => {
    if (mine && selection.ids.has(block.id) && selection.ids.size > 1) {
      const n = selectedBlocks.length;
      return [
        { label: `Mark ${n} read`, icon: <CheckCheckIcon />, onClick: () => markVisited(...selectedBlocks.map((b) => b.id)) },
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
    const isUnread = unread(block.since, visitedAt(block.id));
    return [
      { label: "Open in Rex", icon: <SquareArrowOutUpRightIcon />, onClick: () => void api.openInRex(block.id) },
      isUnread
        ? { label: "Mark read", icon: <CheckCheckIcon />, onClick: () => markVisited(block.id) }
        : { label: "Mark unread", icon: <MailIcon />, onClick: () => markUnread(block.id) },
      { label: "Copy block id", icon: <CopyIcon />, onClick: () => copyId(block.id) },
      ...(verb
        ? (["separator", { label: `${verb}…`, icon: <PowerIcon />, destructive: true, disabled: !api.closeBlock, onClick: () => retire([block]) }] as RowAction[])
        : []),
    ];
  };
  const row = (block: Block, depth: number, receded = false) => (
    <SidebarThreadRow
      key={block.id}
      block={block}
      depth={depth}
      receded={receded}
      needsYou={needsYou(block, home.inbox)}
      isActive={block.id === activeBlockId}
      selected={mine && selection.ids.has(block.id)}
      navigationParent={folderRow}
      onActivate={onActivate}
      actions={actionsOf(block)}
    />
  );
  const closeDialog = closing ? <CloseBlocksDialog key="close-dialog" request={closing} onClose={() => setClosing(null)} /> : null;
  if (agents.length === 0 && shownGroups.length === 0 && !query) {
    return [
      <li key="empty" className="list-none px-2.5 ps-9 py-2 text-xs text-sidebar-muted-foreground">
        {effort.live ? "No blocks" : "Session gone"}
      </li>,
      makeEffort,
    ];
  }
  const finished = finishedAgents(agents, home.inbox);
  const agentsActions = [
    {
      label: `Retire finished (${finished.length})`,
      icon: <PowerIcon />,
      disabled: !finished.length || !api.closeBlock,
      onClick: () => retire(finished),
    },
    { label: "Mark all read", icon: <CheckCheckIcon />, onClick: () => markVisited(...agents.map((b) => b.id)) },
    selecting === effort.name
      ? { label: "Done selecting", icon: <XIcon />, onClick: clearSelection }
      : { label: "Select…", icon: <ListChecksIcon />, onClick: () => setSelecting(effort.name) },
  ];
  // While some rows are selected (or in Select mode): what to do with them, at the foot of the folder.
  const selectionBar =
    mine && (selection.ids.size > 0 || selecting === effort.name) ? (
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
          onClick={() => markVisited(...selectedBlocks.map((b) => b.id))}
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
    agents.length > 0 && (!query || rows.length > 0)
      ? [
          <SidebarSectionHeader
            key="group:agents"
            label="Bursts"
            count={rows.length}
            expanded={agentsOpen}
            onToggle={() => setGroupCollapsed(agentsKey, agentsOpen)}
            rowId={`group:${agentsKey}`}
            parentRowId={folderRow}
            menu={agentsMenu}
            actions={agentsActions}
          />,
          ...(agentsOpen ? rows.map((r) => row(r.block, r.depth, r.receded)) : []),
          // What the Show preset leaves out, folded under the live ones: every burst stays one click away.
          ...(agentsOpen && rest.length > 0
            ? [
                <li key="group:completed" className="relative h-7 list-none ps-9 pe-2">
                  <CollapsibleSectionHeader
                    data-sidebar-row={`group:${completedKey}`}
                    expanded={completedOpen}
                    tone="muted"
                    onClick={() => setGroupCollapsed(completedKey, completedOpen)}
                    accessory={<span className="font-normal tabular-nums">{rest.length}</span>}
                  >
                    {agentsView.show === "active" ? "Completed" : "Other"}
                  </CollapsibleSectionHeader>
                </li>,
                ...(completedOpen ? rest.map((b) => row(b, 1, false)) : []),
              ]
            : []),
        ]
      : [];
  return [
    makeEffort,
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
        ...(open ? g.blocks.map((b) => row(b, 0)) : []),
      ];
    }),
    selectionBar,
    closeDialog,
  ];
}

export default function Sidebar() {
  const gt = useGT();
  const navigate = useNavigate();
  const { value: efforts, error: effortsError, retry: retryEfforts } = useEffortsState();
  const params = useParams({ strict: false }) as { host?: string; effort?: string; block?: string };
  const routeEffortKey = params.host && params.effort ? `${params.host}:${params.effort}` : null;
  const [expanded, setExpanded] = usePersistedRecord(FOLDERS_EXPANDED_KEY);
  const [hostsCollapsed, setHostCollapsed] = usePersistedRecord(HOSTS_COLLAPSED_KEY);
  const [searchQuery, setSearchQuery] = useState("");
  const [newEffort, setNewEffort] = useState(false);
  const [agentsView, setAgentsView] = useAgentsView();
  const agentsMenu: SectionMenuGroup[] = [
    {
      label: "Show",
      value: agentsView.show,
      defaultValue: AGENTS_VIEW.show,
      options: [
        { value: "active", label: "Active" },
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
    const live = e.live && e.effort;
    return [
      {
        label: "Open in Rex",
        icon: <SquareArrowOutUpRightIcon />,
        disabled: !e.live || !e.orchestrator,
        onClick: () => e.orchestrator && void api.openInRex(e.orchestrator),
      },
      ...(e.effort
        ? [{ label: "Sweep finished work…", icon: <BrushCleaningIcon />, disabled: !live || !api.sweep, onClick: () => setUpkeep({ effort: e.name, kind: "sweep" }) }]
        : [
            {
              label: making === e.session ? "Making it an effort…" : "Make this an effort",
              icon: <ZapIcon />,
              disabled: !e.live || !api.init || making !== null,
              onClick: () => {
                setMaking(e.session);
                api
                  .init!(e.session)
                  .then(refreshEfforts, (err: unknown) => toastManager.add({ type: "error", title: "Could not make it an effort", description: String(err) }))
                  .finally(() => setMaking(null));
              },
            },
          ]),
      ...(e.effort
        ? (["separator", { label: "Archive effort…", icon: <ArchiveIcon />, destructive: true, disabled: !api.closeEffort, /* its session may be gone already */ onClick: () => setUpkeep({ effort: e.name, kind: "close" }) }] as RowAction[])
        : []),
    ];
  };
  const searchInputRef = useRef<HTMLInputElement>(null);
  const query = searchQuery.trim().toLowerCase();

  // The open effort's folder starts open; every other folder opens on a click, since its board is a CLI run.
  const isOpen = (e: EffortSummary) => expanded[effortKey(e)] ?? effortKey(e) === routeEffortKey;
  // The route's block; null on an effort's dashboard, where the folder itself is the current row (as it is on the
  // orchestrator's page, whose block is no row).
  const activeBlockId = params.block ?? null;

  const current = (efforts ?? []).filter((e) => !e.archived);
  const archivedEfforts = (efforts ?? []).filter((e) => e.archived).sort((a, b) => b.archived!.localeCompare(a.archived!));
  const hosts = [...new Set(current.map((e) => e.host))];
  // Archived starts folded; a search looks inside it anyway.
  const archivedOpen = query.length > 0 || !(hostsCollapsed[ARCHIVED_SHELF] ?? true);

  const effortRows = (effort: EffortSummary) => {
    const open = isOpen(effort);
    // Searching hides closed folders whose name does not match; open ones filter their rows.
    if (query && !open && !effort.name.toLowerCase().includes(query)) return [];
    const key = effortKey(effort);
    // The row stands for the effort and its orchestrator: current on either page.
    const onEffortPage =
      key === routeEffortKey && (!params.block || (effort.orchestrator !== null && params.block === effort.orchestrator));
    return [
      <SidebarProjectFolderHeader
        key={`folder:${key}`}
        effort={effort}
        collapsed={!open}
        active={onEffortPage}
        hiddenCount={effort.live_bursts}
        actions={effortActions(effort)}
        // A click opens the effort's last-used page (and its folder); on either page it folds.
        onToggle={(e) => {
          if (onEffortPage) return setExpanded(key, !open);
          setExpanded(key, true);
          if (e.orchestrator && lastEffortTab(e.host, e.name) === "orchestrator")
            void navigate({
              to: "/$host/$effort/$block",
              params: { host: e.host, effort: e.name, block: e.orchestrator },
            });
          else void navigate({ to: "/$host/$effort", params: { host: e.host, effort: e.name } });
        }}
      />,
      open ? (
        <EffortFolderRows
          key={`rows:${key}`}
          effort={effort}
          query={query}
          activeBlockId={key === routeEffortKey ? activeBlockId : null}
          agentsView={agentsView}
          agentsMenu={agentsMenu}
        />
      ) : null,
    ];
  };

  return (
    <>
      <SidebarChromeHeader isElectron={isElectron} />
      <SidebarContent
        className="min-h-full"
        fixedHeader={
          <SidebarGroup className="z-[1]">
            <SidebarThreadHeader
              searchInputRef={searchInputRef}
              searchQuery={searchQuery}
              onSearchQueryChange={setSearchQuery}
              isSearching={query.length > 0}
              onClearSearch={() => setSearchQuery("")}
              {...(api.newEffort ? { onNewEffort: () => setNewEffort(true) } : {})}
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
          <ul role="presentation" className="relative flex flex-1 flex-col gap-px">
            {hosts.map((host) => {
              const hostEfforts = current.filter((e) => e.host === host);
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
                ...(collapsed ? [] : hostEfforts.flatMap(effortRows)),
              ];
            })}
            {archivedEfforts.length ? (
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
            {archivedOpen ? archivedEfforts.flatMap(effortRows) : null}
          </ul>
        </SidebarGroup>
      </SidebarContent>
      <NewEffortDialog open={newEffort} onOpenChange={setNewEffort} />
      {upkeep ? <UpkeepDialog kind={upkeep.kind} effort={upkeep.effort} onClose={() => setUpkeep(null)} /> : null}
      <SidebarChromeFooter />
    </>
  );
}
