import type { Client, SettingRow } from "@effort/client-ts";
import type { Output, ShellInvocation } from "./shell/run.ts";

type Selection = Pick<ShellInvocation, "command" | "effort">;
type Options = Record<string, unknown>;
type SettingsFormat = { json: boolean; filter?: string; problems: boolean };
type ConfigurationRead =
  | { op: "settings.global"; params: Record<string, never>; format: SettingsFormat }
  | { op: "settings"; params: { effort: string }; format: SettingsFormat }
  | { op: "profiles"; params: { effort: string } }
  | { op: "prompt.read"; params: { effort: string; name: string }; json: boolean };

export const isConfigurationRead = (command: string) => ["settings", "profiles", "prompt"].includes(command);

export function configurationRead(
  { command, effort }: Selection, options: Options, env: NodeJS.ProcessEnv = process.env,
): ConfigurationRead | undefined {
  if (env.REX_EFFORT_DIRECT_ENGINE === "1") return;
  const named = /^[^/\\\-\0][^/\\\0]*$/.test(effort) && !effort.endsWith(".json") && !/^(?:session|block):/.test(effort);

  if (command === "settings") {
    const format = { json: !!options.json, problems: !!options.problems,
      filter: typeof options.filter === "string" ? options.filter : undefined };
    if (options.glob || (!effort && !env.REX_BLOCK && !env.REX_SESSION)) return { op: "settings.global", params: {}, format };
    if (named) return { op: "settings", params: { effort }, format };
    return;
  }

  if (!named) return;
  if (command === "profiles" && options.json) return { op: "profiles", params: { effort } };
  if (command === "prompt" && options.text === undefined && !options.unset && typeof options.name === "string" &&
      /^[a-zA-Z0-9_][a-zA-Z0-9_.-]*\.md$/.test(options.name))
    return { op: "prompt.read", params: { effort, name: options.name }, json: !!options.json };
}

function settingsOutput(rows: SettingRow[], format: SettingsFormat): Output {
  const selected = rows.filter(row => (!format.filter || row.key.includes(format.filter)) && (!format.problems || row.problem));
  if (format.json) return { kind: "json", value: selected };
  const lines: string[] = [];
  for (const [index, row] of selected.entries()) {
    if (!index || row.area !== selected[index - 1]!.area) lines.push("\n" + row.area);
    const value = typeof row.value === "string" ? row.value : JSON.stringify(row.value)!;
    lines.push("  " + row.key.padEnd(44) + " " + row.source.padEnd(9) + " " + value.slice(0, 90) +
      (row.problem ? "\n  " + " ".repeat(44) + " !! " + row.problem : ""));
  }
  lines.push(selected.length + " settings, " + selected.filter(row => row.problem).length +
    " with a problem. Change one: rex-effort config set KEY VALUE (--global for every effort)");
  return { kind: "text", text: lines.join("\n") };
}

export async function runConfigurationRead(
  request: ConfigurationRead, shell: Pick<ShellInvocation, "write">, client: Pick<Client, "requestEngine">, signal: AbortSignal,
): Promise<void> {
  if (request.op === "profiles") {
    const profiles = await client.requestEngine(request.op, request.params, signal);
    if (!Array.isArray(profiles)) throw Error("The Effort engine returned an invalid profile list.");
    return shell.write({ kind: "json", value: profiles });
  }
  if (request.op === "prompt.read") {
    const prompt = await client.requestEngine(request.op, request.params, signal);
    if (prompt?.name !== request.params.name || typeof prompt.text !== "string")
      throw Error("The Effort engine returned an invalid prompt.");
    return shell.write(request.json ? { kind: "json", value: prompt } : { kind: "text", text: prompt.text });
  }
  const settings = await client.requestEngine(request.op, request.params, signal);
  if (!Array.isArray(settings)) throw Error("The Effort engine returned an invalid settings list.");
  shell.write(settingsOutput(settings, request.format));
}
