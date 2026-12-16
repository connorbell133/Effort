import { need } from "../lib/bridge";
import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import type { LeadRoute } from "../shared/projectOpen";
import type { RecoveryAgent } from "../shared/leadRecovery";
import { api, useEffortsState } from "../lib/api";
import { loadEarlier, sendMessage, useChat, useLeadDelivery } from "../lib/chat";
import { bindDraft, draftKey } from "../lib/projectOpening";
import { useLeadChannel } from "../lib/useLeadChannel";
import { isElectron } from "../env";
import { EffortLoading } from "./EffortLoading";
import { LeadUnreachableNotice } from "./LeadUnreachableNotice";
import { SettingsLeadRecovery, useLeadRecovery, type Selection } from "./LeadRecovery";
import { leadPageFailure, nextLeadStartCheck } from "./ProjectLeadPage.logic";
import { pickerProjects } from "./ProjectPicker.logic";
import { WorkspacePageHeader } from "./WorkspacePageHeader";
import { openConversationTerminal } from "./chat/useConversationView";
import { ChatComposer } from "./chat/ChatComposer";
import { ComposerSurface } from "./chat/ComposerSurface";
import { MessagesTimeline } from "./chat/MessagesTimeline";
import { Button } from "./ui/button";
import { SidebarInset } from "./ui/sidebar";

export function ProjectLeadPage({ projectKey }: { projectKey: string }) {
  const controls = useLeadRecovery();
  const selected = controls.selections.get(projectKey);
  const { value, error, retry } = useEffortsState();
  const project = pickerProjects(value ?? [], "").projects.find(p => (p.lead ?? p.efforts[0])?.projectKey === projectKey);
  const recovered = useRef(false);
  useEffect(() => {
    if (!selected && project && !recovered.current) {
      recovered.current = true;
      void controls.open({ kind: "project", project }, true);
    }
  }, [selected, project, controls]);
  if (selected) return <Opening key={selected.trace.attempt} selection={selected} />;
  return <SidebarInset><WorkspacePageHeader electron={isElectron}><h1>Team Lead</h1></WorkspacePageHeader>
    <section className="space-y-3 p-6"><p role="status">{error ? "Could not list projects." : !value || project ? "Finding this project…" : "Choose this folder again to open its Team Lead."}</p>
    {error && <Button onClick={retry}>Retry</Button>}
    <Button variant="outline" render={<Link to="/" />}>Choose a project</Button></section></SidebarInset>;
}

function Opening({ selection }: { selection: Selection }) {
  const controls = useLeadRecovery();
  const navigate = useNavigate();
  const router = useRouter();
  const [cycle, setCycle] = useState(0);
  const [agent, setAgent] = useState(selection.agent);
  const [provider, setProvider] = useState("");
  const [phase, setPhase] = useState<"provider" | "lead" | "starting" | "binding" | "paused" | "failed">("provider");
  const [route, setRoute] = useState<LeadRoute | null>(null);
  const [slow, setSlow] = useState(false);
  const [error, setError] = useState("");
  // Set while Rex reports the Team Lead is still starting: the page checks the same block again until it is ready.
  const [waitingSince, setWaitingSince] = useState<number | null>(null);
  const poll = useRef<ReturnType<typeof setTimeout>>(undefined);
  const active = useRef(0);
  const title = useRef<HTMLHeadingElement>(null);
  const displayed = route ?? selection.known;
  const history = useChat(displayed?.block ?? null);
  const delivery = useLeadDelivery(selection.key, displayed?.effort, history);
  const channel = useLeadChannel(phase === "binding" ? route : null, selection.key, history, selection.trace);
  const waiting = waitingSince !== null && (phase === "provider" || phase === "lead" || phase === "starting");
  const recovering = phase === "failed" && controls.pending?.scope === selection.key;
  const heading = waiting ? "Waiting for the Team Lead to start…" :
    phase === "provider" ? "Checking the Team Lead agent…" :
    phase === "lead" ? `Connecting ${provider} to Rex…` :
    selection.terminalOnly && route ? "This Team Lead uses its Rex terminal." : phase === "binding" ? (channel.writable ? "Team Lead is ready." : channel.unreachable?.title ?? "Opening the native conversation…") :
    phase === "paused" ? "Connection paused. Your draft is saved." :
    recovering ? "Could not open Team Lead." : error; // The recovery bar below shows the reason once.
  const loading = !selection.terminalOnly && (waiting || phase === "provider" || phase === "lead" ||
    (phase === "binding" && !channel.writable && !channel.unreachable && !channel.detached));

  useEffect(() => {
    selection.trace.mark("shell");
    if (!document.activeElement?.matches("textarea")) title.current?.focus();
  }, [selection]);

  useEffect(() => {
    if (controls.choosing) return;
    const attempt = ++active.current;
    const href = router.history.location.href;
    let mounted = true;
    const current = () => controls.canFinish(selection) && mounted && attempt === active.current && router.history.location.href === href;
    clearTimeout(poll.current);
    setPhase("provider");
    if (waitingSince === null) setSlow(false);
    setRoute(null);
    void (async () => {
      const plan = selection.ticket ? await window.desktopBridge!.folderProvider!(selection.ticket) :
        await need("projectProvider")(selection.member!);
      if (!current()) return;
      selection.trace.mark("provider");
      setProvider(plan.existing ? plan.agent : agent ?? plan.agent);
      setPhase("lead");
      const next = await controls.connect(selection, agent);
      if (!current()) return;
      if (selection.known && selection.known.block !== next.block) selection.previous = selection.known;
      else bindDraft(selection.key, next.block);
      selection.known = next;
      setWaitingSince(null);
      setRoute(next);
      setPhase("binding");
    })().catch(err => {
      if (!current()) return;
      const failure = leadPageFailure(err);
      const now = Date.now();
      const next = nextLeadStartCheck(failure, waitingSince, now);
      if (next !== null) {
        setWaitingSince(since => since ?? now);
        setPhase("starting");
        poll.current = setTimeout(() => setCycle(n => n + 1), next);
        return;
      }
      setWaitingSince(null);
      if (failure.savedLead) {
        selection.known = { host: selection.host, ...failure.savedLead };
        setRoute(selection.known);
      }
      setError(failure.message);
      setPhase("failed");
      controls.fail({ ...selection, agent }, failure);
    });
    return () => { mounted = false; clearTimeout(poll.current); };
  }, [cycle, selection, agent, router, controls.choosing]);

  useEffect(() => {
    if (phase === "failed" || phase === "paused" || selection.terminalOnly || channel.writable || channel.detached) return;
    const delayed = setTimeout(() => setSlow(true), 4000);
    if (waiting) return () => clearTimeout(delayed); // Checking a starting lead has its own limit.
    const deadline = setTimeout(() => { active.current++; setPhase("paused"); }, 20_000);
    return () => { clearTimeout(delayed); clearTimeout(deadline); };
  }, [waiting ? -1 : cycle, waiting ? "waiting" : phase, selection.terminalOnly, !!channel.writable, !!channel.detached]);

  useEffect(() => {
    if (!controls.canFinish(selection) || !route || !channel.writable) return;
    if (!router.matchRoute({ to: "/projects/$projectKey", params: { projectKey: selection.key }, search: { lead: true } })) return;
    bindDraft(selection.key, route.block, channel.writable.session);
    void navigate({ to: "/$host/$effort/$block", params: route, replace: true });
  }, [route, channel.writable, navigate, router, selection.key, controls.choosing]);

  const stop = () => { active.current++; clearTimeout(poll.current); setWaitingSince(null); setPhase("paused"); };
  const retry = () => { controls.dismiss(); setWaitingSince(null); setCycle(n => n + 1); };
  return <SidebarInset className="flex h-dvh min-h-0 flex-col overflow-hidden">
    <WorkspacePageHeader electron={isElectron} className="gap-3 border-b">
      <h1 ref={title} tabIndex={-1} className="text-sm font-medium outline-none">Team Lead</h1>
      <span className="truncate text-xs text-muted-foreground">{selection.name}</span>
    </WorkspacePageHeader>
    <div className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-2">
      <div className="min-w-0 flex-1 basis-80"><p className="break-all text-xs text-muted-foreground">This Mac · {selection.root}</p>
        {phase === "binding" && channel.unreachable ? <div className="mt-1"><LeadUnreachableNotice notice={channel.unreachable} /></div> :
          <p role="status" className="mt-1 break-words text-sm">{heading}</p>}</div>
      <div className="flex shrink-0 flex-wrap gap-2">
        {phase === "paused" || (phase === "failed" && !controls.pending) ? <Button size="sm" onClick={retry}>Retry connection</Button> : null}
        {channel.detached && <Button size="sm" onClick={channel.retry}>Retry connection</Button>}
        {slow && !channel.detached && phase !== "paused" && phase !== "failed" && <Button size="sm" variant="outline"
          onClick={stop}>Stop waiting</Button>}
        {route && phase !== "failed" && <Button size="sm" variant="outline" onClick={() => {
          if (!controls.canFinish(selection)) return;
          openConversationTerminal(route.block);
          void navigate({ to: "/$host/$effort/$block", params: route, replace: true });
        }}>Open Team Lead terminal</Button>}
        <Button size="sm" variant="ghost" render={<Link to="/projects/$projectKey" params={{ projectKey: selection.key }} search={{}} />}>Dashboard</Button>
      </div>
    </div>
    {recovering && <SettingsLeadRecovery inSettings={false} />}
    {phase === "paused" && !selection.known && <label className="flex items-center gap-2 px-5 py-2 text-xs">Team Lead agent
      <select aria-label="Team Lead agent" value={agent ?? ""} onChange={e => setAgent(e.target.value as RecoveryAgent || undefined)}>
        <option value="">Configured agent</option><option value="codex">Codex</option><option value="claude">Claude</option>
      </select></label>}
    <div className="relative flex min-h-0 flex-1 flex-col">
      {displayed ? <MessagesTimeline key={displayed.block} messages={history.messages} earlier={history.start}
        onEarlier={() => loadEarlier(displayed.block)} marker pending={delivery ? [delivery] : []} author="Team Lead"
        contentInsetEnd={0} emptyText={history.binding ? "No messages yet." : "Waiting for saved history…"} /> : null}
      {loading && <EffortLoading className="pointer-events-none" />}
    </div>
    <div className="mx-auto w-full max-w-(--chat-content-max-width) px-4 pb-5">
      <ComposerSurface.Shell><ComposerSurface.Host>
        <ChatComposer key={displayed?.block ?? selection.key} draftKey={draftKey(selection.key, displayed?.block)} visible
          blockId={displayed?.block ?? ""} blockName="Team Lead" disabled={delivery ? "Check the saved delivery before sending again." : channel.writable ? null : channel.unreachable?.composer ?? (recovering ? "Team Lead is not connected." : heading)} placeholder="Draft a message to Team Lead…"
          upload={async () => { throw Error("Wait for the conversation before attaching a file."); }}
          onSend={async text => { if (route && channel.writable) await sendMessage(route.effort, route.block, text, undefined, channel.writable, selection.trace); }} />
      </ComposerSurface.Host></ComposerSurface.Shell>
    </div>
  </SidebarInset>;
}
