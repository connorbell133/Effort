import { toastManager } from "~/components/ui/toast";
import { openInRexFeedback } from "../../../shared/openInRexFeedback";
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

export async function openInRex(id: string) {
  try {
    await api.openInRex(id);
  } catch (error) {
    toastManager.add({ type: "error", title: "Could not open in Rex", description: openInRexFeedback(error) });
  }
}
