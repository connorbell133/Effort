import { createHash, randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, mkdirSync, openSync, readSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { managedLaunches, type Client, type EngineParams, type Note, type ProvisioningAttempt, type ProvisioningOperation } from "@effort/client-ts";

type SendNote = (
  op: "notes.append", params: EngineParams<"notes.append">, fallback: () => Promise<Note[]>,
) => Promise<Note[]>;

type Attempt = { id: string; payload?: string; standalone?: true };
const hash = /^[a-f0-9]{64}$/;
const uncertain = (id: string) => Error("Effort has not confirmed this setup request. Retry the same action to check its receipt (" + id + ").");

function journalKey(operation: string, params: object) {
  return createHash("sha256").update(JSON.stringify([operation, Object.entries(params).sort(([a], [b]) => a.localeCompare(b))])).digest("hex");
}

const unclear = (error: unknown) => error instanceof Error && "afterDispatch" in error && error.afterDispatch === true &&
  "code" in error && error.code !== "invalid_request";

export function setupRequests(
  send: SendNote, requestOwner: Client["requestEngine"], compatibility?: Parameters<typeof managedLaunches>[2],
  makeId: () => string = randomUUID, formatProblem?: (problem: Record<string, unknown>) => string,
) {
  const pending = new Map<string, Attempt>();
  const launches = managedLaunches(requestOwner, makeId, compatibility);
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

  function standaloneAttempt<T>(key: string, requestId: string, fallback: () => Promise<T>) {
    return async () => {
      const current = pending.get(key);
      if (current?.id !== requestId || current.standalone) throw uncertain(requestId);
      save(key, { ...current, standalone: true });
      return fallback();
    };
  }

  function setupAttempt(op: ProvisioningOperation, selection: object): ProvisioningAttempt {
    const key = journalKey(op, selection);
    const prior = pending.get(key) ?? save(key, { id: makeId() });
    const requestId = prior.id;
    if (prior.standalone) throw uncertain(requestId);
    let current = prior;
    return {
      id: requestId,
      sealed: current.payload !== undefined,
      seal(prepared) {
        if (pending.get(key) !== current || current.payload) throw uncertain(requestId);
        current = save(key, { id: requestId, payload: journalKey(op, prepared) });
      },
      forget() {
        if (pending.get(key) === current) forget(key, requestId);
      },
    };
  }

  async function provision<K extends ProvisioningOperation>(
    op: K, selection: object, prepare: () => Promise<Omit<EngineParams<K>, "requestId">>,
  ) {
    return launches.provision(op, setupAttempt(op, selection), prepare, formatProblem);
  }

  async function note(effort: string, text: string, fallback: (requestId: string) => Promise<Note[]>): Promise<Note[]> {
    const key = journalKey("notes.append", { effort, text });
    const prior = pending.get(key);
    const { id: requestId } = prior ?? save(key, { id: makeId() });
    if (prior?.standalone) throw uncertain(requestId);
    let result: Note[];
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
