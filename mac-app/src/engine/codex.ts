import { ProjectLeadError } from "./projectLeadError.ts";
import { execFile } from "node:child_process";
import { lstatSync } from "node:fs";
import { homedir } from "node:os";
import { promisify } from "node:util";
import { connect, daemonSocket, type Conn } from "../main/harness/appserver.ts";
import type { Bag } from "./core.ts";
import { harness, modelOf, splitArgs } from "./burst.ts";

export async function serverStart(
  conf: Bag,
  p: Bag,
  fallback: string,
  cwd: string,
  first: string,
  argv: string[],
  projectLead = false,
): Promise<[Bag | null, string[]]> {
  const h = harness(conf, p, fallback);
  let c: Conn | null = null;
  try {
    if (!h.thread || !h.resume) throw Error("the configured harness needs thread and resume settings");
    const socket = daemonSocket(homedir());
    c = await connect(socket, 5000);
    if (!c && projectLead && !lstatSync(socket, { throwIfNoEntry: false })) {
      // Keep the configured CLI (including its wrapper or absolute path). Custom
      // resume commands with a different interface can still use a running daemon.
      const resume = splitArgs(h.resume);
      const verb = resume.indexOf("resume");
      if (verb > 0) {
        try {
          await promisify(execFile)(resume[0]!, [...resume.slice(1, verb), "app-server", "daemon", "start"], {
            cwd, timeout: 30_000,
          });
        } catch {
          // execFile errors contain the entire configured command, including any wrapper arguments.
          throw Error("run your configured Codex CLI with `app-server daemon start`, then retry");
        }
        c = await connect(socket, 5000);
      }
    }
    if (!c) throw Error("start the configured Codex daemon and retry");
    if (projectLead) {
      // Third-party providers can start a thread without an OpenAI account.
      const auth = await c.request("account/read", { refreshToken: false });
      if (auth.requiresOpenaiAuth === true && !auth.account)
        throw new ProjectLeadError("harness_sign_in", "Run codex login, then open the project again.", { agent: p.agent });
    }
    const params: Bag = { ...h.thread, cwd };
    const model = modelOf(conf, p, fallback)[0];
    if (model) params.model = model;
    if (p.effort) params.config = { ...params.config, model_reasoning_effort: p.effort };
    const { thread } = await c.request("thread/start", params);
    if (!thread?.id || (projectLead && !thread.path)) throw Error("the daemon did not return a persistent thread and transcript");
    await c.request("turn/start", { threadId: thread.id, input: [{ type: "text", text: first, text_elements: [] }] });
    return [
      { session_id: thread.id, transcript_path: thread.path ?? null },
      splitArgs(h.resume).map((t) => t.replaceAll("{thread}", () => thread.id)),
    ];
  } catch (error) {
    if (error instanceof ProjectLeadError) throw error;
    if (projectLead) throw new ProjectLeadError("codex_daemon", "Codex project lead was not created: " + (error as Error).message, { agent: p.agent });
    return [null, argv];
  } finally {
    c?.close();
  }
}
export async function interruptThread(threadId: string) {
  const c = await connect(daemonSocket(homedir()), 5000);
  if (!c) return;
  try {
    const { thread } = await c.request("thread/read", { threadId, includeTurns: true });
    const turn = thread?.turns?.findLast((t: Bag) => t.status === "inProgress");
    if (turn) await c.request("turn/interrupt", { threadId, turnId: turn.id });
  } catch {
    /* A completed or unloaded turn needs no interrupt. */
  } finally {
    c.close();
  }
}
