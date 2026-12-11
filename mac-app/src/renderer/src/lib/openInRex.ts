import { toastManager } from "~/components/ui/toast";
import { hostOf } from "../../../shared/hostIds";
import { openInRexFeedback } from "../../../shared/openInRexFeedback";
import { effortsStore } from "./api";
import { api } from "./bridge";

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
