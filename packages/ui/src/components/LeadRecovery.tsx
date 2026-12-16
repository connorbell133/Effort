import { need } from "../lib/bridge";
import { useLocation, useNavigate, useRouter } from "@tanstack/react-router";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { ProjectSelection, LeadRoute } from "../shared/projectOpen";
import { canChooseRecoveryAgent, type LeadFailure, type RecoveryAgent } from "../shared/leadRecovery";
import { leadFailure } from "./ProjectLeadPage.logic";
import { api, refreshEffortHome, refreshEfforts } from "../lib/api";
import { OpenTrace, ProjectIntents } from "../lib/projectOpening";
import { settingsShowsLeadRecovery } from "./LeadRecovery.logic";
import { openPickerProject, projectPath } from "./ProjectPicker.logic";
import { projectLeadRoute, type SidebarProject } from "./Sidebar.logic";
import { Button } from "./ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPopup, DialogTitle } from "./ui/dialog";

// add: a host and path from the folder browser (any host), or this Mac's native chooser (ticket, empty).
type Request = ({ kind: "add"; empty?: boolean; ticket?: string; host?: string; path?: string } | { kind: "project"; project: SidebarProject } |
  { kind: "lead"; effort: string; host: string; historyBlock?: string }) & { agent?: RecoveryAgent };
type Pending = { scope?: string; request: Request; failure: LeadFailure };
export type Selection = ProjectSelection & { terminalOnly?: boolean; previous?: LeadRoute; member?: string; trace: OpenTrace; agent?: RecoveryAgent };
type Controls = { open(request: Request, retry?: boolean): Promise<boolean>; opening: string | null;
  pending: Pending | null; dismiss(): void; selections: Map<string, Selection>;
  choosing: boolean; canFinish(selection: Selection): boolean;
  resume(selection: Selection): void;
  connect(selection: Selection, agent?: RecoveryAgent): Promise<LeadRoute>;
  fail(selection: Selection, failure: LeadFailure): void };
const Context = createContext<Controls | null>(null);
export const useLeadRecovery = () => useContext(Context)!;

export function LeadRecoveryProvider({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const router = useRouter();
  const inSettings = useLocation({ select: loc => loc.pathname.startsWith("/settings") });
  const choosing = useRef(false);
  const entering = useRef<Selection | null>(null);
  const [opening, setOpening] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [confirm, setConfirm] = useState<Selection | null>(null);
  const [intents] = useState(() => new ProjectIntents());
  const [selections] = useState(() => new Map<string, Selection>());
  const [confirmed] = useState(() => new Map<string, string>());
  useEffect(() => router.history.subscribe(() => {
    intents.begin();
    choosing.current = false;
    setOpening(null);
    setConfirm(null);
  }), [router, intents]);

  function enter(selection: Selection, replace = false) {
    entering.current = selection;
    choosing.current = false;
    selections.set(selection.key, selection);
    setConfirm(null);
    setPending(null);
    return navigate({ to: "/projects/$projectKey", params: { projectKey: selection.key }, search: { lead: true }, replace }).finally(() => {
      if (entering.current === selection) entering.current = null;
    });
  }
  async function open(request: Request, retry = false) {
    const intent = intents.begin();
    choosing.current = true;
    const trace = new OpenTrace();
    setOpening(request.kind === "project" ? request.project.key : request.kind);
    setPending(null);
    setConfirm(null);
    let selected: ProjectSelection | null = null;
    let member: string | undefined;
    let confirming = false;
    const desktop = window.desktopBridge;
    try {
      if (request.kind === "add" && !request.path && desktop?.chooseProjectFolder && desktop.inspectFolder) {
        const ticket = request.ticket ?? (await desktop.chooseProjectFolder(!!request.empty))?.ticket;
        if (!ticket || !intents.current(intent)) return false;
        trace.mark("selected");
        request = { ...request, ticket };
        selected = { ...await desktop.inspectFolder(ticket), ticket };
      } else if (request.kind !== "add" && api.inspectProject && (request.kind === "project" ? request.project.host : request.host) === "local") {
        trace.mark("selected");
        if (request.kind === "project") {
          const project = request.project;
          member = (project.lead ?? project.efforts[0])?.name;
          const key = (project.lead ?? project.efforts[0])?.projectKey;
          if (!member || !key) throw Error("Choose the project folder again.");
          selected = { key, name: project.name, host: project.host, root: projectPath(project),
            selected: projectPath(project), known: project.lead?.orchestrator ?
              { host: project.host, effort: project.lead.name, block: project.lead.orchestrator } : null };
        } else {
          member = request.effort;
          selected = await api.inspectProject(member);
          if (!selected.known && request.historyBlock) selected.known = { effort: member, host: selected.host, block: request.historyBlock };
        }
      } else {
        // Older desktop bridges and remote live sessions retain their established recovery path.
        let route;
        if (request.kind === "project") route = await openPickerProject(request.project, api, "item-press", request.agent);
        else {
          const made = request.kind === "add" ? await api.addProject!(request.host ?? "local", request.path!, request.agent) :
            await api.openProjectLead!(request.effort, request.host, request.agent);
          if (made) route = await projectLeadRoute(made, request.host ?? "local", api.board);
        }
        if (!route || !intents.current(intent)) return false;
        void refreshEfforts();
        if (request.kind === "lead") void refreshEffortHome(route.effort);
        await navigate({ to: "/$host/$effort/$block", params: route });
        return true;
      }
      if (!intents.current(intent)) return false;
      trace.mark("identity");
      const known = selected.known ?? (retry ? selections.get(selected.key)?.known : null) ?? null;
      const selection = { ...selected, known, member, trace, agent: request.agent };
      if (selected.selected !== selected.root && (!selected.ticket || confirmed.get(selected.ticket) !== selected.key)) {
        confirming = true;
        setConfirm(selection);
      }
      else await enter(selection, retry && router.state.location.search.lead === true);
      return true;
    } catch (error) {
      if (intents.current(intent)) {
        let failure = leadFailure(error);
        if (request.kind === "add" && !request.ticket && error instanceof Error && error.message.includes("This folder contains files"))
          failure = { ...failure, message: "This folder contains files. Choose Open existing folder or select an empty folder." };
        setPending({ request, failure });
      }
      return false;
    } finally {
      if (intents.current(intent)) {
        choosing.current = confirming;
        setOpening(null);
      }
    }
  }

  function resume(selection: Selection) {
    const trace = new OpenTrace();
    trace.mark("selected"); trace.mark("identity");
    void enter({ ...selection, trace });
  }
  async function connect(selection: Selection, agent?: RecoveryAgent) {
    const made = await intents.once(JSON.stringify([selection.key, agent]), () => selection.ticket
      ? window.desktopBridge!.openFolder!(selection.ticket, selection.key, agent)
      : need("openProjectLead")(selection.member!, selection.host, agent, selection.key));
    selection.terminalOnly = !!made.terminalOnly;
    selection.trace.mark(made.disposition === "created" ? "lead-created" : "lead-reused");
    void refreshEfforts();
    void refreshEffortHome(made.name);
    return projectLeadRoute(made, selection.host, api.board);
  }
  function fail(selection: Selection, failure: LeadFailure) {
    const request: Request = selection.ticket ? { kind: "add", ticket: selection.ticket, agent: selection.agent } :
      { kind: "lead", host: selection.host, effort: selection.member!, agent: selection.agent };
    setPending({ request, failure, scope: selection.key });
  }

  const dismiss = () => setPending(null);
  return <Context.Provider value={{ open, opening, choosing: !!opening || !!confirm, canFinish: selection => !choosing.current && (!entering.current || entering.current === selection), pending, dismiss, selections, resume, connect, fail }}>
    {children}
    <Dialog open={!!confirm} onOpenChange={shown => { if (!shown) { choosing.current = false; setConfirm(null); } }}>
      <DialogPopup>
        <DialogHeader><DialogTitle>Open the owning project?</DialogTitle>
          <DialogDescription className="break-all">Selected {confirm?.selected}. The Team Lead will work in {confirm?.root}.</DialogDescription>
        </DialogHeader>
        <DialogFooter><Button variant="outline" onClick={() => { choosing.current = false; setConfirm(null); }}>Cancel</Button>
          <Button onClick={() => { if (confirm) { if (confirm.ticket) confirmed.set(confirm.ticket, confirm.key); void enter(confirm); } }}>Open owning project</Button></DialogFooter>
      </DialogPopup>
    </Dialog>
    <Dialog open={!!pending && !inSettings && !pending?.scope && !router.state.location.search.lead} onOpenChange={shown => { if (!shown && !inSettings) dismiss(); }}>
      <DialogPopup><DialogHeader><DialogTitle>Could not open Team Lead</DialogTitle>
        <DialogDescription>{pending && description(pending.failure)}</DialogDescription>
      </DialogHeader><DialogFooter><RecoveryActions /></DialogFooter></DialogPopup>
    </Dialog>
  </Context.Provider>;
}

/** The other host a request is for; undefined on this machine, where Rex and Terminal can be opened. */
const requestHost = (request: Request) => {
  const host = request.kind === "project" ? request.project.host : request.host;
  return host === "local" ? undefined : host;
};

function description(failure: LeadFailure) {
  return failure.code === "harness_missing" && failure.installAgent
    ? `The configured agent (${failure.installAgent}) is unavailable. Set it up, then retry, or choose another installed agent.`
    : failure.message;
}

function RecoveryActions({ inSettings = false }: { inSettings?: boolean }) {
  const { pending, open, opening, dismiss } = useLeadRecovery();
  const navigate = useNavigate();
  const [notice, setNotice] = useState("");
  const [available, setAvailable] = useState<RecoveryAgent[]>([]);
  const offerAlternatives = pending && canChooseRecoveryAgent(pending.failure);
  useEffect(() => {
    setNotice("");
    setAvailable([]);
    if (!offerAlternatives || !api.which) return;
    let current = true;
    const agents: RecoveryAgent[] = ["codex", "claude"];
    void api.which(agents, requestHost(pending.request)).then(found => {
      if (current) setAvailable(agents.filter(agent => agent !== pending.failure.agent && !!found[agent]?.path && found[agent]?.version != null));
    }).catch(() => {});
    return () => { current = false; };
  }, [pending, offerAlternatives]);
  if (!pending) return null;
  const code = pending.failure.code;
  const inspect = code === "lead_identity" || code === "harness_exited";
  const settings = code !== "lead_starting" && !inspect;
  const agent = pending.failure.agent;
  const installer = pending.failure.installAgent;
  const here = !requestHost(pending.request); // Rex and Terminal open on this machine: no help for another host
  const terminal = !here ? null : installer ? { id: installer + "-install", label: installer === "codex" ? "Set up Codex" : "Set up Claude" } :
    code === "harness_sign_in" && (agent === "codex" || agent === "claude") ?
    { id: agent + "-login", label: agent === "codex" ? "Sign in to Codex" : "Sign in to Claude" } :
    code === "codex_daemon" && agent === "codex" ? { id: "codex-daemon", label: "Start Codex daemon" } : null;
  return <>
    {inspect && here && window.desktopBridge?.openRexApp &&
      <Button variant="outline" onClick={() => { void window.desktopBridge!.openRexApp!().catch(() => setNotice("Open Rex from Applications and select the session named above.")); }}>Open Rex</Button>}
    {terminal && window.desktopBridge && api.openSetupTerminal && <Button variant="outline" onClick={() => {
      void api.openSetupTerminal!(terminal.id).then(() => setNotice("Press Enter in Terminal to run the command, then retry here."),
        () => setNotice(installer ? "Open Terminal to install " + installer + ", then retry here." : "Terminal could not open. Follow the command in the message above, then retry."));
    }}>{terminal.label}</Button>}
    {notice && <span role="status" className="text-xs">{notice}</span>}
    {!inSettings && settings && <Button variant="outline" onClick={() => void navigate({ to: "/settings/setup" })}>Open setup</Button>}
    {available.map(agent => <Button key={agent} variant="outline" disabled={opening !== null}
      onClick={() => void open({ ...pending.request, agent }, true)}>Try {agent === "codex" ? "Codex" : "Claude"}</Button>)}
    {inSettings && <Button variant="ghost" onClick={dismiss}>Dismiss</Button>}
    <Button disabled={opening !== null} onClick={() => void open(pending.request, true)}>{opening ? "Opening…" : "Retry"}</Button>
  </>;
}

/** Settings is a route modal. Keep the failed selection while the person fixes setup here; the Team Lead page shows its own. */
export function SettingsLeadRecovery({ inSettings = true }: { inSettings?: boolean } = {}) {
  const { pending } = useLeadRecovery();
  const pathname = useLocation({ select: loc => loc.pathname });
  if (!pending || (inSettings && !settingsShowsLeadRecovery(pending, pathname))) return null;
  return <div className="flex flex-wrap items-center gap-2 border-b px-5 py-3 text-sm">
    <p role="status" className="min-w-48 flex-1">{description(pending.failure)}</p>
    <RecoveryActions inSettings={inSettings} />
  </div>;
}
