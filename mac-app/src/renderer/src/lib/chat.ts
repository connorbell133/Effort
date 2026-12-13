// The chats this page has open or opened: each block's window of its transcript (chat.logic.ts), updated by slices
// that carry only what changed, and its sends not yet in the transcript. A chat left keeps its tail, so coming back
// shows it at once while the update since then loads.
import { FirstExchange, type OpenTrace } from "./projectOpening";
import { sameBinding, type LeadBinding } from "../../../../../engine/node/src/shared/projectOpen";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { type ChatMessage, TRANSCRIPT_PAGE } from "../../../../../engine/node/src/shared/effort";
import { serial } from "../../../../../engine/node/src/shared/serial";
import { api, everything } from "./api";
import { markSent, unmarkSent } from "./blockSeen";
import { applySlice, type Chat, type PendingSend, tailOf, unrecorded } from "./chat.logic";

import { beginDelivery, deliveryRecorded, deliverySlot, finishDelivery, readDelivery, type LeadDelivery } from "./leadDelivery";

interface Entry {
  chat: Chat | null;
  exchange?: FirstExchange;
  pending: PendingSend[];
  update: () => Promise<void>;
  enqueue: (load: () => Promise<void>) => Promise<void>;
  earlier: Promise<void> | null;
  error: string | null;
}

const entries = new Map<string, Entry>();
const listeners = new Map<string, Set<() => void>>();
const notify = (blockId: string) => listeners.get(blockId)?.forEach((l) => l());
const set = (blockId: string, e: Entry, patch: Partial<Entry>) => {
  entries.set(blockId, { ...e, ...patch });
  notify(blockId);
};

function entry(blockId: string): Entry {
  let e = entries.get(blockId);
  if (!e) {
    // A history page and a refresh must use the range left by the previous request.
    let queued = Promise.resolve();
    const enqueue = (load: () => Promise<void>) => (queued = queued.catch(() => {}).then(load));
    e = {
      chat: null,
      pending: [],
      earlier: null,
      error: null,
      enqueue,
      update: serial(() => enqueue(async () => {
        const held = entries.get(blockId)!;
        try {
          const previous = held.chat;
          const s = await api.transcriptSlice(blockId, previous ? {
            log: previous.log, rev: previous.rev, start: previous.start, continuity: previous.continuity,
          } : {});
          const now = entries.get(blockId)!;
          const updated = applySlice(now.chat, s);
          const tracking = now.exchange;
          if (tracking && updated.binding?.session === tracking.binding.session &&
              updated.binding.kind === tracking.binding.kind && updated.binding.block === blockId &&
              tracking.observe(tracking.binding, updated.start, updated.messages)) delete now.exchange;
          const chat = listeners.get(blockId)?.size ? updated : tailOf(updated, TRANSCRIPT_PAGE);
          // A send the transcript has taken drops out; one never recorded (a picker's command) after ten minutes.
          const left = unrecorded(now.pending, updated).filter((p) => p.state !== "sent" || Date.now() - p.at < 600_000);
          if (chat !== now.chat || left.length !== now.pending.length || now.error)
            set(blockId, now, { chat, pending: left.length === now.pending.length ? now.pending : left, error: null });
        } catch (err) {
          set(blockId, entries.get(blockId)!, { error: err instanceof Error ? err.message : String(err) });
        }
      })),
    };
    entries.set(blockId, e);
  }
  return e;
}

const subscribers = new Map<string, (l: () => void) => () => void>(); // one per block: a stable subscribe
const subscribe = (blockId: string) => {
  let sub = subscribers.get(blockId);
  if (!sub)
    subscribers.set(
      blockId,
      (sub = (l) => {
        const ls = listeners.get(blockId) ?? new Set();
        listeners.set(blockId, ls);
        ls.add(l);
        return () => void ls.delete(l);
      }),
    );
  return sub;
};

export interface ChatState {
  binding?: Chat["binding"];
  continuity?: Chat["continuity"];
  /** The window of the transcript held; null until the first slice lands. */
  messages: ChatMessage[] | null;
  /** Messages before the window: "earlier" loads them. */
  start: number;
  /** Sends the transcript has not recorded, in order: shown after its messages. */
  pending: PendingSend[];
  error: string | null;
}
const noop = () => () => {};
const NONE: ChatState = { messages: null, start: 0, pending: [], error: null };
const states = new WeakMap<Entry, ChatState>();
const stateOf = (e: Entry | undefined): ChatState => {
  if (!e) return NONE;
  let s = states.get(e);
  if (!s) {
    s = { binding: e.chat?.binding, continuity: e.chat?.continuity, messages: e.chat?.messages ?? null, start: e.chat?.start ?? 0, pending: unrecorded(e.pending, e.chat), error: e.error };
    states.set(e, s);
  }
  return s;
};

/**
 * A block's chat: what is held at once, then its update, then every change of the block (a transcript append).
 * Leaving it keeps its tail. null blockId: nothing.
 */
export function useChat(blockId: string | null): ChatState {
  const state = useSyncExternalStore(
    blockId ? subscribe(blockId) : noop,
    () => (blockId ? stateOf(entries.get(blockId)) : NONE),
  );
  useEffect(() => {
    if (!blockId) return;
    const e = entry(blockId);
    void e.update();
    const off = api.onChange((c) => void ((c.block === blockId || everything(c)) && entry(blockId).update()));
    return () => {
      off();
      const now = entries.get(blockId);
      if (now?.chat) entries.set(blockId, { ...now, chat: tailOf(now.chat, TRANSCRIPT_PAGE) }); // no notify: nobody shows it
    };
  }, [blockId]);
  return state;
}

/** Loads the page before the held window, once at a time; resolves when it is shown. */
export const refreshChat = (block: string) => entry(block).update();

export function loadEarlier(blockId: string): Promise<void> {
  const e = entries.get(blockId);
  if (!e?.chat || e.chat.start === 0) return Promise.resolve();
  if (e.earlier) return e.earlier;
  const p = e.enqueue(async () => {
    const held = entries.get(blockId)!.chat;
    try {
      if (!held?.start || !listeners.get(blockId)?.size) return;
      const s = await api.transcriptSlice(blockId, {
        log: held.log, rev: held.rev, before: held.start, continuity: held.continuity,
      });
      const now = entries.get(blockId)!;
      if (!listeners.get(blockId)?.size) return;
      if (s.log === now.chat?.log || s.restored) set(blockId, now, { chat: applySlice(now.chat, s, true) });
      else void now.update(); // the file was replaced meanwhile: start over
    } catch {
      // The earlier page remains available to retry.
    } finally {
      set(blockId, entries.get(blockId)!, { earlier: null });
    }
  });
  set(blockId, e, { earlier: p });
  return p;
}

let keys = 0;
/**
 * Sends a message: it shows in the chat (sending, then queued until the transcript records it) and the block's row
 * reads Working at once, before the bridge answers. A failed send stays, with its error, for retry.
 */
export function sendMessage(effort: string, blockId: string, text: string, key = `send-${++keys}`, binding?: LeadBinding, trace?: OpenTrace): Promise<void> {
  const e = entry(blockId);
  if (binding) {
    if (binding.block !== blockId || binding.effort !== effort) return Promise.reject(Error("The conversation changed. Reconnect before sending."));
    return sendLead(binding, text, trace);
  }
  const p: PendingSend = { key, text, after: e.chat?.total ?? 0, at: Date.now(), state: "sending" };
  set(blockId, e, { pending: [...e.pending.filter((x) => x.key !== key), p] });
  markSent(blockId);
  const settle = (patch: Partial<PendingSend>) => {
    const now = entries.get(blockId)!;
    set(blockId, now, { pending: now.pending.map((x) => (x.key === key ? { ...x, ...patch } : x)) });
  };
  const delivery = api.send(effort, blockId, text);
  return delivery.then(
    () => {
      settle({ state: "sent" });
      void entry(blockId).update();
    },
    (err: unknown) => {
      unmarkSent(blockId);
      void entry(blockId).update();
      settle({ state: "failed", error: err instanceof Error ? err.message : String(err) });
      throw err;
    },
  );
}

/** A failed send again, as it was. */
export async function retrySend(effort: string, blockId: string, key: string): Promise<void> {
  const p = entries.get(blockId)?.pending.find((x) => x.key === key);
  return p ? sendMessage(effort, blockId, p.text, key) : Promise.resolve();
}

/** A failed send dropped from the chat. */
export function discardSend(blockId: string, key: string) {
  const e = entries.get(blockId);
  if (e) set(blockId, e, { pending: e.pending.filter((x) => x.key !== key) });
}

const deliveryChange = "effort-delivery-change";
function deliveryChanged() { window.dispatchEvent(new Event(deliveryChange)); }
function subscribeDelivery(notify: () => void) {
  window.addEventListener("storage", notify);
  window.addEventListener(deliveryChange, notify);
  return () => { window.removeEventListener("storage", notify); window.removeEventListener(deliveryChange, notify); };
}

export function useLeadDelivery(project: string | null, effort: string | undefined, chat: ChatState) {
  const b = chat.binding;
  const binding = project && effort && b && (b.kind === "codex" || b.kind === "claude") ?
    { project, effort, block: b.block, kind: b.kind, session: b.session } as LeadBinding : null;
  const slot = binding && deliverySlot(binding);
  const raw = useSyncExternalStore(subscribeDelivery, () => {
    try { return slot ? localStorage.getItem(slot) : null; } catch { return null; }
  });
  const pending: LeadDelivery | null = useMemo(() => raw ? JSON.parse(raw) : null, [raw]);
  useEffect(() => {
    if (pending && chat.messages && deliveryRecorded(pending, { ...chat, messages: chat.messages })) {
      finishDelivery(localStorage, pending, "clear");
      deliveryChanged();
    }
  }, [pending, chat]);
  return pending;
}

export async function clearLeadDelivery(p: LeadDelivery) {
  await navigator.locks.request(deliverySlot(p.binding), { ifAvailable: true }, lock => {
    if (!lock) return;
    finishDelivery(localStorage, p, "clear");
    deliveryChanged();
  });
}

async function sendLead(binding: LeadBinding, text: string, trace?: OpenTrace) {
  // Reserve durably before native dispatch, including across two windows. A crashed renderer releases the
  // browser lock but leaves the submission for the next window to inspect. Never resend it on mount or refresh.
  await navigator.locks.request(deliverySlot(binding), { ifAvailable: true }, async lock => {
    if (!lock) throw Error("A delivery is already in progress for this conversation.");
    const e = entry(binding.block);
    const chat = e.chat;
    if (!chat?.binding || chat.binding.block !== binding.block || chat.binding.session !== binding.session ||
        chat.binding.kind !== binding.kind) throw Error("The conversation changed. Reconnect before sending.");
    const p: LeadDelivery = { binding, key: crypto.randomUUID(), text, after: chat.total, history: chat.continuity?.history,
      at: Date.now(), state: "checking" };
    beginDelivery(localStorage, p);
    deliveryChanged();
    markSent(binding.block);
    try {
      await api.send(binding.effort, binding.block, text, binding);
    } catch (error) {
      if (error instanceof Error && /Reconnect before sending/i.test(error.message)) {
        finishDelivery(localStorage, p, "clear");
        unmarkSent(binding.block);
        deliveryChanged();
        throw error;
      }
      void entry(binding.block).update();
      throw Error("Delivery is unconfirmed. Your message is saved. Check the conversation before sending again.");
    }
    if (trace && (!e.exchange || e.exchange.trace !== trace || !sameBinding(e.exchange.binding, binding))) {
      const tracking = new FirstExchange(trace, binding, text, chat.total);
      entry(binding.block).exchange = tracking;
      if (binding.kind === "codex" && !text.startsWith("/")) tracking.accepted();
    }
    finishDelivery(localStorage, p, "sent");
    deliveryChanged();
    void entry(binding.block).update();
  });
}
