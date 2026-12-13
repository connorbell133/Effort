import { ProjectLeadError } from "./projectLeadError.ts";
import { execFile } from "node:child_process";
import { lstatSync } from "node:fs";
import { homedir } from "node:os";
import { promisify } from "node:util";
import { connect, daemonSocket, type Conn } from "../adapters/harness/appserver.ts";
import type { Bag } from "./core.ts";
import { editHooks, harness, modelOf, splitArgs } from "./burst.ts";

async function openDaemon(h: Bag, cwd: string, start: boolean): Promise<Conn> {
  const socket = daemonSocket(homedir());
  let c = await connect(socket, 5000);
  if (!c && start && !lstatSync(socket, { throwIfNoEntry: false })) {
    const resume = splitArgs(h.resume || "");
    const verb = resume.indexOf("resume");
    if (verb > 0) {
      try {
        await promisify(execFile)(resume[0]!, [...resume.slice(1, verb), "app-server", "daemon", "start"], { cwd, timeout: 30_000 });
      } catch {
        // execFile errors can contain private wrapper arguments.
        throw Error("run your configured Codex CLI with `app-server daemon start`, then retry");
      }
      c = await connect(socket, 5000);
    }
  }
  if (!c) throw Error("start the configured Codex daemon and retry");
  return c;
}

async function checkAccount(c: Conn, agent: string) {
  // Third-party providers can start a thread without an OpenAI account.
  const auth = await c.request("account/read", { refreshToken: false });
  if (auth.requiresOpenaiAuth === true && !auth.account)
    throw new ProjectLeadError("harness_sign_in", "Run codex login, then open the project again.", { agent });
}

export async function checkExistingCodex(h: Bag, cwd: string, agent: string) {
  let c: Conn | undefined;
  try {
    c = await openDaemon(h, cwd, true);
    await checkAccount(c, agent);
  } catch (error) {
    if (error instanceof ProjectLeadError) throw error;
    throw new ProjectLeadError("codex_daemon", "Could not connect to the saved Codex lead: " + (error as Error).message, { agent });
  } finally {
    c?.close();
  }
}

export async function serverStart(
  conf: Bag,
  p: Bag,
  fallback: string,
  cwd: string,
  first: string,
  argv: string[],
  projectLead = false,
  recordThread?: (thread: Bag) => void,
  deferTurn = false,
): Promise<[Bag | null, string[], FirstTurn | null]> {
  const h = harness(conf, p, fallback);
  let c: Conn | null = null;
  try {
    if (!h.thread || !h.resume) throw Error("the configured harness needs thread and resume settings");
    c = await openDaemon(h, cwd, projectLead);
    if (projectLead) await checkAccount(c, p.agent);
    const params: Bag = { ...h.thread, cwd };
    const model = modelOf(conf, p, fallback)[0];
    if (model) params.model = model;
    if (p.effort) params.config = { ...params.config, model_reasoning_effort: p.effort };
    // The daemon runs the thread, so the edit hooks go in the thread's config, not on the `codex resume` line (a `-c`
    // there would take the TUI out of the daemon).
    const hooks = editHooks(h);
    if (hooks) params.config = { ...params.config, hooks };
    const { thread } = await c.request("thread/start", params);
    if (!thread?.id || (projectLead && !thread.path)) throw Error("the daemon did not return a persistent thread and transcript");
    const session = { session_id: thread.id, transcript_path: thread.path ?? null };
    recordThread?.(session);
    const resume = splitArgs(h.resume).map((t) => t.replaceAll("{thread}", () => thread.id));
    const input = { threadId: thread.id, input: [{ type: "text", text: first, text_elements: [] }] };
    if (deferTurn) {
      // The caller starts the turn once the thread's block is known (the checkout guard identifies its edits by
      // it). This connection keeps the thread loaded until then.
      const held = c;
      c = null;
      return [session, resume, {
        start: async () => {
          try {
            await held.request("turn/start", input);
          } finally {
            held.close();
          }
        },
        drop: () => held.close(),
      }];
    }
    await c.request("turn/start", input);
    return [session, resume, null];
  } catch (error) {
    if (error instanceof ProjectLeadError) throw error;
    if (projectLead) throw new ProjectLeadError("codex_daemon", "Codex project lead was not created: " + (error as Error).message, { agent: p.agent });
    return [null, argv, null];
  } finally {
    c?.close();
  }
}
/** A Codex thread's first turn, held back by `serverStart(..., deferTurn)`: start it, or let the thread go. */
export type FirstTurn = { start: () => Promise<void>; drop: () => void };
/** What a Codex block's supervisor holds (`holdThread`): its thread with rex-effort's edit hooks; null without them. */
export function threadHold(h: Bag, thread: string): Bag | null {
  const hooks = editHooks(h);
  return hooks && { thread, config: { hooks } };
}
export async function interruptThread(threadId: string, requireReceipt = false) {
  const c = await connect(daemonSocket(homedir()), 5000);
  if (!c) {
    if (requireReceipt) throw new ProjectLeadError("codex_daemon", "Reconnect the Codex daemon to check the previous launch before retrying.", { agent: "codex" });
    return;
  }
  try {
    const { thread } = await c.request("thread/read", { threadId, includeTurns: true });
    if (requireReceipt && !Array.isArray(thread?.turns)) throw Error("Missing thread history");
    const turn = thread?.turns?.findLast((t: Bag) => t.status === "inProgress");
    if (turn) await c.request("turn/interrupt", { threadId, turnId: turn.id });
  } catch {
    if (requireReceipt) throw new ProjectLeadError("codex_daemon", "Could not verify the previous Codex launch. Check its daemon and retry.", { agent: "codex" });
  } finally {
    c.close();
  }
}
