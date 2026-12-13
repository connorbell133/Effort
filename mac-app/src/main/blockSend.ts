import { homedir } from "node:os";
import type { Bridge } from "../shared/effort.ts";
import { sameBinding, type LeadBindingResult } from "../shared/projectOpen.ts";
import { sendArgs } from "./args.ts";
import { harnessOf } from "./commands.ts";
import { harnessFor } from "./harness/index.ts";
import { ownsActiveLead } from "./leadBinding.ts";

type SendIO = {
  foreground(block: string): Promise<Parameters<typeof harnessOf>[0]>;
  projectLead(effort: string): Promise<{
    config: Parameters<typeof ownsActiveLead>[2];
    state: Parameters<typeof ownsActiveLead>[3];
  } | null>;
  leadBinding(effort: string, block: string, project: string): Promise<LeadBindingResult>;
  recordedLog(block: string): Promise<{ kind: string; session?: string | null } | null>;
  rex(...args: string[]): Promise<unknown>;
  changed(effort: string, block: string): void;
  beforeSend?(effort: string, block: string): Promise<(() => void) | undefined>;
};

export function createBlockSender(io: SendIO): Bridge["send"] {
  // Keep each message and its Enter together, and check its recipient when it reaches the front.
  const sending = new Map<string, Promise<void>>();
  const changed = () => Error("The Team Lead conversation changed. Reconnect before sending.");
  return async (effort, block, text, binding) => {
    if (typeof block !== "string" || !/^block:[\w-]{1,64}$/.test(block)) throw Error("send: a block id");
    if (typeof text !== "string") throw Error("send: text");

    let releaseWork: (() => void) | undefined;
    const prepare = async () => { releaseWork ??= await io.beforeSend?.(effort, block); };
    const done = (sending.get(block) ?? Promise.resolve()).catch(() => {}).then(async () => {
      let kind: Promise<string | null> | string;
      let terminalCodex = false;
      if (binding !== undefined) {
        if (!binding || binding.effort !== effort || binding.block !== block) throw changed();
        if (binding.kind === "opencode") {
          const lead = await io.projectLead(effort);
          if (!lead || !ownsActiveLead(block, binding.project, lead.config, lead.state) ||
              harnessOf(await io.foreground(block)) !== "opencode") throw changed();
        } else {
          const current = await io.leadBinding(effort, block, binding.project);
          terminalCodex = binding.kind === "codex" && "terminal" in binding && binding.terminal === true;
          if (!current || terminalCodex !== ("detached" in current) ||
              !sameBinding(binding, "detached" in current ? current.detached : current)) throw changed();
        }

        if (binding.kind === "codex" && !terminalCodex && !text.startsWith("/")) {
          await prepare();
          if (!await harnessFor("codex")!.server!.send(homedir(), binding.session, text))
            throw Error("The Codex thread is unavailable. Reconnect before sending.");
          io.changed(effort, block);
          return;
        }
        kind = binding.kind;
      } else {
        // Query the foreground beside typing. A slash command always belongs to the TUI.
        kind = io.foreground(block).then(harnessOf, () => null);
        const known = text.startsWith("/") ? null : await io.recordedLog(block);
        const server = known?.session && harnessFor(known.kind)?.server?.send;
        if (server && harnessFor(await kind) === harnessFor(known.kind)) {
          await prepare();
          if (await server(homedir(), known.session!, text)) {
            io.changed(effort, block);
            return;
          }
        }
      }

      await prepare();
      const session = terminalCodex ? ["-s", block] : [];
      const [send, ...args] = sendArgs(block, text);
      await io.rex(send, ...session, ...args);
      const pause = harnessFor(await kind)?.submitPause;
      if (pause) await new Promise((resolve) => setTimeout(resolve, pause));
      await io.rex("send-key", ...session, "-b", block, "enter");
      io.changed(effort, block);
    }).finally(() => {
      releaseWork?.();
      if (sending.get(block) === done) sending.delete(block);
    });
    sending.set(block, done);
    await done;
  };
}
