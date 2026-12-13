// A chat as the renderer holds it: a window of the transcript (its tail, plus earlier pages scrolled back to), kept up
// to date by slices that carry only what changed, and the messages sent from here that the transcript has not recorded.
import type { ChatMessage, TranscriptContinuity, TranscriptSlice } from "../../../../../engine/node/src/shared/effort";

export interface Chat {
  binding?: TranscriptSlice["binding"];
  log: string;
  rev: number;
  continuity?: TranscriptContinuity;
  total: number;
  start: number; // index of messages[0] in the transcript
  messages: ChatMessage[];
}

/**
 * A slice applied to what is held (earlier: the answer to a `before` query). Messages that did not change keep their objects, so rows built from them stay equal
 * and their memoized views skip. A slice of another read (or nothing held) replaces it all.
 */
export function applySlice(held: Chat | null, s: TranscriptSlice, earlier = false): Chat {
  const identity = { ...(s.binding && { binding: s.binding }), log: s.log, rev: s.rev, total: s.total, ...(s.continuity && { continuity: s.continuity }) };
  if (held && s.restored) {
    const messages = s.messages.map((message, i) => {
      const old = held.messages[s.start + i - held.start];
      return old && JSON.stringify(old) === JSON.stringify(message) ? old : message;
    });
    return { ...identity, start: s.start, messages };
  }
  if (!held || held.log !== s.log) return { ...identity, start: s.start, messages: s.messages };
  const end = held.start + held.messages.length;
  if (earlier) {
    // a page before what is held; its rev is not ours to take (it carries no changes)
    if (s.start + s.messages.length !== held.start) return held;
    return { ...held, start: s.start, messages: [...s.messages, ...held.messages] };
  }
  let messages = held.messages;
  for (const [i, m] of s.changed) {
    if (i < held.start || i >= end) continue;
    if (messages === held.messages) messages = [...messages];
    messages[i - held.start] = m;
  }
  if (s.messages.length || s.start < end) messages = [...messages.slice(0, Math.max(0, s.start - held.start)), ...s.messages];
  return { ...identity, start: held.start, messages };
}

/** What stays of a chat that was left: its tail, so coming back shows it at once and mounts no more than a first open. */
export function tailOf(c: Chat, keep: number): Chat {
  return c.messages.length <= keep ? c : { ...c, start: c.start + c.messages.length - keep, messages: c.messages.slice(-keep) };
}

export interface PendingSend {
  key: string;
  text: string;
  /** The transcript's message count when it was sent: its own line comes after. */
  after: number;
  at: number; // Date.now() when sent
  state: "sending" | "sent" | "failed" | "checking";
  error?: string;
  binding?: import("../../../../../engine/node/src/shared/projectOpen").LeadBinding;
}

const norm = (s: string) => s.replace(/\s+/g, " ").trim();
/** The transcript's line for a sent text: the same text, or (attachments, a long paste) one that starts the same. */
const same = (sent: string, line: string) => {
  const a = norm(sent);
  const b = norm(line);
  return a === b || (a.length > 40 && b.startsWith(a.slice(0, 40)));
};

/**
 * The sends the transcript has not recorded yet, in the order they were sent. Each is matched, in order, to the first
 * user message after its `after` and after the previous one's match, so two equal texts sent in a row take two lines.
 */
export function unrecorded(pending: ReadonlyArray<PendingSend>, chat: Pick<Chat, "start" | "messages" | "binding"> | null): PendingSend[] {
  if (!pending.length) return [];
  const out: PendingSend[] = [];
  let from = 0; // absolute index the next match may start at
  for (const p of pending) {
    let hit = -1;
    const matchesBinding = !p.binding || (chat?.binding?.block === p.binding.block &&
      chat.binding.kind === p.binding.kind && chat.binding.session === p.binding.session);
    if (chat && matchesBinding && (p.state !== "failed" || p.binding)) {
      for (let i = Math.max(from, p.after, chat.start); i < chat.start + chat.messages.length; i++) {
        const m = chat.messages[i - chat.start]!;
        if (m.role === "user" && (p.binding ? p.text === m.text : same(p.text, m.text))) {
          hit = i;
          break;
        }
      }
    }
    if (hit < 0) out.push(p);
    else from = hit + 1;
  }
  return out;
}
