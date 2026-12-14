import { randomUUID } from "node:crypto";
import type { Client, EngineParams, Note } from "@effort/client-ts";
import type { ShellInvocation } from "./shell/run.ts";

type Options = Record<string, unknown>;
type ProjectEditOperation = "notes" | "notes.append" | "project.config" | "project.config.update";

export function projectEditOperation(command: string, options: Options): ProjectEditOperation | undefined {
  if (command === "project-config") return options.update === undefined ? "project.config" : "project.config.update";
  if (command !== "note" || options.clear !== undefined) return undefined;
  return options.text ? "notes.append" : "notes";
}

function projectChanges(raw: unknown): EngineParams<"project.config.update">["changes"] {
  const changes: unknown = typeof raw === "string" ? JSON.parse(raw) : raw;
  if (!changes || typeof changes !== "object" || Array.isArray(changes) || !Object.keys(changes).length)
    throw Error("expected project changes");
  const entries = Object.entries(changes);
  if (!entries.every((entry): entry is [string, string | null] => entry[1] === null || typeof entry[1] === "string"))
    throw Error("expected config string or null");
  return Object.fromEntries(entries);
}

function noteText(notes: readonly Note[]): string {
  return notes.toReversed().map(({ n, at, text }) => n + ". " + (at === null ? "" : at + " ") + text).join("\n") || "no notes";
}

export async function runProjectEdits(
  invocation: Pick<ShellInvocation, "command" | "write">,
  options: Options,
  client: Pick<Client, "requestEngine">,
  effort: string,
  { requestId, signal }: { requestId?: string; signal?: AbortSignal } = {},
): Promise<void> {
  const operation = projectEditOperation(invocation.command, options);
  switch (operation) {
    case "project.config": {
      const value = await client.requestEngine(operation, { effort }, signal);
      invocation.write({ kind: "json", value, pretty: true });
      return;
    }
    case "project.config.update": {
      const changes = projectChanges(options.update);
      const value = await client.requestEngine(operation, { effort, changes }, signal);
      invocation.write({ kind: "json", value, pretty: true });
      return;
    }
    case "notes":
    case "notes.append": {
      const notes = operation === "notes"
        ? await client.requestEngine(operation, { effort }, signal)
        : await client.requestEngine(operation, { effort, text: String(options.text), requestId: requestId ?? randomUUID() }, signal);
      invocation.write(options.json ? { kind: "json", value: notes } : { kind: "text", text: noteText(notes) });
      return;
    }
    default:
      throw Error("The " + invocation.command + " invocation requires its compatibility route.");
  }
}
