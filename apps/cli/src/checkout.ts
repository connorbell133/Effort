import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { CheckoutCaller, CheckoutCommand, Client, SwitchRequest } from "@effort/client-ts";
import type { ShellInvocation } from "./shell/run.ts";

type Parsed = Record<string, unknown>;
type Receipt<T> = { status: "done"; value: T } | { status: "in_progress" | "uncertain"; message: string };
const text = (value: unknown) => typeof value === "string" ? value : undefined;
const words = (value: unknown) => Array.isArray(value) ? value as string[] : [];
const checkoutCommands = new Set(["fork", "checkpoint", "merge-back", "catch-up", "abandon"]);

function confirmed<T>(receipt: Receipt<T>): T {
  if (receipt.status !== "done") throw Error(receipt.message);
  return receipt.value;
}

function forkRequest(command: string, args: Parsed): CheckoutCommand {
  const name = text(args.name) ?? "";
  switch (command) {
    case "fork": return { command, name, from: text(args.from), base: text(args.base), branch: text(args.branch),
      fromLastCommit: !!args.from_last_commit, askWriter: !!args.ask_writer };
    case "checkpoint": return { command, what: words(args.text).join(" ") };
    case "merge-back": return { command, name, resolve: args.resolve as "parent" | "fork" | undefined };
    case "catch-up": return { command, checkout: text(args.checkout), allowConflicts: !!args.allow_conflicts };
    case "abandon": return { command, name, force: !!args.force };
    default: throw Error("Unknown checkout command " + command);
  }
}

export const usesCheckout = (command: string) => checkoutCommands.has(command)
  || ["hold", "release", "holds", "writer", "changed", "switch", "service", "port", "place", "detach"].includes(command);

export async function runCheckout(
  shell: ShellInvocation, args: Parsed, client: Client, effort: string, caller: CheckoutCaller,
): Promise<number | void> {
  const { command, write } = shell;
  const out = (text: string) => write({ kind: "text", text });
  const json = (value: unknown) => write({ kind: "json", value });
  const name = text(args.name) ?? "";
  const requested = (target: string) => client.requestEngine("terminal.resolve", { effort, target });
  if (checkoutCommands.has(command)) {
    const request = forkRequest(command, args);
    const timeoutMs = command === "fork" ? 2_147_483_647 - 5000 : 125_000;
    const result = await shell.withInterruption(signal => client.requestEngine("checkout.run", { effort, request, caller }, signal, { timeoutMs }));
    if (args.json) return json(result.output);
    out(result.text);
    return result.exitCode;
  }
  switch (command) {
    case "hold":
    case "release": {
      const opts = { effort, items: words(args.items), forBlock: text(args.for_block), caller: caller.block };
      let result;
      if (command === "hold" && args.wait) {
        let shown = "";
        for (;;) {
          // Settle each attempted claim, but keep native shell signals between attempts.
          const response = await shell.withInterruption(async signal => {
            const reply = await client.requestEngine("checkout.tryHold", opts, signal);
            if (reply.status === "busy") signal.throwIfAborted();
            return reply;
          });
          if (response.status === "held") {
            result = response.hold;
            break;
          }
          const waiting = "waiting: " + response.taken.join(", ");
          if (shown !== waiting) console.error((shown = waiting));
          await delay(2000);
        }
      } else {
        result = await client.requestEngine(command === "hold" ? "checkout.hold" : "checkout.release", opts);
      }
      return out(result.block + " holds " + (result.items.join(" ") || "nothing declared"));
    }
    case "holds": {
      const result = await client.requestEngine("checkout.holds", { effort });
      return out(result.map(row => row.block.padEnd(22) + " " + row.items.join(" ")).join("\n") || "nothing held");
    }
    case "writer": {
      const checkout = text(args.checkout) ?? "";
      const path = await realpath(resolve(caller.cwd, checkout)).catch(() => undefined);
      const result = await client.requestEngine("checkout.writer", { effort, checkout, name, path, owns: args.owns === undefined ? undefined : words(args.owns), by: caller.block || caller.actor });
      for (const warning of result.warnings) console.error(warning);
      return out(result.message);
    }
    case "changed": {
      const block = name || caller.block;
      if (!block) throw Error("name the block, or run changed from an agent's block ($REX_BLOCK)");
      const result = await client.requestEngine("checkout.changed", { effort, block });
      if (args.json) return json(result.rows);
      if (!result.rows.length) return out(result.block + ": no changes rex-effort can put down to it in " + result.checkout);
      return out(result.rows.map(row => row.path.padEnd(48) + " " + (row.committed ? "committed" : "uncommitted") +
        " (" + row.how.join(", ") + ")").join("\n"));
    }
    case "switch": {
      const request: SwitchRequest = { effort, target: name, agent: text(args.agent) ?? "", model: text(args.model),
        level: text(args.level), without: args.without_skill === undefined ? undefined : words(args.without_skill), interrupt: !!args.interrupt, caller };
      if (args.check) return json(await client.requestEngine("switch.check", request, undefined, { timeoutMs: 30_000 }));
      const result = await shell.withInterruption(signal => client.requestEngine("switch.harness", request, signal, { timeoutMs: 125_000 }));
      for (const warning of result.warnings ?? []) console.error(warning);
      return out(result.block);
    }
    case "service": {
      const line = words(args.command);
      if (!line.length) throw Error("usage: rex-effort service start NAME -- CMD");
      const cwd = resolve(caller.cwd, text(args.dir) ?? ".");
      const result = confirmed(await shell.withInterruption(signal => client.requestEngine("service.start", {
        effort, name, words: line, cwd, requestId: randomUUID(), callerBlock: caller.block,
      }, signal, { timeoutMs: 35_000 })));
      return args.json ? json({ ...result, cmd: line.join(" ") }) : out(result.label + " " + result.block + " on port " + result.port);
    }
    case "place":
    case "detach": {
      const operation = command === "place" ? "terminal.place" : "terminal.detach";
      const result = confirmed(await client.requestEngine(operation, { effort, requestId: randomUUID() }, undefined, { timeoutMs: 35_000 }));
      return out(result.moved.join("\n") || (command === "place" ? "nothing detached" : "nothing to detach"));
    }
    case "port": {
      const target = text(args.for_block) || caller.block;
      if (!target) throw Error("name the block (--for BLOCK), or run it in an agent's block ($REX_BLOCK)");
      const { block } = await requested(target);
      const result = confirmed(await client.requestEngine("port.lease", { effort, block, requestId: randomUUID() }, undefined, { timeoutMs: 35_000 }));
      return args.json ? json(result) : out(String(result.port));
    }
  }
}
