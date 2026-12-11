// Add project on another host: its folders are not this machine's to browse, so the folder is typed as a path there.
import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { api, refreshEfforts } from "../../lib/api";
import { projectLeadRoute } from "../Sidebar.logic";
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { Dialog, DialogDescription, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']*': (Error: )?/, "");

export function AddHostProjectDialog({ host, onClose }: { host: string | null; onClose: () => void }) {
  const navigate = useNavigate();
  const [path, setPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [shown, setShown] = useState(host);
  if (host !== shown) {
    setShown(host);
    setPath("");
    setError("");
  }
  const name = host ?? shown ?? ""; // the name stays while the dialog closes
  const add = async () => {
    setBusy(true);
    setError("");
    try {
      const made = await api.addProject!(name, path.trim().replace(/(.)\/+$/, "$1"));
      void refreshEfforts();
      onClose();
      await navigate({ to: "/$host/$effort/$block", params: await projectLeadRoute(made, name, api.board) });
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={host !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogPopup className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Add project on {name}</DialogTitle>
          <DialogDescription>The project's folder on {name}. Its agents and files stay on that host.</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void add(); }}>
            <div>
              <label htmlFor="host-project-path" className="mb-1.5 block text-xs font-medium text-foreground">Folder</label>
              <Input id="host-project-path" value={path} onChange={(e) => setPath(e.target.value)} disabled={busy} placeholder={`/absolute/path/on/${name}`} autoComplete="off" spellCheck={false} className="font-mono" />
            </div>
            {error ? <Alert variant="error"><AlertDescription className="whitespace-pre-wrap break-words">{error}</AlertDescription></Alert> : null}
            <Button type="submit" variant="outline" className="w-full" disabled={busy || !path.trim().startsWith("/")}>{busy ? "Adding…" : "Add project"}</Button>
          </form>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
