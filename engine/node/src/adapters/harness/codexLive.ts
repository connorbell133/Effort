// A Codex block's second channel: its thread in Codex's app-server daemon, when the block's TUI is the daemon's client
// (a burst started on a thread it made: effort.server_start). The rollout file stays the chat's only history; this adds
// a send that does not type into the terminal, the model list and the thread's model and effort now.
// Only ever a thread recorded for a block of one of the human's efforts (its session record's session_id): the caller
// passes the record, never a thread id from outside. Anything the daemon does not answer as expected: null, and the
// caller falls back to the file and typing.
import type { Approval, BlockLive, BlockModels, Channel, HarnessModel } from "../../shared/effort.ts";
import { type Conn, type Message, connect, daemonSocket, RequestRejected } from "./appserver.ts";

const APPROVALS = { "item/commandExecution/requestApproval": "command", "item/fileChange/requestApproval": "file" } as const;
const DECISIONS = ["accept", "acceptForSession", "decline"] as const;

type Live = {
  ready: Promise<boolean>;
  connection: Conn;
  approvals: Map<number | string, Approval>;
  text: { item: string; text: string } | null;
  files: Map<string, string[]>;
};
/** A thread id as Codex makes them (a UUID): anything else is never sent. */
const THREAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

type Thread = { model: string | null; reasoningEffort: string | null; status: { type: string } };

/** What a block's chat can do over the daemon now: everything, or (null thread / not held) nothing. */
export const SERVER: Channel = { send: "server", steer: true, approvals: true, live: true };
export const TYPED: Channel = { send: "typed", steer: false, approvals: false, live: false };

export function createCodexLive(connecting: (path: string) => Promise<Conn | null> = connect) {
  /** The connection, shared by every block; made on first use, dropped when it closes so the next use connects again. */
  let conn: Promise<Conn | null> | null = null;

  function link(home: string): Promise<Conn | null> {
    conn ??= connecting(daemonSocket(home)).then((c) => {
      if (!c) conn = null; // not there now: ask again next time
      else {
        c.on(heard);
        void c.closed.then(() => {
          conn = null;
          const was = [...watched.keys()];
          watched.clear(); // a new connection subscribes again; what was asked is gone with this one
          for (const t of was) onLive(t);
        });
      }
      return c;
    });
    return conn;
  }

  // --- what a watched thread asks or writes now: its approval questions and the text of its message as it streams ---
  // Live state only, as the daemon says it: a question goes when it is answered (here, in the terminal or elsewhere),
  // the text when its message completes (the rollout then has it). Nothing here is history.

  /** Threads the app subscribed to on this connection (thread/resume), with what they ask now. */
  const watched = new Map<string, Live>();
  let onLive: (threadId: string) => void = () => {};
  /** Called with a watched thread's id whenever what it asks or writes changes. */
  const onChange = (f: (threadId: string) => void) => void (onLive = f);

  function heard(m: Message) {
    const t = typeof m.params?.threadId === "string" ? watched.get(m.params.threadId) : undefined;
    if (!t || !m.method) return; // a thread the app did not subscribe to: never ours to read or answer
    const p = m.params;
    const kind = APPROVALS[m.method as keyof typeof APPROVALS];
    if (kind && m.id !== undefined) {
      t.approvals.set(m.id, {
        id: m.id,
        kind,
        command: typeof p.command === "string" ? p.command : null,
        cwd: typeof p.cwd === "string" ? p.cwd : null,
        reason: typeof p.reason === "string" ? p.reason : null,
        files: kind === "file" ? (t.files.get(p.itemId) ?? []) : [],
        at: typeof p.startedAtMs === "number" ? new Date(p.startedAtMs).toISOString() : null,
      });
    } else if (m.method === "serverRequest/resolved") {
      if (!t.approvals.delete(p.requestId)) return;
    } else if (m.method === "item/agentMessage/delta" && typeof p.delta === "string") {
      const was = t.text && t.text.item === p.itemId ? t.text.text : "";
      t.text = { item: p.itemId, text: was + p.delta };
    } else if (m.method === "item/started" && p.item?.type === "fileChange") {
      t.files.set(p.item.id, (p.item.changes ?? []).map((c: any) => String(c?.path ?? "")).filter(Boolean));
      return;
    } else if (m.method === "item/completed" || m.method === "turn/completed") {
      if (m.method === "item/completed") t.files.delete(p.item?.id);
      if (!t.text || (m.method === "item/completed" && p.item?.id !== t.text.item)) return;
      t.text = null;
    } else return;
    onLive(p.threadId);
  }

  /**
   * Subscribes to a block's thread, when the daemon holds it, so its approval questions and streamed text reach the app.
   * Once per connection; a thread not loaded is never loaded by this (thread/resume only runs on one that is).
   */
  async function watch(home: string, threadId: string): Promise<boolean> {
    const current = watched.get(threadId);
    if (current) return current.ready;
    const held = await loaded(home, threadId);
    if (!held) return false;
    const concurrent = watched.get(threadId);
    if (concurrent) return concurrent.ready;
    const ready = Promise.resolve()
      .then(() => held.c.request("thread/resume", { threadId, excludeTurns: true }))
      .then(() => true, () => {
        if (watched.get(threadId)?.connection === held.c) watched.delete(threadId);
        return false;
      });
    watched.set(threadId, { connection: held.c, ready, approvals: new Map(), text: null, files: new Map() });
    return ready;
  }

  /** What a watched thread asks and writes now; nothing for any other. */
  function liveOf(threadId: string): BlockLive {
    const t = watched.get(threadId);
    return { approvals: t ? [...t.approvals.values()] : [], text: t?.text?.text ?? null };
  }

  /** Answers one of a watched thread's open approval questions; false when it is not one (answered already, or not its). */
  async function approve(_home: string, threadId: string, id: number | string, decision: string): Promise<boolean> {
    const t = watched.get(threadId);
    if (!t?.approvals.has(id) || !(DECISIONS as readonly string[]).includes(decision)) return false;
    t.connection.respond(id, { decision });
    return true;
  }

  /** The thread as the daemon reports it, including an explicit notLoaded status. */
  async function readThread(home: string, threadId: string): Promise<{ c: Conn; thread: Thread } | null> {
    if (!THREAD_ID.test(threadId)) return null;
    const c = await link(home);
    if (!c) return null;
    try {
      const { thread } = await c.request<{ thread: Thread }>("thread/read", { threadId });
      return thread?.status?.type ? { c, thread } : null;
    } catch {
      return null;
    }
  }

  async function loaded(home: string, threadId: string) {
    const read = await readThread(home, threadId);
    return read && read.thread.status.type !== "notLoaded" ? read : null;
  }

  /**
   * Sends a message as the human's next turn: starts one, or steers the one running (turn/start on a working thread adds
   * to its turn). false: not sent, type it. Throws when it may have been sent (no answer in time, the daemon went away),
   * so a fallback never types it a second time.
   */
  async function send(home: string, threadId: string, text: string): Promise<boolean> {
    const held = await loaded(home, threadId);
    if (!held) return false;
    try {
      await held.c.request("turn/start", { threadId, input: [{ type: "text", text, text_elements: [] }] }, 10_000);
      return true;
    } catch (e) {
      if (e instanceof RequestRejected) return false;
      throw new Error(`Codex may not have got this message: ${e}`);
    }
  }

  type ListedModel = { id: string; model: string; displayName: string; description: string; hidden: boolean; supportedReasoningEfforts: { reasoningEffort: string }[] };

  /** The picker from the daemon: its model list (model/list), and the thread's model and effort now. null: not held. */
  async function models(home: string, threadId: string): Promise<Pick<BlockModels, "models" | "efforts" | "current"> | null> {
    const held = await loaded(home, threadId);
    if (!held) return null;
    try {
      const { data } = await held.c.request<{ data: ListedModel[] }>("model/list", { includeHidden: false });
      const listed = (data ?? []).filter((m) => !m.hidden && typeof m.model === "string");
      const list: HarnessModel[] = listed.map((m) => ({ id: m.model, label: String(m.displayName ?? m.model), description: String(m.description ?? "") }));
      const model = held.thread.model;
      const efforts = (listed.find((m) => m.model === model)?.supportedReasoningEfforts ?? []).map((e) => e.reasoningEffort);
      return { models: list, efforts, current: { model, effort: held.thread.reasoningEffort, fast: null } };
    } catch {
      return null;
    }
  }

  async function readiness(home: string, session: string) {
    const read = await readThread(home, session);
    if (!read) return "unavailable";
    if (read.thread.status.type === "notLoaded") return "notLoaded";
    const account = await read.c.request<{ requiresOpenaiAuth?: boolean; account?: unknown }>("account/read", { refreshToken: false });
    return account.requiresOpenaiAuth !== true || !!account.account ? "ready" : "unavailable";
  }
  return { send, watch, liveOf, approve, onChange, models, readiness };
}
