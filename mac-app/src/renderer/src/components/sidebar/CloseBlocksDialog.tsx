// Confirms retiring (agents) or stopping (services, shells) one or more blocks from the sidebar, then closes them one
// by one through the bridge's closeBlock (`rex-effort retire BLOCK`), which keeps each in the effort's archive.
import { useState } from "react";

import type { Block } from "../../../../../../engine/node/src/shared/effort";
import { api } from "~/lib/api";
import { clearSelection } from "~/lib/blockSelection";
import { closeVerb } from "../Sidebar.logic";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { toastManager } from "../ui/toast";

export type CloseRequest = { effort: string; blocks: Block[] };

export function CloseBlocksDialog({ request, onClose }: { request: CloseRequest; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const { blocks } = request;
  const verbs = new Set(blocks.map((b) => closeVerb(b)));
  const verb = verbs.size === 1 && verbs.has("Stop") ? "Stop" : "Retire";
  const what = blocks.length === 1 ? blocks[0]!.name : `${blocks.length} blocks`;
  const run = async () => {
    setBusy(true);
    const failed: string[] = [];
    for (const b of blocks) await api.closeBlock!(request.effort, b.id).catch((e: unknown) => failed.push(`${b.name}: ${e}`));
    setBusy(false);
    clearSelection(); // closed ids would otherwise linger until the next board names them gone
    onClose();
    if (failed.length) toastManager.add({ type: "error", title: `Could not close ${failed.length === blocks.length ? what : "every block"}`, description: failed.join("\n") });
    else toastManager.add({ type: "success", title: `${verb === "Stop" ? "Stopped" : "Retired"} ${what}`, description: "Its chat stays readable under Archived." });
  };
  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>
            {verb} {what}?
          </DialogTitle>
          <DialogDescription>
            Closes the Rex {blocks.length === 1 ? "block" : "blocks"}, ending what runs there. Its chat or screen stays
            readable under Archived; worktrees and branches stay for sweep.
          </DialogDescription>
        </DialogHeader>
        {blocks.length > 1 ? (
          <DialogPanel>
            <ul className="space-y-1 rounded-lg bg-muted px-3 py-2 font-mono text-xs">
              {blocks.map((b) => (
                <li key={b.id}>
                  {b.name} <span className="text-muted-foreground">({b.role})</span>
                </li>
              ))}
            </ul>
          </DialogPanel>
        ) : null}
        <DialogFooter>
          <DialogClose render={<Button variant="ghost" />} disabled={busy}>
            Cancel
          </DialogClose>
          <Button variant="destructive" onClick={() => void run()} disabled={busy || !api.closeBlock}>
            {busy ? "Closing…" : verb}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
