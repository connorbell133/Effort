import { toastManager } from "../components/ui/toast";
import { hostOf } from "../shared/hostIds.ts";
import { openInRexFeedback } from "../shared/openInRexFeedback";
import { effortsStore } from "./api";
import { api } from "./bridge";

/** Said where the client cannot reach Rex windows at all (a browser), instead of blaming the connection to Rex. */
export const openInRexDesktopOnly = "Open in Rex works in the Effort desktop app, not in this browser.";

/** An agent whose Rex block is gone: resume its recorded conversation in a new block, then show that block in Rex. */
export async function reopenInRex(effort: string, id: string) {
  const { reopen, openInRex } = api;
  if (!reopen || !openInRex) {
    toastManager.add({ type: "error", title: "Could not reopen in Rex", description: openInRexDesktopOnly });
    return;
  }
  try {
    const { block } = await reopen(effort, id);
    await openInRex(block);
  } catch (error) {
    toastManager.add({ type: "error", title: "Could not reopen in Rex", description: openInRexFeedback(error) });
  }
}

/** Selects the block in the Rex app on this machine. A block on another host is not in it: say where it is. */
export async function openInRex(id: string) {
  const hosts = [...new Set((effortsStore.get().value ?? []).map((e) => e.host))].filter((h) => h !== "local");
  const host = hostOf(id, hosts);
  if (host) {
    toastManager.add({ type: "error", title: "Could not open in Rex", description: `This block runs on ${host}. Open in Rex selects blocks on this machine.` });
    return;
  }
  const open = api.openInRex;
  if (!open) {
    toastManager.add({ type: "error", title: "Could not open in Rex", description: openInRexDesktopOnly });
    return;
  }
  try {
    await open(id);
  } catch (error) {
    toastManager.add({ type: "error", title: "Could not open in Rex", description: openInRexFeedback(error) });
  }
}
