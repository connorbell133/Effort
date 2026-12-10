import { useState } from "react";
import { Button } from "./ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPopup, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";

export function NewProjectFolder({ close, open }: { close(): void; open(ticket?: string): void }) {
  const [parent, setParent] = useState<{ ticket: string; path: string }>();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const bridge = window.desktopBridge!;
  async function chooseParent() {
    setBusy(true); setError("");
    try {
      const choice = await bridge.chooseProjectFolder!("parent");
      if (choice) setParent(choice);
    } catch { setError("Could not select a parent folder."); }
    finally { setBusy(false); }
  }
  async function create() {
    if (!parent || busy || !name.trim()) return;
    setBusy(true); setError("");
    try { open((await bridge.createProjectFolder!(parent.ticket, name)).ticket); }
    catch (e) { setError((e instanceof Error ? e.message : String(e)).replace(/^.*?Error: /, "")); }
    finally { setBusy(false); }
  }
  return <Dialog open onOpenChange={shown => { if (!shown && !busy) close(); }}>
    <DialogPopup><DialogHeader><DialogTitle>Start in an empty folder</DialogTitle>
      <DialogDescription>Choose an empty folder on this Mac or create one for the project.</DialogDescription></DialogHeader>
      {parent ? <div className="space-y-2">
        <label className="text-sm">Folder name<Input value={name} autoFocus onChange={e => setName(e.target.value)} /></label>
        <p className="break-all text-xs text-muted-foreground" aria-live="polite">{parent.path.replace(/\/$/, "")}/{name}</p>
      </div> : null}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <DialogFooter>
        {!parent && <Button variant="outline" disabled={busy} onClick={() => open()}>Choose empty folder</Button>}
        <Button variant={parent ? "outline" : "default"} disabled={busy} onClick={() => void chooseParent()}>{parent ? "Change parent…" : "Choose parent for new folder…"}</Button>
        {parent && <Button disabled={busy || !name.trim()} onClick={() => void create()}>Create folder and open</Button>}
      </DialogFooter>
    </DialogPopup>
  </Dialog>;
}
