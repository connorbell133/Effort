// Add project: first the host it lives on (this machine or a connection), then its folder there, chosen from that
// host's own folders.
import { useEffect, useState } from "react";
import { ChevronRightIcon, CornerLeftUpIcon, FolderGit2Icon, FolderIcon, HomeIcon } from "lucide-react";
import { usePostHog } from "@posthog/react";
import type { FolderList } from "../../../../shared/effort";
import { useHosts } from "../../hooks/useHosts";
import { api } from "../../lib/api";
import { cn } from "../../lib/utils";
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { Dialog, DialogDescription, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']*': (Error: )?/, "");
const hostLabel = (host: string) => (host === "local" ? "This Mac" : host);

export function AddProjectDialog({ open, onOpenChange, onChoose }: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChoose: (host: string, path: string) => void;
}) {
  const connections = useHosts();
  const posthog = usePostHog();
  const [host, setHost] = useState("local");
  const [path, setPath] = useState<string | null>(null); // null: the host's home folder
  const [list, setList] = useState<FolderList | null>(null);
  const [error, setError] = useState("");
  const hosts = [{ name: "local", ready: true }, ...(connections.value ?? []).filter((h) => h.name).map((h) => ({ name: h.name, ready: h.state === "up" || h.state === "outdated" }))];

  useEffect(() => {
    if (!open) return;
    let current = true;
    setError("");
    api.folders!(path, host).then(
      (found) => { if (current) setList(found); },
      (e) => { if (current) setError(message(e)); },
    );
    return () => { current = false; };
  }, [open, host, path]);

  const shown = list && !error ? list : null;
  const loading = !list && !error;
  const go = (to: string | null) => { setList(null); setPath(to); };
  const name = shown ? shown.path.split("/").filter(Boolean).pop() ?? "/" : "";
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-h-[85dvh] sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Add project</DialogTitle>
          <DialogDescription>Choose the host the project lives on, then its folder there. Its agents and files stay on that host.</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-4">
            <div>
              <span id="add-project-host" className="mb-1.5 block text-xs font-medium text-foreground">Host</span>
              <Select value={host} onValueChange={(next) => { if (next && next !== host) { setHost(next); go(null); } }}>
                <SelectTrigger aria-labelledby="add-project-host" className="w-full"><SelectValue>{hostLabel(host)}</SelectValue></SelectTrigger>
                <SelectPopup>
                  {hosts.map((h) => <SelectItem key={h.name} value={h.name} disabled={!h.ready}>
                    {hostLabel(h.name)}{h.ready ? "" : " (not reachable)"}
                  </SelectItem>)}
                </SelectPopup>
              </Select>
            </div>
            <div>
              <span id="add-project-folder" className="mb-1.5 block text-xs font-medium text-foreground">Folder</span>
              <div className="overflow-hidden rounded-lg border border-border">
                <div className="flex items-center gap-1 border-b border-border bg-muted/40 px-2 py-1.5">
                  <Button type="button" size="icon-xs" variant="ghost-muted" aria-label="Parent folder" disabled={!shown?.parent} onClick={() => go(shown!.parent)}><CornerLeftUpIcon className="size-3.5" /></Button>
                  <Button type="button" size="icon-xs" variant="ghost-muted" aria-label="Home folder" disabled={!shown || shown.path === shown.home} onClick={() => go(null)}><HomeIcon className="size-3.5" /></Button>
                  <p className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground" dir="rtl" title={shown?.path}><bdi>{shown?.path ?? (loading ? "Reading folders…" : path ?? "")}</bdi></p>
                </div>
                <ul aria-labelledby="add-project-folder" aria-busy={loading} className="h-64 overflow-y-auto py-1">
                  {shown?.folders.map((f) => <li key={f.path}>
                    <button type="button" onClick={() => go(f.path)}
                      className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm outline-none hover:bg-accent focus-visible:bg-accent">
                      {f.repo ? <FolderGit2Icon aria-hidden className="size-4 shrink-0 text-foreground" /> : <FolderIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />}
                      <span className={cn("min-w-0 flex-1 truncate", !f.repo && "text-muted-foreground")}>{f.name}</span>
                      {f.repo ? <span className="shrink-0 text-xs text-muted-foreground">checkout</span> : null}
                      <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground/60" />
                    </button>
                  </li>)}
                  {shown && shown.folders.length === 0 ? <li className="px-3 py-2 text-sm text-muted-foreground">No folders in here.</li> : null}
                  {loading ? <li role="status" className="px-3 py-2 text-sm text-muted-foreground">Reading folders on {hostLabel(host)}…</li> : null}
                </ul>
              </div>
            </div>
            {error ? <Alert variant="error"><AlertDescription className="whitespace-pre-wrap break-words">
              {error}{path !== null ? <> <button type="button" className="underline" onClick={() => go(null)}>Back to the home folder</button></> : null}
            </AlertDescription></Alert> : null}
            <Button type="button" variant="outline" className="w-full" disabled={!shown} onClick={() => {
              posthog?.capture("project_added", { host_type: host === "local" ? "local" : "remote", is_checkout: shown!.repo });
              onOpenChange(false);
              onChoose(host, shown!.path);
            }}>
              <span className="truncate">{shown ? `Add ${name}` : "Add project"}</span>
            </Button>
            {shown && !shown.repo ? <p className="text-xs text-muted-foreground">{name} has no git or jj checkout in it. A project is normally a folder marked checkout.</p> : null}
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
