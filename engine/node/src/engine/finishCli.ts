import { randomUUID } from "node:crypto";
import type { FinishOperations } from "../shared/finishOperations.ts";
import { callerExecutionContext } from "./callerExecution.ts";
import { loadBurst } from "./burst.ts";
import { type Bag } from "./core.ts";
import { formatPrChecks, formatPrOpen, formatProofPost } from "./finish.ts";
import { runCallerFinishOperation } from "./finishOperations.ts";

type Command = "pr" | "checks" | "proof" | "record" | "recorded" | "record-blocked";
type Operation = keyof FinishOperations;

export async function finishCommand(cfg: Bag, cmd: Command, args: Bag, effortArgument: string, callerOwned = false) {
  const block = process.env.REX_BLOCK || undefined;
  const caller = { effort: cfg.name, block };
  const captured = callerExecutionContext(cfg, effortArgument);
  const execution = callerOwned ? { ...captured, standalone: true } : captured;
  function call<K extends Operation>(op: K, params: FinishOperations[K][0], onWait?: (text: string) => void) {
    return runCallerFinishOperation(cfg, execution, op, params, { onWait });
  }
  const texts = () => loadBurst(cfg).texts.finish_commands;

  if (cmd === "pr") {
    const result = await call("pr.open", { ...caller, draft: args.draft, force: args.force, title: args.title, body: args.body });
    if (!("branch" in result)) throw Error(result.message);
    return console.log(formatPrOpen(result, texts()));
  }
  if (cmd === "proof") {
    const result = await call("proof.post", { ...caller, cwd: execution.cwd, target: args.target, pr: args.pr || undefined });
    if (!("head" in result)) throw Error(result.message);
    return console.log(formatProofPost(result, texts()));
  }
  if (cmd === "checks") {
    const result = await call("pr.checks", { ...caller, ...(args.wait && { wait: true }) }, args.wait ? console.error : undefined);
    if (result.status !== "checked") throw Error(result.message);
    const report = formatPrChecks(result, !!args.json, texts());
    if (report.left) process.exitCode = 1;
    return console.log(report.text);
  }
  const requestId = args.request_id || randomUUID();
  const result = cmd === "record"
    ? await call("recorder.request", { ...caller, pr: args.pr, recorder: args.recorder, requestId })
    : await call("recorder.answer", {
      ...caller, pr: args.pr, requestId, kind: cmd === "recorded" ? "recorded" : "record_blocked",
      text: cmd === "recorded" ? args.url : args.text.join(" "),
    });
  if (!("recorder" in result)) throw Error(result.message + (result.status === "uncertain" ? " Request " + requestId + "." : ""));
  return console.log(result.message);
}
