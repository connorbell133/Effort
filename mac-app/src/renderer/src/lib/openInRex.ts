import { toastManager } from "~/components/ui/toast";
import { api } from "./bridge";

export async function openInRex(id: string) {
  try {
    await api.openInRex(id);
  } catch (error) {
    toastManager.add({ type: "error", title: "Could not open in Rex", description: String(error) });
  }
}
