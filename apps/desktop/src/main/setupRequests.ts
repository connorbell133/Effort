import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, mkdirSync, openSync, readSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { PROVISIONING_TIMEOUT_MS, type EngineParams, type Note, type ProvisionedEffort,
  type ProvisioningReceipt } from "@effort/client-ts";

type SetupMutation = "effort.create" | "effort.init" | "project.lead.open";
type InstalledProvisioning = <K extends SetupMutation | "provisioning.resume">(op: K, params: EngineParams<K>) => Promise<ProvisioningReceipt | null>;
type NewEffort = Omit<ProvisionedEffort, "host"> & { host?: string };
type Dispatch = <K extends SetupMutation | "provisioning.resume" | "notes.append", F>(
  op: K, params: EngineParams<K>, fallback: () => Promise<F>, signal?: AbortSignal, options?: { timeoutMs?: number },
) => Promise<Note[] | ProvisioningReceipt | null | F>;

type Attempt = { id: string; payload?: string; standalone?: true };
const hash = /^[a-f0-9]{64}$/;
const uncertain = (id: string) => Error("Effort has not confirmed this setup request. Retry the same action to check its receipt (" + id + ").");

function journalKey(operation: string, params: object) {
  return createHash("sha256").update(JSON.stringify([operation, Object.entries(params).sort(([a], [b]) => a.localeCompare(b))])).digest("hex");
}

const unclear = (error: unknown) => error instanceof Error && "afterDispatch" in error && error.afterDispatch === true &&
  "code" in error && error.code !== "invalid_request";

export function setupRequests(
  send: Dispatch, makeId: () => string = randomUUID, formatProblem = (problem: Record<string, unknown>) => String(problem.message),
) {
  const pending = new Map<string, Attempt>();
  let journal: string | undefined;
  let journalError: Error | undefined;
  const budget = 1024 * 1024;
  function useJournal(directory: string) {
    journal = join(directory, "setup-requests.json");
    try {
      const fd = openSync(journal, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const file = fstatSync(fd);
        if (!file.isFile() || file.size > budget) throw Error("Invalid setup recovery file");
        const bytes = Buffer.alloc(file.size + 1);
        const size = readSync(fd, bytes, 0, bytes.length, 0);
        const records = JSON.parse(bytes.toString("utf8", 0, size)) as Record<string, Attempt>;
        if (!records || typeof records !== "object" || Array.isArray(records)) throw Error("Invalid setup recovery records");
        for (const [key, attempt] of Object.entries(records)) {
          if (!hash.test(key) || typeof attempt?.id !== "string" || !/^[a-z0-9_-]{1,128}$/i.test(attempt.id)
            || (attempt.payload !== undefined && !hash.test(attempt.payload)) || (attempt.standalone !== undefined && attempt.standalone !== true))
            throw Error("Invalid setup recovery identity");
        }
        for (const [key, attempt] of Object.entries(records)) pending.set(key, attempt);
      } finally { closeSync(fd); }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        journalError = Error("Effort could not read its setup recovery file. Check the desktop app's data directory before retrying.", { cause: error });
    }
  }
  function persist() {
    if (journalError) throw journalError;
    if (!journal) return;
    const data = JSON.stringify(Object.fromEntries(pending));
    if (Buffer.byteLength(data) > budget) throw Error("The desktop setup recovery file has too many unconfirmed requests.");
    mkdirSync(dirname(journal), { recursive: true });
    const tmp = journal + "." + randomUUID();
    try {
      writeFileSync(tmp, data, { flag: "wx", mode: 0o600 });
      renameSync(tmp, journal);
    } finally { rmSync(tmp, { force: true }); }
  }
  function save(key: string, next: Attempt) {
    const previous = pending.get(key);
    pending.set(key, next);
    try { persist(); }
    catch (error) {
      if (previous) pending.set(key, previous);
      else pending.delete(key);
      throw error;
    }
    return next;
  }
  function forget(key: string, requestId: string) {
    const previous = pending.get(key);
    if (previous?.id !== requestId) return;
    pending.delete(key);
    try { persist(); } catch { pending.set(key, previous); }
  }

  function seal(key: string, requestId: string, payload: string) {
    const current = pending.get(key);
    if (current?.id !== requestId || current.standalone || (current.payload && current.payload !== payload)) throw uncertain(requestId);
    if (current.payload === undefined) save(key, { id: requestId, payload });
  }

  function standaloneAttempt<T>(key: string, requestId: string, fallback: () => Promise<T>) {
    return async () => {
      const current = pending.get(key);
      if (current?.id !== requestId || current.standalone) throw uncertain(requestId);
      save(key, { ...current, standalone: true });
      return fallback();
    };
  }

  async function provision<K extends SetupMutation>(
    op: K, selection: object, prepare: () => Promise<Omit<EngineParams<K>, "requestId">>,
    fallback: InstalledProvisioning,
  ): Promise<NewEffort> {
    const key = journalKey(op, selection);
    const prior = pending.get(key);
    const { id: requestId } = prior ?? save(key, { id: makeId() });
    if (prior?.standalone) throw uncertain(requestId);
    const unconfirmed = uncertain(requestId);
    const installed = async <P extends SetupMutation | "provisioning.resume">(operation: P, params: EngineParams<P>) => {
      try { return await fallback(operation, params); }
      catch (error) {
        if (error instanceof Error && "code" in error && error.code === "invalid_request") throw error;
        throw unconfirmed;
      }
    };
    let result: Note[] | ProvisioningReceipt | null = null;
    try {
      if (prior) result = await send("provisioning.resume", { requestId }, () => installed("provisioning.resume", { requestId }));
      if (result === null) {
        const params = await prepare();
        // A missing receipt can race admission. Reuse the request ID and the exact prepared inputs.
        seal(key, requestId, journalKey(op, params));
        const request = { ...params, requestId } as EngineParams<K>;
        result = await send(op, request, () => installed(op, request), undefined, { timeoutMs: PROVISIONING_TIMEOUT_MS + 5_000 });
      }
    } catch (error) {
      if (unclear(error) || error === unconfirmed) throw unconfirmed;
      if (!prior) forget(key, requestId);
      throw error;
    }
    if (!result || typeof result !== "object" || Array.isArray(result)) throw uncertain(requestId);
    if (result.requestId !== requestId || result.operation !== op) throw uncertain(requestId);
    if (result.phase === "complete" || result.phase === "failed") forget(key, requestId);
    if (result.phase === "complete") return result.effort;
    if (result.problem) throw Error(formatProblem(result.problem));
    throw result.phase === "failed" ? Error(result.message) : uncertain(requestId);
  }

  async function note(effort: string, text: string, fallback: (requestId: string) => Promise<Note[]>): Promise<Note[]> {
    const key = journalKey("notes.append", { effort, text });
    const prior = pending.get(key);
    const { id: requestId } = prior ?? save(key, { id: makeId() });
    if (prior?.standalone) throw uncertain(requestId);
    let result: Note[] | ProvisioningReceipt | null;
    try {
      result = await send("notes.append", { effort, text, requestId },
        prior ? async () => { throw uncertain(requestId); } : standaloneAttempt(key, requestId, () => fallback(requestId)));
    } catch (error) {
      if (unclear(error)) throw uncertain(requestId);
      if (!prior) forget(key, requestId);
      throw error;
    }
    if (!Array.isArray(result)) throw uncertain(requestId);
    forget(key, requestId);
    return result;
  }
  return { provision, note, useJournal };
}
