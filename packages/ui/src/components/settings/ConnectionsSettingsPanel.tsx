// Settings → Connections: the other hosts whose projects this Effort shows (burst.json `hosts`). Each host runs its
// own engine and bridge; this page only says where they are and how they answer.
// The rows, menu, dialog and empty state follow t3code's ConnectionsSettings, SavedEnvironmentRows and AddEnvironmentDialog.
import { useState } from "react";
import { ChevronsLeftRightEllipsisIcon, EllipsisIcon, ListChecksIcon, PencilIcon, PlusIcon, RefreshCwIcon } from "lucide-react";
import type { HostStatus } from "../../shared/hostIds";
import { validHostName } from "../../shared/hostIds.ts";
import { useHosts } from "../../hooks/useHosts";
import { api, refreshEfforts, useLiveState } from "../../lib/api";
import { cn } from "../../lib/utils";
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { Dialog, DialogDescription, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { EnvironmentRow } from "./EnvironmentRow";
import { SettingsPageContainer, SettingsSection } from "./settingsLayout";
import { SetupStatusRow } from "./SetupStatusRow";
import { canReadHostSetup, connectionsAccess, EDIT_ELSEWHERE, lockedRemedy, type ConnectionsAccess } from "./connections.logic";

const STATE: Record<HostStatus["state"], { label: string; color: string }> = {
  up: { label: "Connected", color: "" },
  outdated: { label: "Connected, another version", color: "text-warning-foreground" },
  connecting: { label: "Connecting…", color: "" },
  down: { label: "Not reachable", color: "text-destructive" },
  locked: { label: "Password needed", color: "text-warning-foreground" },
};

const message = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']*': (Error: )?/, "");

/** Add a connection, or change the address or password of `target`. */
function ConnectionDialog({ open, target, hosts, onOpenChange, onList }: {
  open: boolean;
  target: HostStatus | null;
  hosts: HostStatus[];
  onOpenChange: (open: boolean) => void;
  onList: (list: HostStatus[]) => void;
}) {
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [password, setPassword] = useState("");
  const [forget, setForget] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [seen, setSeen] = useState<string | null | undefined>(undefined);
  const key = open ? (target?.name ?? null) : undefined;
  if (key !== seen) {
    // Opened, or opened for another host: start from that host's values.
    setSeen(key);
    setName(target?.name ?? "");
    setUrl(target?.url ?? "");
    setPassword("");
    setForget(false);
    setError("");
  }
  const taken = !target && hosts.some((h) => h.name === name);
  const badName = name !== "" && !validHostName(name);
  const save = async () => {
    setBusy(true);
    setError("");
    try {
      // A typed password is saved; none typed keeps what is saved, unless it is to be forgotten.
      onList(await api.hostSet!(name, url.trim(), ...(password.trim() ? [password.trim()] : forget ? [null] : [])));
      void refreshEfforts();
      onOpenChange(false);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-h-[80dvh] sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{target ? `Edit ${target.name}` : "Add a connection"}</DialogTitle>
          <DialogDescription>
            On the host, run <code className="whitespace-nowrap">rex-effort serve --http</code> and expose it to your tailnet with <code>tailscale serve</code>. Without a password on the host, anyone who can reach the address can act on it.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void save(); }}>
            <div className="grid gap-3 sm:grid-cols-[9rem_minmax(0,1fr)]">
              <div>
                <label htmlFor="host-name" className="mb-1.5 block text-xs font-medium text-foreground">Name</label>
                <Input id="host-name" value={name} onChange={(e) => setName(e.target.value.toLowerCase())} disabled={busy || !!target} placeholder="studio" maxLength={32} autoComplete="off" spellCheck={false} aria-describedby="host-name-hint" />
              </div>
              <div>
                <label htmlFor="host-url" className="mb-1.5 block text-xs font-medium text-foreground">Address</label>
                <Input id="host-url" value={url} onChange={(e) => setUrl(e.target.value)} disabled={busy} placeholder="https://studio.your-tailnet.ts.net:8445" autoComplete="off" spellCheck={false} />
              </div>
            </div>
            <div>
              <label htmlFor="host-password" className="mb-1.5 block text-xs font-medium text-foreground">Password <span className="font-normal text-muted-foreground">(if the host has one)</span></label>
              <Input id="host-password" type="password" value={password} onChange={(e) => { setPassword(e.target.value); setForget(false); }} disabled={busy || forget}
                placeholder={target?.password && !forget ? "Saved. Type a new one to change it." : "The host's bridge password"} autoComplete="off" aria-describedby="host-password-hint" />
              <p id="host-password-hint" className="mt-1.5 text-xs text-muted-foreground">
                On the host, <code className="whitespace-nowrap">rex-effort serve --password show</code> prints it, setting one if there is none. An address outside your tailnet needs one.
                {target?.password ? <> <button type="button" className="underline" onClick={() => { setForget(!forget); setPassword(""); }}>{forget ? "Keep the saved password" : "Forget the saved password"}</button></> : null}
              </p>
            </div>
            <p id="host-name-hint" className={cn("text-xs text-muted-foreground", (badName || taken) && "text-destructive")}>
              {badName ? 'A name is lowercase letters, digits and -, and not "local".'
                : taken ? `${name} is already a connection. Change its address from its row.`
                : <>The name follows the host's efforts and blocks after @, as in <code>main@studio</code>. The address is what <code>tailscale serve status</code> prints on that host.</>}
            </p>
            {error ? <Alert variant="error"><AlertDescription className="whitespace-pre-wrap break-words">{error}</AlertDescription></Alert> : null}
            <Button type="submit" variant="outline" className="w-full" disabled={busy || !validHostName(name) || taken || !url.trim()}>
              {target ? null : <PlusIcon className="size-3.5" />}
              {busy ? "Connecting…" : target ? "Save" : "Add connection"}
            </Button>
          </form>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

function HostRow({ host, access, onList, onEdit }: { host: HostStatus; access: ConnectionsAccess; onList: (list: HostStatus[]) => void; onEdit: (host: HostStatus) => void }) {
  const [showSetup, setShowSetup] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const { label, color } = STATE[host.state];
  const reachable = host.state === "up" || host.state === "outdated";
  // A bridge that answers setup for its own host only (the browser's) has none to show for a connection.
  const setupHere = canReadHostSetup(api);
  // The host's own setup checks (Rex, GitHub, harnesses), read there; a command is copied, to run in its terminal.
  const setup = useLiveState(setupHere && showSetup && reachable ? `setup@${host.name}` : null, () => api.setupStatus(false, host.name), { onFocus: true });
  const remedy = lockedRemedy(host, access);
  const efforts = host.efforts === 1 ? "1 effort or session" : `${host.efforts} efforts and sessions`;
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
    <EnvironmentRow
      label={host.name}
      dimmed={host.state === "down" || host.state === "locked"}
      subtitle={<span className="flex min-w-0 items-center gap-1">
        <span className={cn("shrink-0", color)}>{label}</span>
        <span aria-hidden className="shrink-0">·</span>
        <span className="min-w-0 truncate" title={host.url}>{host.url.replace(/^https?:\/\//, "")}</span>
      </span>}
      below={<>
        {host.version || host.efforts > 0 ? (
          <p className="truncate text-xs text-muted-foreground">
            {[host.version ? `Effort ${host.version}` : "", host.efforts > 0 ? `${efforts}${reachable ? "" : " when last seen"}` : ""].filter(Boolean).join(" · ")}
          </p>
        ) : null}
        {host.error || remedy ? <p className="whitespace-pre-wrap break-words pt-0.5 text-xs text-muted-foreground">{[host.error, remedy].filter(Boolean).join(" ")}</p> : null}
      </>}
      detail={<>
        {setupHere && showSetup && reachable && (
          <div className="mt-2 border-t border-border/50 pt-1">
            {!setup.value && !setup.error && <p role="status" className="py-1 text-xs text-muted-foreground">Checking setup on {host.name}…</p>}
            {setup.error && <p role="alert" className="py-1 text-xs">Could not check setup on {host.name}: {message(setup.error)}</p>}
            <ul className="divide-y">{setup.value?.items.map((item) => <li key={item.id}><SetupStatusRow item={item} stale={false} canOpenTerminal={false} /></li>)}</ul>
          </div>
        )}
        <p role="status" aria-live="polite" className={cn("whitespace-pre-wrap break-words text-xs text-destructive", note && "pt-2")}>{note}</p>
      </>}
    >
      {setupHere || access === "edit" ? <Menu>
        <MenuTrigger render={<Button type="button" variant="ghost-muted" size="icon-xs" disabled={busy} aria-label={`More actions for ${host.name}`} />}>
          <EllipsisIcon className="size-3.5" />
        </MenuTrigger>
        <MenuPopup align="end">
          {setupHere ? <MenuItem disabled={!reachable} onClick={() => setShowSetup(!showSetup)}>
            <ListChecksIcon />
            {showSetup ? "Hide setup" : "Setup"}
          </MenuItem> : null}
          {access === "edit" ? <>
            <MenuItem onClick={() => onEdit(host)}>
              <PencilIcon />
              Edit connection…
            </MenuItem>
            <MenuSeparator />
            <MenuItem variant="destructive" onClick={() => void remove()}>Remove from this Effort</MenuItem>
          </> : null}
        </MenuPopup>
      </Menu> : null}
    </EnvironmentRow>
  );
}

export function ConnectionsSettingsPanel() {
  const { value, error, loading, set, retry } = useHosts();
  const [dialog, setDialog] = useState<{ open: boolean; target: HostStatus | null }>({ open: false, target: null });
  const hosts = (value ?? []).filter((h) => h.name);
  const problems = (value ?? []).filter((h) => !h.name);
  // Reading connections and changing them are separate: a bridge that lists them but cannot change them (the
  // browser's) shows the same list read-only. Only one with no list at all is too old to show any.
  const access = connectionsAccess(api);
  if (access === "none")
    return <SettingsPageContainer><SettingsSection title="Connections"><p role="status" className="p-4 text-sm">This bridge does not list connections to other hosts. Update Effort on the machine serving this page.</p></SettingsSection></SettingsPageContainer>;
  const about = "Other machines that run Rex and Effort. Their projects join the sidebar; agents, files and settings stay on the host.";
  return <SettingsPageContainer>
    <SettingsSection
      title="Connections"
      description={access === "edit" ? about : `${about} ${EDIT_ELSEWHERE}`}
      headerAction={<div className="flex items-center gap-1">
        <Button size="xs" variant="ghost-muted" onClick={retry}>
          <RefreshCwIcon className="size-3" />
          <span>Check again</span>
        </Button>
        {access === "edit" ? <Button size="xs" variant="ghost-muted" onClick={() => setDialog({ open: true, target: null })}>
          <PlusIcon className="size-3" />
          <span>Add connection</span>
        </Button> : null}
      </div>}
    >
      {loading && !value && <p role="status" className="p-4 text-sm">Reading connections…</p>}
      {error && <p role="alert" className="p-4 text-sm">Could not read connections: {error}</p>}
      {value && hosts.length === 0 && (
        <Empty className="min-h-52">
          <EmptyMedia variant="icon"><ChevronsLeftRightEllipsisIcon /></EmptyMedia>
          <EmptyHeader>
            <EmptyTitle>No connections</EmptyTitle>
            <EmptyDescription>{access === "edit"
              ? "Everything shown is on this machine. Click “Add connection” to show another host's projects."
              : "Everything shown is on the machine serving this page. Connections are added in the Effort desktop app there."}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
      {hosts.map((host) => <HostRow key={host.name} host={host} access={access} onList={set} onEdit={(target) => setDialog({ open: true, target })} />)}
      {problems.map((p) => <p key={p.error} role="alert" className="px-4 py-2 text-sm">{p.error}</p>)}
    </SettingsSection>
    {access === "edit" ? <ConnectionDialog open={dialog.open} target={dialog.target} hosts={hosts} onOpenChange={(open) => setDialog((d) => ({ ...d, open }))} onList={set} /> : null}
  </SettingsPageContainer>;
}
