import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, mkdirSync, openSync, readSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { PROVISIONING_TIMEOUT_MS, type EngineParams, type Note, type ProvisionedEffort,
  type ProvisioningReceipt } from "@effort/client-ts";

type SetupMutation = "effort.create" | "effort.init" | "project.lead.open";
type NewEffort = Omit<ProvisionedEffort, "host"> & { host?: string };
type Dispatch = <K extends SetupMutation | "provisioning.resume" | "notes.append", F>(
  op: K, params: EngineParams<K>, fallback: () => Promise<F>, signal?: AbortSignal, options?: { timeoutMs?: number },
) => Promise<Note[] | ProvisioningReceipt | null | F>;

const uncertain = (id: string) => Error("Effort has not confirmed this setup request. Retry the same action to check its receipt (" + id + ").");

function journalKey(operation: string, params: object) {
  return createHash("sha256").update(JSON.stringify([operation, Object.entries(params).sort(([a], [b]) => a.localeCompare(b))])).digest("hex");
}

const unclear = (error: unknown) => error instanceof Error && "afterDispatch" in error && error.afterDispatch === true &&
  "code" in error && error.code !== "invalid_request";

export function setupRequests(
  send: Dispatch, makeId: () => string = randomUUID, formatProblem = (problem: Record<string, unknown>) => String(problem.message),
) {
  const pending = new Map<string, string>();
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
        const records = JSON.parse(bytes.toString("utf8", 0, size)) as Record<string, string>;
        if (!records || typeof records !== "object" || Array.isArray(records)) throw Error("Invalid setup recovery records");
        for (const [key, id] of Object.entries(records)) {
          if (!/^[a-f0-9]{64}$/.test(key) || !/^[a-z0-9_-]{1,128}$/i.test(id)) throw Error("Invalid setup recovery identity");
        }
        for (const [key, id] of Object.entries(records)) pending.set(key, id);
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
  function reserve(key: string) {
    const id = makeId();
    pending.set(key, id);
    try { persist(); } catch (error) { pending.delete(key); throw error; }
    return id;
  }
  function forget(key: string, requestId: string) {
    if (pending.get(key) !== requestId) return;
    pending.delete(key);
    try { persist(); } catch { pending.set(key, requestId); }
  }

  async function provision<K extends SetupMutation>(
    op: K, selection: object, prepare: () => Promise<Omit<EngineParams<K>, "requestId"> | null>,
    fallback: () => Promise<NewEffort>,
  ): Promise<NewEffort> {
    const key = journalKey(op, selection);
    const prior = pending.get(key);
    const requestId = prior ?? reserve(key);
    const params = prior ? null : await prepare().catch(error => {
      forget(key, requestId);
      throw error;
    });
    const standalone = Symbol("standalone setup");
    const direct = async () => ({ [standalone]: await fallback() });
    let result: Note[] | ProvisioningReceipt | Awaited<ReturnType<typeof direct>> | null;
    try {
      result = prior
        ? await send("provisioning.resume", { requestId }, async () => null)
        : params
          ? await send(op, { ...params, requestId } as EngineParams<K>, direct, undefined, { timeoutMs: PROVISIONING_TIMEOUT_MS + 5_000 })
          : await direct();
    } catch (error) {
      if (unclear(error)) throw uncertain(requestId);
      if (!prior) forget(key, requestId);
      throw error;
    }
    if (!result || typeof result !== "object" || Array.isArray(result)) throw uncertain(requestId);
    if (standalone in result) {
      forget(key, requestId);
      return result[standalone];
    }
    if (result.requestId !== requestId || result.operation !== op) throw uncertain(requestId);
    if (result.phase === "complete" || result.phase === "failed") forget(key, requestId);
    if (result.phase === "complete") return result.effort;
    if (result.problem) throw Error(formatProblem(result.problem));
    throw result.phase === "failed" ? Error(result.message) : uncertain(requestId);
  }

  async function note(effort: string, text: string, fallback: () => Promise<Note[]>): Promise<Note[]> {
    const key = journalKey("notes.append", { effort, text });
    const prior = pending.get(key);
    const requestId = prior ?? reserve(key);
    let result: Note[] | ProvisioningReceipt | null;
    try {
      result = await send("notes.append", { effort, text, requestId }, prior ? async () => { throw uncertain(requestId); } : fallback);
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
