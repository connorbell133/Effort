import { FINISH_OPERATION_TIMEOUT_MS, PR_OPEN_TIMEOUT_MS, type FinishOperations } from "../shared/finishOperations.ts";
import { loadBurst } from "./burst.ts";
import { type Bag } from "./core.ts";
import { formatPrChecks, formatPrOpen, formatProofPost } from "./finish.ts";
import { runFinishOperation } from "./finishOperations.ts";
import { requestLocalOperation } from "./operationClient.ts";

type Command = "pr" | "checks" | "proof" | "record" | "recorded" | "record-blocked";
type Operation = keyof FinishOperations;

export async function finishCommand(cfg: Bag, cmd: Command, args: Bag) {
  const block = process.env.REX_BLOCK || undefined;
  const caller = { effort: cfg.name, block };
  // Credential overrides and hooks need the invoking process's environment. The daemon uses its own Git and
  // GitHub configuration. The private protocol carries the caller's block and checkout, never credentials.
  const useCallerEnvironment = Object.keys(process.env).some(key => /^(?:GH_|GITHUB_|GIT_|SSH_|XDG_CONFIG_HOME$)/.test(key));
  const validCaller = !block || /^block:[\w-]{1,64}$/.test(block);
  async function call<K extends Operation>(op: K, params: FinishOperations[K][0]): Promise<FinishOperations[K][1]> {
    if (!useCallerEnvironment && validCaller) {
      const response = await requestLocalOperation(cfg, op, params, undefined, {
        timeoutMs: op === "pr.open" ? PR_OPEN_TIMEOUT_MS : FINISH_OPERATION_TIMEOUT_MS,
      });
      if (response) return response.result;
    }
    return runFinishOperation(cfg, op, params);
  }
  const texts = () => loadBurst(cfg).texts.finish_commands;

  if (cmd === "pr") {
    const result = await call("pr.open", { ...caller, draft: args.draft, force: args.force, title: args.title, body: args.body });
    if (!("branch" in result)) throw Error(result.message);
    return console.log(formatPrOpen(result, texts()));
  }
  if (cmd === "proof") {
    const result = await call("proof.post", { ...caller, cwd: process.cwd(), target: args.target, pr: args.pr || undefined });
    if (!("head" in result)) throw Error(result.message);
    return console.log(formatProofPost(result, texts()));
  }
  if (cmd === "checks") {
    // A waiting CLI reports the current CI state as it polls. Run the shared operation with its local progress callback.
    const result = args.wait
      ? await runFinishOperation(cfg, "pr.checks", { ...caller, wait: true }, { onWait: console.error })
      : await call("pr.checks", caller);
    if (result.status !== "checked") throw Error(result.message);
    const report = formatPrChecks(result, !!args.json, texts());
    if (report.left) process.exitCode = 1;
    return console.log(report.text);
  }
  const result = cmd === "record"
    ? await call("recorder.request", { ...caller, pr: args.pr, recorder: args.recorder })
    : await call("recorder.answer", {
      ...caller, pr: args.pr, kind: cmd === "recorded" ? "recorded" : "record_blocked",
      text: cmd === "recorded" ? args.url : args.text.join(" "),
    });
  if (!("recorder" in result)) throw Error(result.message);
  return console.log(result.message);
}
