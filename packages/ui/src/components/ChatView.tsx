// Ported from t3code apps/web/src/components/ChatView.tsx (with the SidebarInset of ThreadRouteView.tsx): the
// thread runtime, drafts, providers, approvals, terminals, preview, find, branch toolbar, thread details,
// handoff, revert and every dialog host are dropped. The layout stays: chat column with the titlebar header,
// the timeline, the composer floating over its foot, and the right panel beside the column.
import { RexIcon } from "./RexIcon";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";

import { composeMessage } from "../shared/attachments";
import { openInRex, reopenInRex } from "../lib/openInRex";
import { useRightPanel } from "../hooks/useRightPanel";
import { useStableCallback } from "../hooks/useStableCallback";
import { usePageTitleUnless } from "../hooks/usePageTitle";
import { useSupports } from "../lib/bridge";
import { api, refreshEffortHome, useLiveState, useArchived, useEffortsState, useEffortHomeState, useModels } from "../lib/api";
import { inspectsOwner } from "./ChatView.logic";
import { doneReport } from "../lib/blockSeen.logic";
import { markSent, markVisited } from "../lib/blockSeen";
import { RunCommandContext } from "./chat/runCommand";
import { discardSend, loadEarlier, retrySend, sendMessage, useLeadDelivery, useChat } from "../lib/chat";
import { FileLinkChip, FileLinksContext, useKnownFiles } from "../lib/fileLinks";
import { toastManager } from "./ui/toast";
import { errorText } from "../lib/errorText";
import { Button } from "./ui/button";
import { ArchiveIcon, TerminalIcon } from "lucide-react";
import LiveTerminal from "./chat/LiveTerminal";
import { TerminalPeek } from "./chat/TerminalPeek";
import { LiveCards } from "./chat/LiveCards";
import { ModelPicker } from "./chat/ModelPicker";
import { cn } from "../lib/utils";
import { isElectron } from "../env";
import { COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS } from "../workspaceTitlebar";
import { useConversationView } from "./chat/useConversationView";
import { ChatComposer } from "./chat/ChatComposer";
import { ChatHeader } from "./chat/ChatHeader";
import { CheckoutChip } from "./CheckoutChip";
import { ChatRightPanel } from "./chat/ChatRightPanel";
import { ComposerSurface } from "./chat/ComposerSurface";
import { BlockScreen } from "./chat/BlockScreen";
import { MessagesTimeline } from "./chat/MessagesTimeline";
import { CardsHomeContext } from "./chat/ActionCards";
import { ToolImageBlockContext } from "./chat/ToolImages";
import { actionPaths, recipientBlock } from "./chat/ActionCards.logic";
import { opensTerminal } from "../shared/effort";
import { placeActions } from "../shared/effortActions.logic";
import { archivedAsBlock, blockTitle, hasChat, startedBy } from "../lib/blocks";
import { EffortViewToggle } from "./EffortViewToggle";
import { PanelLayoutControls, WorkspaceTitlebarControls } from "./chat/PanelLayoutControls";
import { observeResize } from "../lib/observeResize";
import { sameBinding } from "../shared/projectOpen";
import { bindDraft, draftKey } from "../lib/projectOpening";
import { useLeadChannel } from "../lib/useLeadChannel";
import { WorkspacePageHeader } from "./WorkspacePageHeader";
import { EffortLoading } from "./EffortLoading";
import { useLeadRecovery } from "./LeadRecovery";
import { LeadUnreachableNotice } from "./LeadUnreachableNotice";
import { NoActiveThreadState } from "./NoActiveThreadState";
import { blockPageHeader, plainSession, UNMANAGED_SESSION_NOTE } from "../lib/effortState.logic";
import { SessionNotFound } from "./LinkNotFound";
import { effortMissing } from "../lib/linkNotFound.logic";
import { SampleDataBadge } from "./SampleDataBadge";
import { SidebarInset, useSidebar } from "./ui/sidebar";

/** A file's bytes as base64, for the bridge (JSON over IPC and HTTP). */
const base64 = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).slice(String(r.result).indexOf(",") + 1));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });

export interface ChatViewProps {
  host: string;
  effort: string;
  /** null = the effort's orchestrator. */
  blockId: string | null;
  /** A file open in the right panel's File tab (the route's ?file=). */
  file?: string | null;
  /** Open the right panel on this tab (?panel=changes). */
  panel?: "changes";
}

export default function ChatView(props: ChatViewProps) {
  const { host, effort } = props;
  const navigate = useNavigate();
  const { value: home, error: homeError } = useEffortHomeState(effort);
  const recovery = useLeadRecovery();
  // The orchestrator from the portfolio too: its chat loads beside the board, not after it.
  const portfolioState = useEffortsState();
  const portfolio = portfolioState.value;
  const listed = portfolio?.find((e) => e.name === effort && e.host === host);
  const requested = props.blockId ?? home?.orchestrator ?? listed?.orchestrator ?? null;
  const live = (requested && recipientBlock(home?.blocks, requested)) || null;
  const archived = useArchived(home && !live && requested ? home : null);
  const closed = live ? null : archived?.find((a) => a.predecessor === requested) ?? archived?.find((a) => a.id === requested) ?? null;
  const block = live ?? (closed ? archivedAsBlock(closed) : null);
  const blockId = block?.id ?? requested;
  useEffect(() => {
    if (props.blockId && blockId && blockId !== props.blockId)
      void navigate({ to: "/$host/$effort/$block", params: { host, effort, block: blockId }, search: true, replace: true });
  }, [props.blockId, blockId, host, effort, navigate]);
  const legacyLead = !!(live?.needsLeadCheck && listed?.isProjectLead && host === "local" && !home?.orchestrator);
  const chat = block ? legacyLead || hasChat(block) : false;
  // Asked at once, before the board answers (main finds the transcript without it); a block that turns out to be no
  // chat (a shell) stops asking.
  const chatState = useChat(block ? (chat ? block.id : null) : blockId);
  // A browser client cannot upload: the composer then offers no attach control and refuses files as they are added.
  const uploads = useSupports("upload");
  const selected = [...recovery.selections.values()].find(p => p.known?.host === host &&
    p.known.effort === effort && p.known.block === blockId);
  const listedOwner = selected?.key ?? (blockId && (blockId === home?.orchestrator || blockId === listed?.orchestrator) ?
    (home?.leadProject || (listed?.isProjectLead && listed.projectKey)) : null);
  // Only a Team Lead owns a project, and only the portfolio says which sessions are leads (EFT-276).
  const inspected = useLiveState(inspectsOwner({ host, effort, requested, listedOwner, portfolio,
    portfolioFailed: portfolioState.error !== null, supported: !!api.inspectProject }) ? effort : null,
    () => api.inspectProject!(effort), {}).value;
  const owner = listedOwner || (inspected?.known?.effort === effort && inspected.known.block === blockId ? inspected.key : null);
  const guarded = !!owner && host === "local" && !!api.leadBinding;
  const channel = useLeadChannel(guarded && !closed && blockId ? { host, effort, block: blockId } : null,
    guarded ? owner : null, chatState, selected?.trace);
  const destination = useRef(channel.writable);
  destination.current = channel.writable;
  const delivery = useLeadDelivery(guarded ? owner : null, effort, chatState);
  const leadDisabled = delivery ? "Check the saved delivery before sending again." :
    guarded && !channel.writable ? channel.unreachable?.composer ?? "Opening the native conversation…" : null;
  const draftSlot = guarded ? draftKey(owner, blockId) : undefined;
  const [activeDraft, setActiveDraft] = useState<{ project: string; block: string; key: string }>();
  useLayoutEffect(() => {
    const exact = channel.writable;
    if (!exact) return;
    const key = bindDraft(exact.project, exact.block, exact.session);
    setActiveDraft(d => d?.key === key ? d : { project: exact.project, block: exact.block, key });
  }, [channel.writable?.project, channel.writable?.block, channel.writable?.session]);
  const draft = activeDraft && guarded && activeDraft.project === owner && activeDraft.block === blockId ? activeDraft.key : draftSlot;

  // The effort's recorded actions as cards: on the tool call that ran each, or at their time (README: Action log).
  const orchestrating = !!block && block.id === home?.orchestrator;
  const messages = useMemo(
    () =>
      chatState.messages && block
        ? placeActions(chatState.messages, home?.actions, block.id, orchestrating, chatState.start === 0, home?.notices)
        : chatState.messages,
    [chatState.messages, chatState.start, home?.actions, block?.id, orchestrating, home?.notices],
  );
  // When the turn the agent is on began: the human's last message (a queued one counts once it is in the transcript).
  const turnStart = useMemo(() => messages?.findLast((m) => m.role === "user" && m.at)?.at ?? null, [messages]);
  // Paths the agent or the human names (a brief, a report) that are files the block may open: links to the File tab.
  const knownFiles = useKnownFiles(
    home?.name ?? null,
    block?.id ?? null,
    [
      ...(messages ?? []).filter((m) => m.role === "assistant" || m.role === "user" || m.role === "thinking").map((m) => m.text),
      ...actionPaths(messages ?? []), // the briefs, reports and screens the action cards name
    ],
  );
  const file = props.file ?? null;
  // Docked beside the chat when both fit in the row (sidebar or not), else a sheet, closed until something opens it.
  // A Changes action opens it once per block it opens; a linked file opens it once per file.
  const rightPanel = useRightPanel(
    props.panel && blockId ? `panel\n${blockId}` : props.file != null ? `file\n${blockId}\n${props.file}` : null,
  );
  const sheet = rightPanel.mode === "sheet";
  const rightPanelOpen = rightPanel.open;
  const setRightPanelOpen = rightPanel.setOpen;
  // One sheet at a time: the sidebar trigger stays above the panel sheet's backdrop, as in t3code.
  const { openMobile: sidebarSheetOpen } = useSidebar();
  if (sheet && sidebarSheetOpen && rightPanelOpen) setRightPanelOpen(false);
  const [composerHeight, setComposerHeight] = useState(0);
  const nativeTerminal = !!window.desktopBridge?.terminal && host === "local" && live?.host === "local" && live.state !== "exited";
  const browserTerminal = !nativeTerminal && !!api.capture && !!channel.detached && live?.id === requested && live?.state !== "exited";
  const focusTerminal = useRef<(() => void) | null>(null);
  const [terminalClick, setTerminalClick] = useState<{ block: string; time: number }>();
  if (terminalClick && terminalClick.block !== blockId) setTerminalClick(undefined);
  const view = useConversationView(nativeTerminal || browserTerminal ? blockId : null);
  // The terminal peek, open for one block: another chat starts without it.
  const [peekFor, setPeekFor] = useState<string | null>(null);
  const peek = peekFor === blockId;
  const setPeek = (on: boolean) => setPeekFor(on ? blockId : null);
  // The composer's model picker: a live chat block whose harness is known (models answers null for a shell).
  const models = useModels(live && chat && !legacyLead ? live.id : null, live?.harness ?? null);
  const [pickerFor, setPickerFor] = useState<string | null>(null);
  // The open file lives in the URL: back closes it, and a link from the dashboard or settings opens it here.
  const showFile = (path: string | null, target = block?.id) =>
    target && void navigate({ to: "/$host/$effort/$block", params: { host, effort, block: target }, search: path ? { file: path } : {} });
  const openFile = useStableCallback((path: string, target?: string) => {
    setRightPanelOpen(true);
    showFile(path, target);
  });
  // Stable, so the memoized messages re-render only when the links change.
  const fileLinks = useMemo(() => ({ known: knownFiles, open: openFile }), [knownFiles, openFile]);
  // The project's lead is "Team Lead" wherever the page names it: its header, the guarded page and the tab (EFT-341).
  const leadBlock = !!block && (block.id === home?.orchestrator || block.role === "orchestrator") && (!!listed?.isProjectLead || guarded);
  const pageName = guarded && blockId && (!home || !block) || leadBlock ? "Team Lead"
    : block && home ? blockTitle(block, home.blocks.find((b) => b.id === home.orchestrator)) : block?.name;
  // A missing session's page names the tab itself (SessionNotFound).
  usePageTitleUnless(!home && effortMissing(host, effort, homeError, portfolio), pageName,
    pageName === "Team Lead" ? listed?.projectName ?? home?.session : home?.session);
  const report = home && block ? doneReport(home.inbox, block.id) : undefined;
  const generation = report?.generation;
  // Looking at it reads it: its Done (unread) clears, now and whenever it finishes again while open.
  useEffect(() => {
    if (!block) return;
    const seen = () => document.visibilityState === "visible" && markVisited({ id: block.id, generation });
    seen();
    document.addEventListener("visibilitychange", seen);
    return () => document.removeEventListener("visibilitychange", seen);
  }, [block?.id, block?.since, block?.state, generation, report?.at, report?.text]);

  const localLead = host === "local" && (listed?.isProjectLead || guarded) && !!api.openProjectLead;
  const reopen = localLead ? <Button size="sm" variant="outline" disabled={recovery.opening !== null}
    onClick={() => void recovery.open({ kind: "lead", host, effort })}>Open current Team Lead</Button> : null;

  if (guarded && blockId && (!home || !block)) {
    return <SidebarInset className="flex h-dvh min-h-0 flex-col overflow-hidden">
      <WorkspacePageHeader electron={isElectron} className="gap-3 border-b"><h1 className="text-sm font-medium">Team Lead</h1>
        <span className="truncate text-xs text-muted-foreground">{selected?.name ?? listed?.projectName ?? inspected?.name}{selected && " · " + selected.root}</span></WorkspacePageHeader>
      {channel.unreachable ? <div className="px-5 py-2"><LeadUnreachableNotice notice={channel.unreachable} /></div> :
        leadDisabled && <p role="status" className="break-words px-5 py-2 text-sm">{leadDisabled} {reopen}</p>}
      {homeError && <div role="status" className="flex items-center gap-2 px-5 py-2 text-sm">Project panels unavailable.
        <Button size="xs" variant="outline" onClick={() => void refreshEffortHome(effort)}>Retry panels</Button></div>}
      <div className="relative flex min-h-0 flex-1 flex-col"><MessagesTimeline messages={chatState.messages} earlier={chatState.start}
        onEarlier={() => loadEarlier(blockId)} marker pending={delivery ? [delivery] : []} author="Team Lead" contentInsetEnd={0} /></div>
      <div className="mx-auto w-full max-w-(--chat-content-max-width) px-4 pb-5"><ComposerSurface.Shell><ComposerSurface.Host>
        <ChatComposer key={draft ?? blockId} draftKey={draft} visible blockId={blockId} blockName="Team Lead" disabled={leadDisabled}
          upload={uploads ? async f => api.upload!(effort, blockId, f.name, await base64(f)) : undefined}
          onSend={async (text, paths) => {
            if (!channel.writable || !sameBinding(channel.writable, destination.current)) throw Error("Reconnect the Team Lead before sending.");
            await sendMessage(effort, blockId, composeMessage(text, paths), undefined, channel.writable, selected?.trace);
          }} />
      </ComposerSurface.Host></ComposerSurface.Shell></div>
    </SidebarInset>;
  }
  // A link to a session that is not on this host (an old handoff or notification): say so, not a skeleton forever.
  if (!home && effortMissing(host, effort, homeError, portfolio)) return <SessionNotFound host={host} effort={effort} />;
  if (!home || (!block && props.blockId && archived === null)) {
    // Not known yet whose chat this is: what is held of it (or its skeleton) while the board loads, never a blank pane.
    return (
      <SidebarInset className="h-svh min-h-0 overflow-hidden overscroll-y-none md:h-dvh">
        <div aria-hidden className="h-[var(--workspace-topbar-height)] shrink-0" />
        {reopen && (!listed?.live || homeError) && <div className="flex items-center justify-between gap-3 border-b px-4 py-2 text-sm">
          <span>The Team Lead is unavailable.</span>{reopen}
        </div>}
        <div className="relative flex min-h-0 flex-1 flex-col">
          <MessagesTimeline key={blockId} messages={messages?.length ? messages : null} author="" contentInsetEnd={0} />
        </div>
      </SidebarInset>
    );
  }
  if (!block) {
    const { title: header, note } = blockPageHeader(listed);
    return (
      <NoActiveThreadState
        header={header}
        note={note}
        action={reopen ?? (props.blockId && <div className="mt-4 flex justify-center gap-2">
          <Button size="sm" variant="outline" render={<Link to="/$host/$effort" params={{ host, effort }} />}>{plainSession(listed) ? "Open the session" : "Open the effort"}</Button>
          <Button size="sm" render={<Link to="/" />}>Go to Home</Button>
        </div>)}
        title={localLead ? "Conversation unavailable" : props.blockId ? "Block not found" : "No orchestrator"}
        description={
          localLead ? "Open the current Team Lead to continue working on this project." : props.blockId
            ? plainSession(listed) ? "This block is not in this Rex session any more."
              : "This block is not in the effort's Rex session any more, and not in its archive."
            : "This effort has no orchestrator block; set `orchestrator` in its config."
        }
      />
    );
  }

  // Browser terminal input is explicit for a detached Codex lead. OpenCode has only a terminal.
  const openCodeTerminal = guarded && !channel.writable && !nativeTerminal && live?.id === home.orchestrator && live?.id === requested &&
    live?.harness === "opencode" && live.state !== "exited" && !!api.capture ?
    { project: owner, effort, block: live.id, kind: "opencode" as const } : null;
  const terminalLead = browserTerminal && view.terminal ? channel.detached : openCodeTerminal;
  const terminalChat = !!terminalLead || !guarded && !!live && chat && !block.transcript && !chatState.messages?.length && !!api.capture;
  const terminalOpen = nativeTerminal && view.terminal;
  const hostLabel = host === "local" ? "This Mac" : host;
  const orchestrator = home.blocks.find((b) => b.id === home.orchestrator);
  const isOrchestrator = block.id === home.orchestrator;
  const starter = startedBy(block, home.blocks, home.orchestrator, archived);
  const teamLeadId = leadBlock ? block.id : undefined;
  const conversationName = pageName ?? block.name;
  const stoppedLead = !!(teamLeadId && (closed || live?.state === "exited"));
  // A stopped lead effort can own a saved conversation without knowing which legacy block led it.
  const stoppedProjectHistory = closed && chat && localLead && listed?.live === false;
  const noLeadHistory = teamLeadId && !stoppedLead && !terminalOpen &&
    (guarded && !terminalLead ? !!leadDisabled : (terminalChat || chatState.error || chatState.messages?.length === 0));
  // null = the effort's dashboard.
  const openBlock = (id: string | null) =>
    id === null
      ? void navigate({ to: "/$host/$effort", params: { host, effort } })
      : void navigate({ to: "/$host/$effort/$block", params: { host, effort, block: id } });
  const attachComposerOverlay = (overlay: HTMLDivElement | null) =>
    overlay ? observeResize(overlay, () => setComposerHeight(overlay.offsetHeight)) : undefined;
  const panelLayoutControls = (
    <PanelLayoutControls rightPanelOpen={rightPanelOpen} onToggleRightPanel={() => setRightPanelOpen(!rightPanelOpen)} />
  );

  const runCommand = api.run
    ? (command: string) =>
        void api.run!(home.name, block.id, block.cwd, command).then(
          (id) =>
            toastManager.add({
              type: "success",
              title: "Running in a new block",
              description: command.split("\n")[0],
              actionProps: { children: "Open", onClick: () => openBlock(id) },
            }),
          (e: unknown) => toastManager.add({ type: "error", title: "Could not run it", description: errorText(e) }),
        )
    : null;

  return (
    <RunCommandContext.Provider value={runCommand}>
    <FileLinksContext.Provider value={fileLinks}>
    <SidebarInset className="h-svh min-h-0 overflow-hidden overscroll-y-none md:h-dvh">
      <div ref={rightPanel.attachRow} className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden bg-background" data-chat-row>
        <div
          className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
          data-chat-column
          style={{ "--chat-header-height": "var(--workspace-topbar-height)" } as CSSProperties}
        >
          <header
            data-chat-header
            className={cn(
              "relative bg-background [[data-panel-animations=true]_&]:motion-safe:transition-[padding-left] [[data-panel-animations=true]_&]:motion-safe:duration-(--panel-animation-duration) [[data-panel-animations=true]_&]:motion-safe:ease-out",
              isElectron
                ? "drag-region flex h-[var(--workspace-topbar-height)] min-h-[var(--workspace-topbar-height)] shrink-0 items-center px-3 sm:px-5"
                : "flex h-[var(--workspace-topbar-height)] min-h-[var(--workspace-topbar-height)] shrink-0 items-center pl-(--workspace-gutter-start) pr-(--workspace-gutter-end)",
              COLLAPSED_SIDEBAR_TITLEBAR_INSET_CLASS,
            )}
          >
            {/* An open sheet carries a toggle in its own tab bar too. This one stays while the sheet is open (inert behind
                it), so closing the sheet hands focus back to the toggle that opened it (EFT-349). */}
            <WorkspaceTitlebarControls>{panelLayoutControls}</WorkspaceTitlebarControls>
            <ChatHeader
              effortName={home.session}
              hostLabel={hostLabel}
              blockTitle={conversationName}
              harness={chat ? block.harness ?? models?.harness ?? null : null}
              parentLink={
                // Only bursts have someone who started them; a service or shell sits right under the effort.
                isOrchestrator || block.profile === null
                  ? null
                  : { title: starter.title, open: () => openBlock(starter.id) }
              }
              onOpenEffort={() => openBlock(null)}
              onOpenInRex={!closed ? () => void openInRex(block.id) : closed.transcript ? () => void reopenInRex(home.name, closed.id) : null}
              rightPanelOpen={rightPanelOpen && !sheet}
              teamLeadId={teamLeadId}
              pageToggle={
                isOrchestrator && !listed?.isProjectLead ? (
                  <EffortViewToggle host={host} effort={effort} tab="orchestrator" orchestrator={block} inbox={home.inbox} />
                ) : undefined
              }
            >
              {nativeTerminal && (
                <div role="group" aria-label="Conversation view" className="flex shrink-0 rounded-md border p-0.5 [-webkit-app-region:no-drag]">
                  <Button size="xs" variant={terminalOpen ? "ghost-muted" : "secondary"} aria-pressed={!terminalOpen} onClick={() => { setTerminalClick(undefined); view.select(false); }}>Chat</Button>
                  <Button size="xs" variant={terminalOpen ? "secondary" : "ghost-muted"} data-terminal-toggle aria-pressed={terminalOpen} onClick={event => {
                    event.currentTarget.focus();
                    if (terminalOpen) focusTerminal.current?.();
                    else {
                      setTerminalClick({ block: block.id, time: performance.now() });
                    }
                    view.select(true);
                  }}>Terminal</Button>
                </div>
              )}
              {plainSession(listed) ? (
                <span title={UNMANAGED_SESSION_NOTE} aria-label={UNMANAGED_SESSION_NOTE}
                  className="shrink-0 rounded-sm bg-muted/60 px-1 text-xs text-muted-foreground [-webkit-app-region:no-drag]">Not an effort</span>
              ) : null}
              {live ? <CheckoutChip block={live} checkouts={home.checkouts} className="min-w-6 max-w-64 shrink-[1000000] overflow-hidden max-sm:hidden [-webkit-app-region:no-drag]" /> : null}
              <SampleDataBadge />
            </ChatHeader>
          </header>
          {selected?.previous && <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2 text-sm">
            <span>This project has a new Team Lead conversation.</span>
            <Button size="sm" variant="outline" render={<Link to="/$host/$effort/$block" params={selected.previous} />}>Read previous conversation</Button>
          </div>}
          {(stoppedLead || stoppedProjectHistory) && reopen && <div className="flex items-center justify-between gap-3 border-b px-4 py-2 text-sm">
            <span>{stoppedLead ? "This Team Lead has stopped. Its saved conversation is read-only." :
              "This effort has stopped. Its saved conversation is read-only."}</span>{reopen}
          </div>}
          {legacyLead && <div className="flex items-center justify-between gap-3 border-b px-4 py-2 text-sm">
            <span>Check this Team Lead to reconnect its saved conversation.</span>
            <Button variant="outline" size="sm" disabled={recovery.opening !== null}
              onClick={() => void recovery.open({ kind: "lead", host, effort, historyBlock: block.id })}>Check Team Lead</Button>
          </div>}
          {noLeadHistory && <div className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-2 text-sm">
            {channel.unreachable ? <LeadUnreachableNotice notice={channel.unreachable} /> :
            <span className="min-w-0 break-words">{(guarded && !terminalLead ? (channel.error || chatState.error || leadDisabled) : terminalChat ? (block.harness === "opencode" ? "This agent uses the Rex terminal." :
              "The live terminal is shown while structured chat history is unavailable.") :
              "Structured chat history is unavailable for this Team Lead.")}</span>}
            {browserTerminal && <Button size="sm" variant="outline" onClick={() => view.select(!view.terminal)}>
              {view.terminal ? "Show conversation" : "Open Team Lead terminal"}
            </Button>}
            {channel.detached ? <Button size="sm" variant="outline" onClick={channel.retry}>Retry connection</Button> :
              localLead && block.harness !== "opencode" && <Button variant="outline" size="sm" disabled={recovery.opening !== null}
              onClick={() => void recovery.open({ kind: "lead", host, effort, historyBlock: block.id })}>Check Team Lead</Button>}
          </div>}

          <div className="relative flex min-h-0 min-w-0 flex-1">
            {terminalOpen && (
              <LiveTerminal focusRequest={focusTerminal} role={block.role} clicked={terminalClick?.block === block.id ? terminalClick.time : undefined} key={effort + block.id} effort={effort} block={block.id} name={conversationName} />
            )}
            <div data-chat-canvas inert={terminalOpen} aria-hidden={terminalOpen || undefined} className={cn("relative flex min-h-0 min-w-0 flex-1 flex-col", terminalOpen && "invisible")}>
              <div data-workspace-area="conversation" className="relative flex min-h-0 flex-1 flex-col bg-background">
                {chat && !terminalChat ? (
                  <CardsHomeContext.Provider value={home}>
                  <ToolImageBlockContext.Provider value={block.id}>
                    <MessagesTimeline
                      key={block.id}
                      messages={messages}
                      earlier={chatState.start}
                      onEarlier={() => loadEarlier(block.id)}
                      marker={!!teamLeadId}
                      pending={delivery ? [...chatState.pending, delivery] : chatState.pending}
                      onRetry={(key) => void retrySend(home.name, block.id, key).catch(() => {})}
                      onDiscard={(key) => discardSend(block.id, key)}
                      author={block.name}
                      working={!closed && block.state === "working" ? { now: block.now, since: turnStart } : null}
                      emptyText={block.transcript === null ? (closed ? "No transcript was recorded." : "Transcript not recorded yet.") : undefined}
                      contentInsetEnd={composerHeight}
                    />
                  </ToolImageBlockContext.Provider>
                  </CardsHomeContext.Provider>
                ) : (
                  <BlockScreen paused={terminalOpen} key={block.id} block={block} contentInsetEnd={composerHeight} />
                )}
                {chat && !terminalChat && block.transcript !== null && chatState.messages === null && !chatState.error && <EffortLoading className="pointer-events-none" label="Loading the conversation…" />}
              </div>
              <div
                ref={attachComposerOverlay}
                data-chat-composer-overlay="true"
                className="pointer-events-none absolute inset-x-0 bottom-0 z-20 pt-1.5 sm:pt-2"
              >
                <div className="chat-composer-lane w-full">
                  <div
                    data-chat-composer-stack="true"
                    className="group/composer-stack pointer-events-auto relative z-10 mx-auto w-full max-w-(--chat-content-max-width)"
                  >
                    {closed ? (
                      // Closed: read-only, with what is left of it.
                      <div className="mx-auto flex max-w-full flex-wrap items-center justify-center gap-x-2 gap-y-1 rounded-lg border border-border bg-background px-3 py-2 text-xs text-muted-foreground shadow-xs">
                        <ArchiveIcon className="size-3.5 shrink-0" aria-hidden />
                        <span>
                          Closed {new Date(closed.closed_at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}. Read-only.
                        </span>
                        {closed.prs.map((p) => (
                          <a key={p.url} href={p.url} target="_blank" rel="noreferrer" className="font-mono text-foreground underline-offset-2 hover:underline">
                            #{p.n} {p.state}
                          </a>
                        ))}
                        {closed.report ? (
                          <span className="min-w-0 truncate font-mono">
                            report <FileLinkChip path={closed.report}>{closed.report.split("/").pop()}</FileLinkChip>
                          </span>
                        ) : null}
                      </div>
                    ) : legacyLead ? null : chat ? (
                    <>
                    <LiveCards effort={home.name} blockId={block.id} channel={models?.channel} />
                    {nativeTerminal ? null : peek ? (
                      <TerminalPeek effort={home.name} blockId={block.id} blockName={conversationName} onClose={() => setPeek(false)} />
                    ) : api.capture ? (
                      <div className="flex justify-end pb-1">
                        <Button size="xs" variant="ghost-muted" onClick={() => setPeek(true)}>
                          <TerminalIcon />
                          Terminal
                        </Button>
                      </div>
                    ) : null}
                    <ComposerSurface.Shell>
                      <ComposerSurface.Host>
                        <div className="relative z-10">
                          <ChatComposer
                            visible={!terminalOpen}
                            key={terminalLead ? "terminal:" + block.id : draft ?? block.id}
                            draftKey={terminalLead ? undefined : draft}
                            terminalInput={!!terminalLead}
                            placeholder={terminalLead ? "Type in the Team Lead terminal…" : undefined}
                            effort={home.name}
                            blockId={block.id}
                            blockName={conversationName}
                            harness={live?.harness ?? null}
                            channel={models?.channel}
                            disabled={stoppedLead ? "This Team Lead has stopped." : terminalLead ? null : leadDisabled}
                            upload={uploads ? async (f) => api.upload!(home.name, block.id, f.name, await base64(f)) : undefined}
                            footerControl={
                              models ? (
                                <ModelPicker
                                  key={`${block.id}/${models.harness}`}
                                  effort={home.name}
                                  blockId={block.id}
                                  models={models}
                                  open={pickerFor === block.id}
                                  onOpenChange={(open) => setPickerFor(open ? block.id : null)}
                                />
                              ) : null
                            }
                            onBareCommand={models ? () => setPickerFor(block.id) : undefined}
                            onSend={async (text, paths) => {
                              const message = composeMessage(text, paths);
                              if (terminalLead) {
                                await api.send(effort, block.id, message, terminalLead);
                                markSent(block.id);
                              } else if (guarded) {
                                if (!channel.writable || !sameBinding(channel.writable, destination.current)) throw Error("Reconnect the Team Lead before sending.");
                                await sendMessage(home.name, block.id, message, undefined, channel.writable, selected?.trace);
                              } else if (terminalChat) {
                                await api.send(home.name, block.id, message);
                                markSent(block.id);
                              } else {
                                // The timeline shows delivery errors and keeps the message for retry.
                                void sendMessage(home.name, block.id, message).catch(() => {});
                              }
                              // A slash command that opens a picker or a screen in the terminal: show it. The others
                              // (/compact, /clear, a skill) just run, and their result reaches the chat.
                              if (opensTerminal(live?.harness ?? null, text)) {
                                if (nativeTerminal) view.select(true);
                                else if (api.capture) setPeek(true);
                              }
                            }}
                          />
                        </div>
                      </ComposerSurface.Host>
                    </ComposerSurface.Shell>
                    </>
                    ) : (
                      // A shell or service is a terminal, not a chat: work in it in Rex.
                      <div className="flex justify-center pb-1">
                        <Button size="icon" variant="outline" title="Open in Rex" aria-label="Open in Rex" onClick={() => void openInRex(block.id)}>
                          <RexIcon />
                        </Button>
                      </div>
                    )}
                  </div>
                  <div
                    aria-hidden
                    className="h-[calc(env(safe-area-inset-bottom)+1rem)] sm:h-[calc(env(safe-area-inset-bottom)+1.25rem)]"
                  />
                </div>
              </div>
            </div>
          </div>
        </div>
        {sheet || rightPanelOpen ? (
          <ChatRightPanel
            home={home}
            block={block}
            sheet={sheet}
            open={rightPanelOpen}
            onCloseSheet={() => setRightPanelOpen(false)}
            layoutControls={panelLayoutControls}
            file={file}
            onOpenFile={openFile}
            onCloseFile={() => showFile(null)}
            {...(props.panel ? { initialTab: props.panel } : {})}
          />
        ) : null}
      </div>
    </SidebarInset>
    </FileLinksContext.Provider>
    </RunCommandContext.Provider>
  );
}
