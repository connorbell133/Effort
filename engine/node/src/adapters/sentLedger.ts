// Who typed a message into a block. A harness records everything typed into it as the person's ("user") turn, so the
// transcript alone cannot tell a person's message from a kickoff, a nudge or another block's `rex-effort send`. Every
// message the engine types into a block is written here first (`sent.jsonl` beside the effort's state.json), and the
// chat reads the sender of a user turn from here (`assignSenders`) instead of guessing from its wording.
//
// A line holds the text's digests, never the text: { at, block, from, digest, head? }. `block` is null for a launch's
// first message, which is written before Rex gives the block its ID. `head` (texts longer than HEAD) also matches a
// transcript line that ends differently, as a harness that appends attachment paths records it.
import { createHash } from "node:crypto";
import { appendFileSync, closeSync, mkdirSync, openSync, readFileSync, readSync, renameSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ChatMessage, MessageSender } from "../shared/effort.ts";

const FILE = "sent.jsonl";
const OLD = "sent.1.jsonl";
const ROTATE = 1 << 20; // about 5,000 lines; the previous file is still read
const HEAD = 160;
/** A transcript line recorded this long before its ledger line is not that send's: the ledger is written first. */
const SKEW_MS = 5_000;

export type SentEntry = { at: string; block: string | null; from: MessageSender; digest: string; head?: string };

const norm = (text: string) => text.replace(/\s+/g, " ").trim();
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

export function sentDigests(text: string): { digest: string; head?: string } {
  const flat = norm(text);
  return { digest: sha(flat), ...(flat.length > HEAD && { head: sha(flat.slice(0, HEAD)) }) };
}

/**
 * Write the sender of `text` before it is typed into `block` (null: a launch's block, not created yet). Throws only
 * when the effort's state directory cannot be written; a caller that must still deliver catches it.
 */
export function recordSent(effortDir: string, block: string | null, text: string, from: MessageSender, at = new Date()) {
  const path = join(effortDir, FILE);
  const line = JSON.stringify({ at: at.toISOString(), block, from, ...sentDigests(text) }) + "\n";
  mkdirSync(effortDir, { recursive: true });
  const size = statSync(path, { throwIfNoEntry: false })?.size ?? 0;
  if (size >= ROTATE) {
    // Two writers may both see a full file: the second rename finds none, and both lines land in the new file.
    try { renameSync(path, join(effortDir, OLD)); } catch { /* another writer rotated it */ }
  } else if (size > 0) {
    // A torn last line (a crash mid-write) must not swallow this one.
    const fd = openSync(path, "r");
    try {
      const last = Buffer.alloc(1);
      if (readSync(fd, last, 0, 1, size - 1) === 1 && last[0] !== 0x0a) appendFileSync(path, "\n", { mode: 0o600 });
    } finally {
      closeSync(fd);
    }
  }
  // One short line in one O_APPEND write: concurrent writers never interleave inside it.
  appendFileSync(path, line, { mode: 0o600 });
}

/** recordSent for an effort's state.json path, never failing the delivery it describes. */
export function recordSentFor(state: string | undefined, block: string | null, text: string, from: MessageSender) {
  if (!state) return;
  try {
    recordSent(dirname(state), block, text, from);
  } catch (error) {
    console.warn("rex-effort: could not record who sent a message:", String(error));
  }
}

function validSender(v: unknown): v is MessageSender {
  if (!v || typeof v !== "object") return false;
  const s = v as Record<string, unknown>;
  if (s.kind === "effort") return typeof s.purpose === "string";
  return s.kind === "block" && typeof s.block === "string" && typeof s.effort === "string";
}

function parse(text: string, out: SentEntry[]) {
  for (const line of text.split("\n")) {
    if (!line) continue;
    try {
      const e = JSON.parse(line);
      if (typeof e?.at === "string" && typeof e.digest === "string" && (e.block === null || typeof e.block === "string")
        && validSender(e.from)) out.push(e);
    } catch { /* torn line */ }
  }
}

export type SentLedger = { byDigest: Map<string, SentEntry[]>; byHead: Map<string, SentEntry[]> };
const cache = new Map<string, { stamp: string; ledger: SentLedger }>();

/** The effort's ledger, oldest first, read again only when either file changed. */
export function readSent(effortDir: string): SentLedger {
  const files = [OLD, FILE].map(name => join(effortDir, name));
  const stamp = files.map(path => {
    const s = statSync(path, { throwIfNoEntry: false });
    return s ? `${s.size}:${s.mtimeMs}:${s.ino}` : "-";
  }).join("/");
  const hit = cache.get(effortDir);
  if (hit?.stamp === stamp) return hit.ledger;
  const entries: SentEntry[] = [];
  for (const path of files) {
    try {
      parse(readFileSync(path, "utf8"), entries);
    } catch (error) {
      // An unreadable ledger leaves its messages shown as the person's; the chat still reads.
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn("rex-effort: could not read " + path + ":", String(error));
    }
  }
  const ledger: SentLedger = { byDigest: new Map(), byHead: new Map() };
  const add = (map: Map<string, SentEntry[]>, key: string, e: SentEntry) => {
    const list = map.get(key);
    if (list) list.push(e);
    else map.set(key, [e]);
  };
  for (const e of entries) {
    add(ledger.byDigest, e.digest, e);
    if (e.head) add(ledger.byHead, e.head, e);
  }
  cache.set(effortDir, { stamp, ledger });
  return ledger;
}

const digests = new WeakMap<ChatMessage, { digest: string; head?: string }>();
const digestsOf = (m: ChatMessage) => {
  let d = digests.get(m);
  if (!d) digests.set(m, (d = sentDigests(m.text)));
  return d;
};

/**
 * The senders of the user turns in a chat whose blocks are `chain` (the block and the blocks it ran in before), its
 * turns in order. Each send names one turn: the first one with its text recorded at or after it (SKEW_MS) that no
 * earlier send claimed, so a person who later types the same words as a send is still the person. A turn with no
 * sender is the person's.
 */
export function assignSenders(rows: readonly ChatMessage[], ledger: SentLedger, chain: ReadonlySet<string>): Map<ChatMessage, MessageSender> {
  const out = new Map<ChatMessage, MessageSender>();
  if (!ledger.byDigest.size) return out;
  const claimed = new Set<SentEntry>();
  const fits = (e: SentEntry, at: number) => !claimed.has(e) && (e.block === null || chain.has(e.block))
    && (Number.isNaN(at) || at >= Date.parse(e.at) - SKEW_MS);
  for (const m of rows) {
    if (m.role !== "user") continue;
    const { digest, head } = digestsOf(m);
    const at = m.at ? Date.parse(m.at) : NaN;
    // The earliest unclaimed send: sends of one text claim its turns in order.
    const e = ledger.byDigest.get(digest)?.find(e => fits(e, at))
      ?? (head ? ledger.byHead.get(head)?.find(e => fits(e, at)) : undefined);
    if (!e) continue;
    claimed.add(e);
    out.set(m, e.from);
  }
  return out;
}
