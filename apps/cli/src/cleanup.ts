import { randomUUID } from "node:crypto";
import type { Client, EngineOperation, UpkeepRequest } from "@effort/client-ts";
import type { ShellInvocation } from "./shell/run.ts";

export const usesCleanup = (command: string) => ["archive", "archived", "close", "reopen", "retire", "sweep"].includes(command);

type Options = Record<string, unknown>;
type ClientOperations = Pick<Client, "requestEngine">;
const CLEANUP_TIMEOUT_MS = 152_000;

function mutationUnclear(error: unknown) {
  return error instanceof Error && "code" in error && ["disconnected_after_dispatch", "timeout_after_dispatch"].includes(String(error.code));
}

export async function runCleanup(
  shell: ShellInvocation, options: Options, client: ClientOperations, effort: string,
  waitFor: (operation: EngineOperation) => Promise<void>, actor?: string,
): Promise<number | void> {
  const { command, write } = shell;
  const text = (text: string) => write({ kind: "text", text });
  const json = (value: unknown) => write({ kind: "json", value });
  if (command === "archived") {
    await waitFor("archived");
    const rows = await client.requestEngine("archived", { effort });
    if (options.json) return json(rows);
    if (!rows.length) return text("nothing archived");
    for (const row of rows)
      text(`${row.closed_at.slice(0, 16)} ${row.name.padEnd(22)} ${row.role.padEnd(12)} ${row.transcript || row.screen || "-"}`);
    return;
  }
  if (command === "reopen") {
    const target = String(options.agent);
    const requestId = randomUUID();
    const selected = /^block:[\w-]{1,64}$/.test(target) ? { block: target } : { target };
    try {
      const result = await shell.withInterruption(async signal => {
        await waitFor("terminal.reopen");
        return client.requestEngine("terminal.reopen", { effort, ...selected, requestId }, signal, { timeoutMs: 125_000 });
      });
      if (result.status !== "done") throw Error(result.message + " Request " + requestId + ".");
      return options.json ? json(result.value)
        : text(result.value.reopened ? `reopened ${target} in ${result.value.block}` : `${target} is still open in ${result.value.block}`);
    } catch (error) {
      if (mutationUnclear(error)) throw Error("The host did not confirm whether the agent reopened. Check the original effort before trying again. Request " + requestId + ".");
      throw error;
    }
  }

  if (command !== "archive" && command !== "close" && command !== "retire" && command !== "sweep")
    throw Error("Unknown cleanup command " + command);
  const action = command === "archive" ? "close" : command;
  const block = typeof options.block === "string" ? options.block : undefined;
  const skip = Array.isArray(options.skip) ? options.skip as string[] : undefined;
  const previewOnly = !options.yes && !(action === "retire" && block);
  const params: UpkeepRequest = { effort, action, block, skip };
  return shell.withInterruption(async signal => {
    await waitFor("upkeep.preview");
    const preview = await client.requestEngine("upkeep.preview", params, signal, { timeoutMs: CLEANUP_TIMEOUT_MS });
    if (previewOnly) {
      if (options.json) return json(preview.lines);
      const hint = action === "close" || (action === "sweep" && preview.lines.length > 0)
        ? [`rex-effort ${action === "close" ? "archive" : action} --yes does it`] : [];
      return text([...preview.lines, ...hint].join("\n") || "nothing to " + action);
    }

    const expected = preview.resources.map(({ id, fingerprint }) => ({ id, fingerprint }));
    try {
      await waitFor("upkeep.apply");
      const result = await client.requestEngine("upkeep.apply", { ...params, expected, actor }, signal, { timeoutMs: CLEANUP_TIMEOUT_MS });
      if (options.json) json(result.lines);
      else text(result.lines.join("\n") || "nothing to " + action);
      if (result.resources.some(item => item.status === "failed")) return 1;
    } catch (error) {
      if (mutationUnclear(error)) throw Error("The host did not confirm cleanup. Preview the effort again before making another change.");
      throw error;
    }
  });
}
