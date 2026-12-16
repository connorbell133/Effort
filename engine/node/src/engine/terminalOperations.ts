import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { EngineError } from "../shared/engineProtocol.ts";
import type { TerminalOperations } from "../shared/terminalProtocol.ts";
import { lockDeliveryWork } from "./signalDelivery.ts";
import { keyArgs } from "./blockControl.ts";
import { leasePort, startService } from "./checkoutRuntime.ts";
import { findBlock, loadConfig, loadState, rawBlocks, record, rex, effortSessionId, successor, terminalPrompt, type Bag } from "./core.ts";
import { changePlacement } from "./terminalPlacement.ts";
import { operationFingerprint, operationJournal } from "./operationJournal.ts";
import { agentBlock, reopen } from "./reopen.ts";

type Operation = Exclude<keyof TerminalOperations, "terminal.history" | "terminal.live">;
type WorkerOperation = Exclude<Operation, "terminal.approve">;
type Params<O extends Operation> = TerminalOperations[O][0];
type Mutation = Exclude<Operation, "terminal.capture" | "terminal.resolve">;
type Input = { [O in Operation]: { operation: O; params: Params<O> } }[Operation];
type Pending = { status: "pending" };
type Completed = TerminalOperations[Mutation][1];
const uncertain = { status: "uncertain", message: "The host cannot confirm the effect. Inspect its original effort and block before trying again." } as const;

function liveBlock(cfg: Bag, block: string, followSuccessor = true) {
  const sid = effortSessionId(cfg);
  const list = rawBlocks(sid, cfg);
  const exact = followSuccessor ? successor(loadState(cfg), block) : block;
  const current = list.find(row => row.id === exact);
  if (!current) throw new EngineError("operation_failed", "The selected block is absent from this effort.");
  return { list, current, sid };
}

async function mutate(input: Extract<Input, { operation: Mutation }>, prepare: () => Promise<() => Promise<Completed>>, signal?: AbortSignal) {
  const { operation, params } = input;
  const journal = operationJournal<Mutation, Pending | Completed>(operation, operation.replace(".", "-") + "-receipts");
  const release = await journal.lock(params.requestId);
  if (!release) return { status: "in_progress", message: "This request already has a host worker." };
  try {
    const fingerprint = operationFingerprint(params);
    const previous = journal.read(params.requestId);
    if (previous) {
      if (previous.fingerprint !== fingerprint) throw new EngineError("invalid_request", "This request ID identifies different input.");
      return previous.outcome.status === "pending" ? uncertain : previous.outcome;
    }

    signal?.throwIfAborted();
    const effect = await prepare();
    signal?.throwIfAborted();
    const receipt = journal.create(params.requestId, params.effort, fingerprint, { status: "pending" });
    journal.save(receipt);
    try {
      const outcome = await effect();
      journal.save({ ...receipt, outcome });
      return outcome;
    } catch {
      // An attempted external operation can fail after Rex accepted it. Keep the intent and never replay it.
      return uncertain;
    }
  } finally {
    release();
  }
}

const done = <T>(value: T) => ({ status: "done", value } as const);

function readSavedTail(path: string) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new EngineError("operation_failed", "The saved screen is not a regular file.");
    const count = Math.min(stat.size, 256 * 1024);
    const buffer = Buffer.alloc(count);
    const length = readSync(fd, buffer, 0, count, stat.size - count);
    return buffer.subarray(0, length).toString("utf8");
  } finally {
    closeSync(fd);
  }
}

const screenTail = (source: string, lines: number) =>
  source.replace(/\r?\n$/, "").split(/\r?\n/).slice(-lines).join("\n").slice(-64 * 1024);

export async function approveTerminal(
  params: Params<"terminal.approve">,
  answer: (block: string, state: string, id: number | string, decision: string) => Promise<boolean>,
  signal?: AbortSignal,
) {
  const cfg = loadConfig(params.effort, { allowPath: false });
  if (!cfg._path) throw new EngineError("operation_failed", "The selected effort is not configured.");
  return mutate({ operation: "terminal.approve", params }, async () => async () => {
    const lock = await lockDeliveryWork(cfg, params.block, signal);
    try {
      return done({ applied: await answer(params.block, cfg.state, params.approvalId, params.decision) });
    } finally {
      lock.release();
    }
  }, signal);
}

export async function runWorkflowOperation(operation: WorkerOperation, params: Params<WorkerOperation>, signal?: AbortSignal) {
  return runTerminalOperation(loadConfig(params.effort, { allowPath: false }), operation, params, signal);
}

export async function runTerminalOperation(cfg: Bag, operation: WorkerOperation, params: Params<WorkerOperation>, signal?: AbortSignal) {
  const input = { operation, params } as Extract<Input, { operation: WorkerOperation }>;
  if (!cfg._path) throw new EngineError("operation_failed", "Select a configured effort.");
  signal?.throwIfAborted();
  if (input.operation === "terminal.resolve") {
    const target = successor(loadState(cfg), input.params.target);
    const block = findBlock(rawBlocks(effortSessionId(cfg), cfg), target);
    return { block: block.id, name: block.name };
  }
  if (input.operation === "terminal.capture") {
    const state = loadState(cfg);
    const id = successor(state, input.params.block);
    const saved = state.archived[id]?.screen;
    if (typeof saved === "string" && saved) return {
      block: id, text: screenTail(readSavedTail(saved), input.params.lines),
    };
    const { current } = liveBlock(cfg, input.params.block);
    return { block: current.id, text: screenTail(rex("capture", "-b", current.id, "--trim", "--unwrap"), input.params.lines) };
  }
  // Confirm a target only before a fresh dispatch. Receipt lookup must survive later loss of the target.
  return mutate(input, async () => {
    switch (input.operation) {
      case "terminal.key": {
        // A key is sent to the exact terminal the user saw, never to a replacement.
        const { current } = liveBlock(cfg, input.params.block, false);
        const keys = keyArgs(input.params.keys);
        return async () => {
          rex("send-key", "-b", current.id, ...keys);
          record(cfg, "key", { block: current.id, name: current.name, keys });
          return done({ block: current.id, name: current.name, keys });
        };
      }
      case "terminal.answer": {
        const { current } = liveBlock(cfg, input.params.block, false);
        return async () => {
          const lock = await lockDeliveryWork(cfg, current.id, signal);
          try {
            const screen = rex("capture", "-b", current.id, "--trim", "--unwrap").slice(-64 * 1024);
            const option = terminalPrompt(screen, input.params.kind)?.choices.find(choice => choice.label === input.params.label);
            if (!option) return done({ applied: false });
            for (const key of option.keys) rex("send-key", "-b", current.id, key);
            return done({ applied: true });
          } finally {
            lock.release();
          }
        };
      }
      case "port.lease": {
        const { list, current } = liveBlock(cfg, input.params.block);
        return async () => {
          const port = await leasePort(cfg, list, current.id, undefined, signal);
          return done({ block: current.id, name: current.name, port });
        };
      }
      case "terminal.reopen": {
        const target = input.params.target ?? input.params.block;
        if (!target) throw new EngineError("invalid_request", "Choose an agent to reopen.");
        const block = agentBlock(cfg, loadState(cfg), target);
        return async () => {
          const result = await reopen(cfg, block, signal);
          return done(result);
        };
      }
      case "terminal.place": return async () => done({ moved: await changePlacement(cfg, false, signal) });
      case "terminal.detach": return async () => done({ moved: await changePlacement(cfg, true, signal) });
      case "service.start": {
        const caller = input.params.callerBlock ? liveBlock(cfg, input.params.callerBlock).current.id : null;
        return async () => {
          const { cmd: _cmd, ...publicResult } = await startService(cfg, input.params.name, input.params.words, input.params.cwd, caller, signal);
          return done(publicResult);
        };
      }
    }
  }, signal);
}
