import { useLocation, useNavigate } from "@tanstack/react-router";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { readLeadFailure, type LeadFailure, type RecoveryAgent } from "../../../shared/leadRecovery";
import { api, refreshEffortHome, refreshEfforts } from "../lib/api";
import { openPickerProject } from "./ProjectPicker.logic";
import { projectLeadRoute, type SidebarProject } from "./Sidebar.logic";
import { Button } from "./ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPopup, DialogTitle } from "./ui/dialog";

type Request = ({ kind: "add" } | { kind: "project"; project: SidebarProject } | { kind: "lead"; effort: string; host: string }) & { agent?: RecoveryAgent };
type Pending = { request: Request; failure: LeadFailure };
type Controls = { open(request: Request, retry?: boolean): Promise<boolean>; opening: string | null;
  pending: Pending | null; dismiss(): void };
const Context = createContext<Controls | null>(null);
export const useLeadRecovery = () => useContext(Context)!;

export function LeadRecoveryProvider({ children }: { children: ReactNode }) {
  const navigate = useNavigate();
  const inSettings = useLocation({ select: loc => loc.pathname.startsWith("/settings") });
  const [opening, setOpening] = useState<string | null>(null);
  const busy = useRef(false);
  const [pending, setPending] = useState<Pending | null>(null);

  async function open(request: Request, retry = false) {
    if (busy.current) return false;
    busy.current = true;
    setOpening(request.kind === "project" ? request.project.key : request.kind);
    try {
      let route;
      if (request.kind === "project") route = await openPickerProject(request.project, api, "item-press", request.agent);
      else {
        const made = request.kind === "add" ? await window.desktopBridge!.addProject!(retry, request.agent) :
          await api.openProjectLead!(request.effort, request.host, request.agent);
        if (!made) return false;
        route = await projectLeadRoute(made, request.kind === "lead" ? request.host : "local", api.board);
      }
      if (!route) return false;
      void refreshEfforts();
      if (request.kind === "lead" && request.effort === route.effort) void refreshEffortHome(route.effort);
      await navigate({ to: "/$host/$effort/$block", params: route });
      setPending(null);
      return true;
    } catch (error) {
      setPending({ request, failure: readLeadFailure(error) });
      return false;
    } finally {
      busy.current = false;
      setOpening(null);
    }
  }

  const dismiss = () => { if (!busy.current) setPending(null); };
  return <Context.Provider value={{ open, opening, pending, dismiss }}>
    {children}
    <Dialog open={!!pending && !inSettings} onOpenChange={shown => { if (!shown && !inSettings) dismiss(); }}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>Could not open Team Lead</DialogTitle>
          <DialogDescription>{pending && description(pending.failure)}</DialogDescription>
        </DialogHeader>
        <DialogFooter><RecoveryActions /></DialogFooter>
      </DialogPopup>
    </Dialog>
  </Context.Provider>;
}

/** The other host a request is for; undefined on this machine, where Rex and Terminal can be opened. */
const requestHost = (request: Request) => {
  const host = request.kind === "lead" ? request.host : request.kind === "project" ? request.project.host : "local";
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
  const offerAlternatives = pending && ["harness_missing", "harness_exited"].includes(pending.failure.code);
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
    {terminal && window.desktopBridge && <Button variant="outline" onClick={() => {
      void api.openSetupTerminal(terminal.id).then(() => setNotice("Press Enter in Terminal to run the command, then retry here."),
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

/** Settings is a route modal. Keep the failed selection while the person fixes setup here. */
export function SettingsLeadRecovery() {
  const { pending } = useLeadRecovery();
  if (!pending) return null;
  return <div className="flex flex-wrap items-center gap-2 border-b px-5 py-3 text-sm">
    <p role="status" className="min-w-48 flex-1">{description(pending.failure)}</p>
    <RecoveryActions inSettings />
  </div>;
}
