import { hostname } from "node:os";
import { isAbsolute } from "node:path";
import { EngineError, engineRecord } from "../shared/engineProtocol.ts";
import { loadConfig, rex, effortSessionId, snapshotArgs, type Bag } from "./core.ts";
import { operationFingerprint, operationJournal } from "./operationJournal.ts";
import {
  runWindowBlock, runWindowSession, runWindowValidators, type RunWindowLookupParams,
  type RunWindowParams, type RunWindowReceipt, type RunWindowResult,
} from "../shared/runWindowProtocol.ts";

const uncertain = {
  status: "uncertain",
  message: "The host could not confirm whether the Rex window opened. Check the Board before trying again.",
} as const;

const runWindowId = (value: unknown): value is string =>
  typeof value === "string" && /^window:[\w-]{1,64}$/.test(value);

type PrepareRun = (params: RunWindowParams) => { session: string; open: () => unknown };

function prepareWindowRun(params: RunWindowParams): ReturnType<PrepareRun> {
  const cfg = loadConfig(params.effort, { allowPath: false });
  const session = effortSessionId(cfg);
  if (!runWindowSession(session)) throw new EngineError("operation_failed", "Rex did not identify a valid source session.");
  const snapshot = JSON.parse(rex(...snapshotArgs({ sid: session, only: params.block, metadata_only: true })));
  const source = (Array.isArray(snapshot?.blocks) ? snapshot.blocks : []).find((row: Bag) =>
    row?.block?.block_id === params.block && row.block.creator_name === "com.superlogical.terminal");
  if (!source) throw new EngineError("operation_failed", "The selected block is absent from this effort.");
  const cwd = (source.process?.foreground ?? source.process?.child)?.cwd ?? "";
  if (!engineRecord(source.process) || typeof cwd !== "string" || cwd.includes("\0") || (cwd ? !isAbsolute(cwd) : params.requireCwd))
    throw new EngineError("operation_failed", "Rex could not confirm the source block's working directory. Refresh the Board and try again.");
  const label = "run " + params.command.split("\n")[0]!.replace(/[/\s]+/g, " ").trim().slice(0, 40);
  return {
    session,
    open: () => JSON.parse(rex(
      "window", "new", "-s", session, label, ...(cwd ? ["-c", cwd] : []),
      "--focus=false", "--json", "--", "zsh", "-ilc", params.command + "\nexec zsh -il",
    )),
  };
}

/** The owner uses the existing Run journal for both dispatch and offline lookup. */
export function createRunWindowOperations(prepare: PrepareRun, directory?: string) {
  const journal = operationJournal<"window.run", RunWindowResult | { status: "pending" }>(
    "window.run", "window-run-receipts", directory,
  );

  async function runWorkflowOperation(
    operation: "window.run", params: RunWindowParams, signal?: AbortSignal,
  ): Promise<RunWindowResult> {
    if (operation !== "window.run") throw Error("Unknown Run window operation.");
    const fields = Object.entries(runWindowValidators);
    if (Object.keys(params).some(key => !Object.hasOwn(runWindowValidators, key))
      || fields.some(([key, validate]) => !validate(Object.hasOwn(params, key) ? params[key as keyof RunWindowParams] : undefined)))
      throw new EngineError("invalid_request", "Choose an effort, a source block and a command to run.");

    const release = await journal.lock(params.requestId);
    if (!release) return { status: "in_progress", message: "The host is already opening the Rex window for this request." };
    try {
      const fingerprint = operationFingerprint(params);
      const previous = journal.read(params.requestId);
      if (previous) {
        if (previous.fingerprint !== fingerprint)
          throw new EngineError("invalid_request", "This request ID identifies different input.");
        return previous.outcome.status === "pending" ? uncertain : previous.outcome;
      }

      signal?.throwIfAborted();
      const { session, open } = prepare(params);
      signal?.throwIfAborted();
      const receipt = journal.create(params.requestId, params.effort, fingerprint, { status: "pending" });
      journal.save({ ...receipt, resources: { session } });
      try {
        const out = await open();
        if (!engineRecord(out)) return uncertain;
        const block: unknown = Array.isArray(out.block_ids) ? out.block_ids[0] : undefined;
        if (!runWindowBlock(block)) return uncertain;
        const window = runWindowId(out.window_id) ? out.window_id : undefined;
        const outcome = { status: "done", value: { session, block, ...(window && { window }) } } as const;
        journal.save({ ...receipt, resources: { session, block }, outcome });
        return outcome;
      } catch {
        // Rex may have acted before its reply or the receipt write failed. Keep the pending intent across owner restart.
        return uncertain;
      }
    } finally {
      release();
    }
  }

  async function lookupRunWindow(params: RunWindowLookupParams): Promise<RunWindowReceipt | null> {
    const { effort, requestId, fingerprint } = params;
    // The fingerprint binds the original command and block, including the original requireCwd value.
    const record = journal.read(requestId, { requireIdentity: true });
    if (!record || record.host !== hostname() || record.effort !== effort
      || record.requestId !== requestId || record.fingerprint !== fingerprint) return null;

    const receipt = { operation: record.operation, host: record.host, effort, requestId, fingerprint };
    if (record.outcome?.status === "pending") return { ...receipt, result: { status: "pending" } };
    if (record.outcome?.status !== "done") return null;
    const { session, block, window } = record.outcome.value ?? {};
    if (!runWindowSession(session) || !runWindowBlock(block) || (window !== undefined && !runWindowId(window))
      || record.resources?.session !== session || record.resources?.block !== block) return null;
    return { ...receipt, result: { status: "done", value: { session, block, ...(window && { window }) } } };
  }

  return { runWorkflowOperation, lookupRunWindow };
}

export const { runWorkflowOperation, lookupRunWindow } = createRunWindowOperations(prepareWindowRun);
