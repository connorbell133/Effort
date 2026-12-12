import { homedir } from "node:os";
import type { Bridge } from "../shared/effort.ts";
import { sameBinding, type LeadBinding } from "../shared/projectOpen.ts";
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
  leadBinding(effort: string, block: string, project: string): Promise<LeadBinding | null>;
  recordedLog(block: string): Promise<{ kind: string; session?: string | null } | null>;
  rex(...args: string[]): Promise<unknown>;
  changed(effort: string, block: string): void;
  sent?(effort: string, block: string): void; // delivered: new work ends the block's acceptance
};

export function createBlockSender(io: SendIO): Bridge["send"] {
  // Keep each message and its Enter together, and check its recipient when it reaches the front.
  const sending = new Map<string, Promise<void>>();
  const changed = () => Error("The Team Lead conversation changed. Reconnect before sending.");
  return async (effort, block, text, binding) => {
    if (typeof block !== "string" || !/^block:[\w-]{1,64}$/.test(block)) throw Error("send: a block id");
    if (typeof text !== "string") throw Error("send: text");

    const done = (sending.get(block) ?? Promise.resolve()).catch(() => {}).then(async () => {
      let kind: Promise<string | null> | string;
      if (binding !== undefined) {
        if (!binding || binding.effort !== effort || binding.block !== block) throw changed();
        if (binding.kind === "opencode") {
          const lead = await io.projectLead(effort);
          if (!lead || !ownsActiveLead(block, binding.project, lead.config, lead.state) ||
              harnessOf(await io.foreground(block)) !== "opencode") throw changed();
        } else if (!sameBinding(binding, await io.leadBinding(effort, block, binding.project))) throw changed();

        if (binding.kind === "codex" && !text.startsWith("/")) {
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
        if (server && harnessFor(await kind) === harnessFor(known.kind) && await server(homedir(), known.session!, text)) {
          io.changed(effort, block);
          return;
        }
      }

      await io.rex(...sendArgs(block, text));
      const pause = harnessFor(await kind)?.submitPause;
      if (pause) await new Promise((resolve) => setTimeout(resolve, pause));
      await io.rex("send-key", "-b", block, "enter");
      io.changed(effort, block);
    });
    sending.set(block, done);
    try {
      await done;
      // Delivered: a failure here must not report the send as failed, or it is sent twice.
      try { io.sent?.(effort, block); } catch (e) { console.warn("Could not mark the acceptance stale:", String(e)); }
    } finally { if (sending.get(block) === done) sending.delete(block); }
  };
}
