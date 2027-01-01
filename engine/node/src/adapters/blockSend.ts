import { homedir } from "node:os";
import { UnknownDelivery, type SendBinding } from "../shared/signalProtocol.ts";
import { sameBinding, type LeadBindingResult } from "../shared/projectOpen.ts";
import { terminalDelivery, type lockDeliveryWork } from "../engine/signalDelivery.ts";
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
  /** Refuses while the block's prompt holds text nobody sent: typing there would join the two (sendGuard). */
  guard(effort: string, block: string, signal?: AbortSignal): Promise<void>;
  changed(effort: string, block: string): void;
  lockWork?(effort: string, block: string, signal?: AbortSignal): Promise<Awaited<ReturnType<typeof lockDeliveryWork>> | undefined>;
};

export function createBlockSender(io: SendIO) {
  // Keep each message and its Enter together, and check its recipient when it reaches the front.
  const sending = new Map<string, Promise<void>>();
  const changed = () => Error("The Team Lead conversation changed. Reconnect before sending.");
  return async (effort: string, block: string, text: string, binding?: SendBinding, signal?: AbortSignal) => {
    if (typeof block !== "string" || !/^block:[\w-]{1,64}$/.test(block)) throw Error("send: a block id");
    if (typeof text !== "string") throw Error("send: text");

    let work: Awaited<ReturnType<typeof lockDeliveryWork>> | undefined;
    let locked = false;
    let marked = false;
    // The input may have reached the recipient: from here an error never says it was not sent (`sendRefusals`).
    let attempted = false;
    const lock = async () => {
      signal?.throwIfAborted();
      if (!locked) work = await io.lockWork?.(effort, block, signal);
      locked = true;
      signal?.throwIfAborted();
    };
    const prepare = async () => {
      await lock();
      if (!marked) await work?.mark();
      marked = true;
      signal?.throwIfAborted();
    };
    const sendToHarness = async (send: (home: string, session: string, text: string) => Promise<boolean>, session: string) => {
      attempted = true;
      try { return attempted = await send(homedir(), session, text); }
      catch (error) { throw new UnknownDelivery(error); }
    };
    const done = (sending.get(block) ?? Promise.resolve()).catch(() => {}).then(async () => {
      signal?.throwIfAborted();
      let kind: string | null;
      let terminalCodex = false;
      let verifyRecipient: () => Promise<void>;
      if (binding !== undefined) {
        if (!binding || binding.effort !== effort || binding.block !== block) throw changed();
        await lock();
        terminalCodex = binding.kind === "codex" && "terminal" in binding && binding.terminal === true;
        verifyRecipient = async () => {
          if (binding.kind === "opencode") {
            const lead = await io.projectLead(effort);
            if (!lead || !ownsActiveLead(block, binding.project, lead.config, lead.state) ||
                harnessOf(await io.foreground(block)) !== "opencode") throw changed();
          } else {
            const current = await io.leadBinding(effort, block, binding.project);
            if (!current || terminalCodex !== ("detached" in current) ||
                !sameBinding(binding, "detached" in current ? current.detached : current)) throw changed();
          }
        };
        await verifyRecipient();

        if (binding.kind === "codex" && !terminalCodex && !text.startsWith("/")) {
          await prepare();
          await verifyRecipient();
          signal?.throwIfAborted();
          if (!await sendToHarness(harnessFor("codex")!.server!.send, binding.session))
            throw Error("The Codex thread is unavailable. Reconnect before sending.");
          io.changed(effort, block);
          return;
        }
        kind = binding.kind;
      } else {
        await lock();
        // A slash command belongs to the TUI, even if there is a recorded native conversation.
        const recipient = () => Promise.all([
          io.foreground(block).then(harnessOf, () => null),
          text.startsWith("/") ? null : io.recordedLog(block),
        ]);
        const [initialKind, known] = await recipient();
        kind = initialKind;
        verifyRecipient = async () => {
          const [currentKind, current] = await recipient();
          if (currentKind !== initialKind || current?.kind !== known?.kind || current?.session !== known?.session)
            throw Error("The block's conversation changed. Reconnect before sending.");
        };
        const server = known?.session && harnessFor(known.kind)?.server;
        // Asked before the work is marked: a thread its server cannot take is typed, which the guard may still refuse.
        if (server && harnessFor(kind) === harnessFor(known.kind) &&
            await server.readiness(homedir(), known.session!).catch(() => null) === "ready") {
          // A ready server can still reject the turn, which is then typed: a draft refuses it before the work is marked.
          await io.guard(effort, block, signal);
          await prepare();
          await verifyRecipient();
          signal?.throwIfAborted();
          if (await sendToHarness(server.send, known.session!)) {
            io.changed(effort, block);
            return;
          }
        }
      }

      await io.guard(effort, block, signal);
      await prepare();
      await verifyRecipient();
      const session = terminalCodex ? ["-s", block] : [];
      const [, ...args] = sendArgs(block, text);
      const pause = harnessFor(kind)?.submitPause;
      signal?.throwIfAborted();
      attempted = true;
      await terminalDelivery(io.rex, [...session, ...args], [...session, "-b", block, "enter"], pause);
      io.changed(effort, block);
    }).finally(() => {
      work?.release();
      if (sending.get(block) === done) sending.delete(block);
    });
    sending.set(block, done);
    try { await done; }
    catch (error) { throw attempted && !(error instanceof UnknownDelivery) ? new UnknownDelivery(error) : error; }
  };
}
