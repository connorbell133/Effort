// Settings → Connections: the other hosts whose projects this Effort shows (burst.json `hosts`). Each host runs its
// own engine and bridge; this page only says where they are and how they answer.
import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { CircleAlertIcon, CircleCheckIcon, CircleDashedIcon, CircleIcon } from "lucide-react";
import type { HostStatus } from "../../../../shared/hostIds";
import { validHostName } from "../../../../shared/hostIds";
import { useHosts } from "../../hooks/useHosts";
import { api, refreshEfforts, useLiveState } from "../../lib/api";
import { projectLeadRoute } from "../Sidebar.logic";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { SetupStatusRow } from "./SetupStatusRow";

const STATE: Record<HostStatus["state"], { label: string; color: string; Icon: typeof CircleIcon }> = {
  up: { label: "Connected", color: "text-success-foreground", Icon: CircleCheckIcon },
  outdated: { label: "Connected, another version", color: "text-warning-foreground", Icon: CircleAlertIcon },
  connecting: { label: "Connecting…", color: "text-muted-foreground", Icon: CircleDashedIcon },
  down: { label: "Not reachable", color: "text-destructive", Icon: CircleIcon },
};

const message = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']*': (Error: )?/, "");

function HostRow({ host, onList }: { host: HostStatus; onList: (list: HostStatus[]) => void }) {
  const navigate = useNavigate();
  const [adding, setAdding] = useState(false);
  const [showSetup, setShowSetup] = useState(false);
  const [path, setPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const { label, color, Icon } = STATE[host.state];
  const reachable = host.state === "up" || host.state === "outdated";
  // The host's own setup checks (Rex, GitHub, harnesses), read there; a command is copied, to run in its terminal.
  const setup = useLiveState(showSetup && reachable ? `setup@${host.name}` : null, () => api.setupStatus(false, host.name), { onFocus: true });
  const efforts = host.efforts === 1 ? "1 effort or session" : `${host.efforts} efforts and sessions`;
  const addProject = async () => {
    setBusy(true);
    setNote("");
    try {
      const made = await api.addProject!(host.name, path.trim().replace(/(.)\/+$/, "$1"));
      void refreshEfforts();
      await navigate({ to: "/$host/$effort/$block", params: await projectLeadRoute(made, host.name, api.board) });
    } catch (e) {
      setNote(message(e));
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    setBusy(true);
    setNote("");
    try {
      onList(await api.hostSet!(host.name, null));
      void refreshEfforts();
    } catch (e) {
      setNote(message(e));
      setBusy(false);
    }
  };
  return (
    <SettingsRow
      title={<span className="flex items-center gap-2"><Icon aria-hidden="true" className={`size-4 shrink-0 ${color}`} />{host.name}</span>}
      description={<span className="break-all">{host.url}</span>}
      status={<>
        <span className={color}>{label}</span>
        {host.version ? ` · Effort ${host.version}` : ""}
        {host.efforts > 0 ? ` · ${efforts}${reachable ? "" : " when last seen"}` : ""}
        {host.error ? <span className="block whitespace-pre-wrap break-words pt-0.5">{host.error}</span> : null}
      </>}
      control={<div className="flex flex-wrap gap-2">
        <Button variant="outline" disabled={!reachable} aria-expanded={showSetup} onClick={() => setShowSetup(!showSetup)}>Setup</Button>
        <Button variant="outline" disabled={busy || !reachable} aria-expanded={adding} onClick={() => { setAdding(!adding); setNote(""); }}>Add project…</Button>
        <Button variant="outline" disabled={busy} onClick={() => void remove()} aria-label={`Remove ${host.name}`}>Remove</Button>
      </div>}
    >
      {adding && (
        <form className="flex flex-wrap items-center gap-2 py-2" onSubmit={(e) => { e.preventDefault(); void addProject(); }}>
          <label htmlFor={`host-project-${host.name}`} className="sr-only">Project folder on {host.name}</label>
          <Input id={`host-project-${host.name}`} value={path} onChange={(e) => setPath(e.target.value)} disabled={busy} placeholder={`/absolute/path/on/${host.name}`} autoComplete="off" spellCheck={false} className="min-w-48 flex-1 font-mono" />
          <Button type="submit" disabled={busy || !path.trim().startsWith("/")}>{busy ? "Opening…" : "Open Team lead"}</Button>
        </form>
      )}
      {showSetup && reachable && (
        <div className="py-1">
          {!setup.value && !setup.error && <p role="status" className="py-1 text-xs text-muted-foreground">Checking setup on {host.name}…</p>}
          {setup.error && <p role="alert" className="py-1 text-xs">Could not check setup on {host.name}: {message(setup.error)}</p>}
          <ul className="divide-y">{setup.value?.items.map((item) => <li key={item.id}><SetupStatusRow item={item} stale={false} canOpenTerminal={false} /></li>)}</ul>
        </div>
      )}
      <p role="status" aria-live="polite" className="whitespace-pre-wrap break-words pb-2 text-sm">{note}</p>
    </SettingsRow>
  );
}

export function ConnectionsSettingsPanel() {
  const { value, error, loading, set, retry } = useHosts();
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const hosts = (value ?? []).filter((h) => h.name);
  const problems = (value ?? []).filter((h) => !h.name);
  const taken = hosts.some((h) => h.name === name);
  const add = async () => {
    setBusy(true);
    setNote("");
    try {
      set(await api.hostSet!(name, url.trim()));
      setName("");
      setUrl("");
    } catch (e) {
      setNote(message(e));
    } finally {
      setBusy(false);
    }
  };
  if (!api.hosts || !api.hostSet)
    return <SettingsPageContainer><SettingsSection title="Connections"><p role="status" className="p-4 text-sm">This bridge has no connections to other hosts. Update Effort on the machine serving this page.</p></SettingsSection></SettingsPageContainer>;
  return <SettingsPageContainer>
    <SettingsSection
      title="Connections"
      description={<>Other machines that run Rex and Effort. Their projects join the sidebar; agents, files and settings stay on the host. On each host, run <code className="whitespace-nowrap">rex-effort serve --http</code> and expose it to your tailnet with <code>tailscale serve</code>.</>}
      headerAction={<Button onClick={retry} variant="outline">Check again</Button>}
    >
      {loading && !value && <p role="status" className="p-4 text-sm">Reading connections…</p>}
      {error && <p role="alert" className="p-4 text-sm">Could not read connections: {error}</p>}
      {value && hosts.length === 0 && <p role="status" className="p-4 text-sm text-muted-foreground">No connections. Everything shown is on this machine.</p>}
      {hosts.map((host) => <HostRow key={host.name} host={host} onList={set} />)}
      {problems.map((p) => <p key={p.error} role="alert" className="px-4 py-2 text-sm">{p.error}</p>)}
    </SettingsSection>
    <SettingsSection title="Add a connection" description={<>The name follows a host's efforts and blocks after @, as in <code>main@studio</code>. The address is what <code>tailscale serve status</code> prints on that host.</>}>
      <SettingsRow title="Host" description="Anyone who can reach this address on your tailnet can act on that host: there is no separate sign-in.">
        <form className="flex flex-wrap items-center gap-2 py-2" onSubmit={(e) => { e.preventDefault(); void add(); }}>
          <label htmlFor="host-name" className="sr-only">Name</label>
          <Input id="host-name" value={name} onChange={(e) => setName(e.target.value.toLowerCase())} disabled={busy} placeholder="studio" maxLength={32} autoComplete="off" spellCheck={false} className="w-32" />
          <label htmlFor="host-url" className="sr-only">Address</label>
          <Input id="host-url" value={url} onChange={(e) => setUrl(e.target.value)} disabled={busy} placeholder="https://studio.your-tailnet.ts.net:8445" autoComplete="off" spellCheck={false} className="min-w-56 flex-1" />
          <Button type="submit" disabled={busy || !validHostName(name) || !url.trim()}>{taken ? "Change address" : "Connect"}</Button>
        </form>
        <p role="status" aria-live="polite" className="whitespace-pre-wrap break-words pb-2 text-sm">
          {note || (name && !validHostName(name) ? 'A name is lowercase letters, digits and -, and not "local".' : "")}
        </p>
      </SettingsRow>
    </SettingsSection>
  </SettingsPageContainer>;
}
