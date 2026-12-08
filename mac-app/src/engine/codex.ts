import { homedir } from "node:os";
import { connect, daemonSocket } from "../main/harness/appserver.ts";
import type { Bag } from "./core.ts";
import { harness, modelOf, splitArgs } from "./burst.ts";

export async function serverStart(
  conf: Bag,
  p: Bag,
  fallback: string,
  cwd: string,
  first: string,
  argv: string[],
): Promise<[Bag | null, string[]]> {
  const h = harness(conf, p, fallback);
  if (!h.thread || !h.resume) return [null, argv];
  const c = await connect(daemonSocket(homedir()), 5000);
  if (!c) return [null, argv];
  try {
    const params: Bag = { ...h.thread, cwd };
    const model = modelOf(conf, p, fallback)[0];
    if (model) params.model = model;
    if (p.effort) params.config = { ...params.config, model_reasoning_effort: p.effort };
    const { thread } = await c.request("thread/start", params);
    if (!thread?.id) return [null, argv];
    await c.request("turn/start", { threadId: thread.id, input: [{ type: "text", text: first, text_elements: [] }] });
    return [
      { session_id: thread.id, transcript_path: thread.path ?? null },
      splitArgs(h.resume).map((t) => t.replaceAll("{thread}", () => thread.id)),
    ];
  } catch {
    return [null, argv];
  } finally {
    c.close();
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
