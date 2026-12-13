import { toastManager } from "~/components/ui/toast";
import { hostOf } from "../../../../../engine/node/src/shared/hostIds";
import { openInRexFeedback } from "../../../../../engine/node/src/shared/openInRexFeedback";
import { effortsStore } from "./api";
import { api } from "./bridge";

/** An agent whose Rex block is gone: resume its recorded conversation in a new block, then show that block in Rex. */
export async function reopenInRex(effort: string, id: string) {
  try {
    if (!api.reopen) throw Error("This bridge cannot reopen blocks.");
    const { block } = await api.reopen(effort, id);
    await api.openInRex(block);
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
  try {
    await api.openInRex(id);
  } catch (error) {
    toastManager.add({ type: "error", title: "Could not open in Rex", description: openInRexFeedback(error) });
  }
}
