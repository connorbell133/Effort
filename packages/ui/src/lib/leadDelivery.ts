import type { Chat, PendingSend } from "./chat.logic.ts";
import { sameBinding, type LeadBinding } from "../shared/projectOpen.ts";

type DeliveryStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;
export type LeadDelivery = PendingSend & { binding: LeadBinding; history?: string };
export const deliverySlot = (b: LeadBinding) => "effort.lead.delivery." +
  JSON.stringify([b.project, b.effort, b.block, b.kind, b.session]);

// One unresolved submission per exact conversation. A lost IPC result is ambiguous even if a later line has
// identical text. Only an acknowledged submission may be reconciled automatically.
export function readDelivery(store: DeliveryStore, binding: LeadBinding): LeadDelivery | null {
  const value = store.getItem(deliverySlot(binding));
  if (!value) return null;
  const p: LeadDelivery = JSON.parse(value);
  if (!p.key || !sameBinding(binding, p.binding)) throw Error("Could not read the saved delivery.");
  return p;
}

export function beginDelivery(store: DeliveryStore, p: LeadDelivery) {
  if (readDelivery(store, p.binding)) throw Error("Check the previous delivery in this conversation before sending again.");
  store.setItem(deliverySlot(p.binding), JSON.stringify(p));
}

export function finishDelivery(store: DeliveryStore, p: LeadDelivery, state: "sent" | "clear") {
  if (readDelivery(store, p.binding)?.key !== p.key) return;
  const slot = deliverySlot(p.binding);
  if (state === "clear") store.removeItem(slot);
  else store.setItem(slot, JSON.stringify({ ...p, state }));
}

/** The engine refused before anything reached the conversation (blockSend.ts): the message can simply be sent again. */
export const refusedUnsent = (error: unknown) =>
  error instanceof Error && /Reconnect before sending|Nothing was sent\./i.test(error.message);

export function deliveryRecorded(p: LeadDelivery, chat: Pick<Chat, "binding" | "continuity" | "start" | "messages">) {
  const b = chat.binding;
  return p.state === "sent" && b?.block === p.binding.block && b.session === p.binding.session &&
    b.kind === p.binding.kind && p.history === chat.continuity?.history &&
    chat.messages.some((row, i) => chat.start + i >= p.after && row.role === "user" && row.text === p.text);
}
