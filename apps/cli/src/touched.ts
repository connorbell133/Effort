import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { EngineError } from "@effort/client-ts";
import type { withCliEngine } from "./localEngine.ts";
import { privateEffortArgs, runPrivateEngine } from "./shell/privateEngine.ts";
import type { ShellInvocation } from "./shell/run.ts";
import messages from "./touchedMessages.json" with { type: "json" };

type Touch = { files: string[]; block?: string; by?: string; session?: string; tool: string; check: boolean; failed: boolean };
type TouchResult = { status: "use-local" } | { status: "done"; output: string; warnings: string[] };
const patchFile = /^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/;
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

function touchRequest(input: Buffer, check: boolean): Touch | undefined {
  try {
    const hook: unknown = JSON.parse(input.toString("utf8") || "{}");
    if (!record(hook)) return;
    const { REX_BLOCK, REX_EFFORT_BY } = process.env;
    const session = typeof hook.session_id === "string" && hook.session_id ? hook.session_id : undefined;
    if (!REX_BLOCK && !session) return;
    const toolInput = record(hook.tool_input) ? hook.tool_input : {};
    const one = toolInput.file_path ?? toolInput.notebook_path ?? toolInput.path;
    const paths = typeof one === "string" && one ? [one] : [];
    if (!paths.length && hook.tool_name === "apply_patch" && typeof toolInput.command === "string") {
      for (const line of toolInput.command.split("\n")) {
        const path = patchFile.exec(line.trim())?.[1]?.trim();
        if (path && !paths.includes(path)) paths.push(path);
      }
    }
    if (!paths.length) return;
    const cwd = typeof hook.cwd === "string" && hook.cwd ? hook.cwd : process.cwd();
    return { files: paths.map(path => isAbsolute(path) ? path : resolve(cwd, path)), block: REX_BLOCK || undefined,
      by: REX_BLOCK || REX_EFFORT_BY || undefined, session, tool: typeof hook.tool_use_id === "string" ? hook.tool_use_id : "",
      check, failed: hook.hook_event_name === "PostToolUseFailure" };
  } catch {
    // Unparseable hooks keep the existing silent result.
  }
}

function touchResult(value: unknown): TouchResult {
  if (record(value)) {
    if (value.status === "use-local" && Object.keys(value).length === 1) return { status: "use-local" };
    const { output, warnings } = value;
    if (value.status === "done" && Object.keys(value).length === 3 && typeof output === "string" &&
        Array.isArray(warnings) && warnings.every(message => typeof message === "string")) {
      const result = { status: "done", output, warnings } as const;
      if (!output) return result;
      const denial: unknown = JSON.parse(output);
      const hook = record(denial) ? denial.hookSpecificOutput : undefined;
      if (record(hook) && hook.hookEventName === "PreToolUse" && hook.permissionDecision === "deny" &&
          typeof hook.permissionDecisionReason === "string" && hook.permissionDecisionReason.trim()) return result;
    }
  }
  throw Error("Invalid checkout edit response");
}

function editUnconfirmed() {
  const home = process.env.REX_EFFORT_HOME || "~/.rex-effort";
  const directory = home === "~" ? homedir() : home.startsWith("~/") ? join(homedir(), home.slice(2)) : home;
  let message = messages.edit_unconfirmed;
  try {
    const configured = JSON.parse(readFileSync(join(directory, "burst.json"), "utf8"))?.texts?.edit_unconfirmed;
    if (typeof configured === "string" && configured.trim()) message = configured;
  } catch { /* Even a broken local configuration must produce a denial. */ }
  return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: message } };
}

export async function runTouched(shell: ShellInvocation, check: boolean, connect: typeof withCliEngine) {
  let input: Buffer;
  try { input = readFileSync(0); }
  catch { return; }
  const request = touchRequest(input, check);
  if (!request) return;
  const standalone = () => runPrivateEngine(shell, ["touched", ...privateEffortArgs(shell)],
    { ...process.env, REX_EFFORT_DIRECT_ENGINE: "1" }, input);
  if (request.files.length > 1024 || [request.block, request.by, request.session, request.tool, ...request.files].some(
    text => text !== undefined && (text.length > 8192 || text.includes("\0")),
  )) return standalone();

  return shell.withInterruption(async signal => {
    const deadline = AbortSignal.timeout(900);
    const discovery = AbortSignal.any([signal, deadline]);
    let reply: TouchResult;
    try {
      reply = await connect(async client => touchResult(await client.requestEngine("checkout.touched", request, discovery, { timeoutMs: 8000 })),
        { operation: "checkout.touched", startIfNeeded: false, signal: discovery });
    } catch (error) {
      if (signal.aborted) return signal.reason.exitCode;
      if ((deadline.aborted && error === deadline.reason) || (error instanceof EngineError && !error.afterDispatch &&
          ["unsupported_operation", "unavailable_before_dispatch", "cancelled_before_dispatch"].includes(error.code))) return standalone();
      // An ambiguous response can conceal a reservation, so never send the hook twice.
      if (check) shell.write({ kind: "json", value: editUnconfirmed() });
      return;
    }
    if (signal.aborted) return signal.reason.exitCode;
    // This explicit refusal guarantees the host did not handle the edit. The local guard may own the file.
    if (reply.status === "use-local") return standalone();
    for (const warning of reply.warnings) shell.write({ kind: "progress", text: warning });
    if (reply.output) shell.write({ kind: "text", text: reply.output });
  });
}
