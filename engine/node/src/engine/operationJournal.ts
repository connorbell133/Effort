import { createHash } from "node:crypto";
import { mkdirSync, statSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { EngineError, validOperationId } from "../shared/engineProtocol.ts";
import { acquireLock, readJson, stateDir, writeJson } from "./core.ts";

export type OperationRecord<Kind extends string, Outcome> = {
  version: 1;
  operation: Kind;
  host: string;
  fingerprint: string;
  requestId: string;
  effort: string;
  createdAt: string;
  updatedAt: string;
  resources?: { session?: string; block?: string; checkout?: string; queue?: string; thread?: string };
  state?: { path: string; effort: string };
  outcome: Outcome;
};

export function operationFingerprint(input: object): string {
  const fields = Object.entries(input).sort(([a], [b]) => a.localeCompare(b));
  return createHash("sha256").update(JSON.stringify(Object.fromEntries(fields))).digest("hex");
}

export function operationJournal<Kind extends string, Outcome>(operation: Kind, folder: string, baseDirectory = stateDir) {
  type Record = OperationRecord<Kind, Outcome>;
  const directory = join(baseDirectory, folder);
  const pathOf = (id: string) => {
    if (!validOperationId(id)) throw new EngineError("invalid_request", "Invalid operation request ID.");
    return join(directory, id + ".json");
  };
  return {
    create(requestId: string, effort: string, fingerprint: string, outcome: Outcome): Record {
      const now = new Date().toISOString();
      return { version: 1, operation, host: hostname(), fingerprint, requestId, effort, createdAt: now, updatedAt: now, outcome };
    },
    read(id: string, { requireIdentity = false } = {}): Record | null {
      const path = pathOf(id);
      try {
        const record = readJson(path) as Record;
        if (record.version !== 1 || (record.operation && record.operation !== operation))
          throw Error("This operation receipt uses an unsupported format.");
        if (requireIdentity && (record.operation !== operation || typeof record.host !== "string" || !record.host))
          throw Error("This operation receipt has no owner identity.");
        // The first launch receipts predate journal metadata. Keep their identities and outcomes.
        const time = record.createdAt ?? statSync(path).mtime.toISOString();
        return { ...record, operation, host: record.host ?? hostname(), createdAt: time, updatedAt: record.updatedAt ?? time };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      }
    },
    lock(id: string) {
      const path = pathOf(id);
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      return acquireLock(path + ".lock", true);
    },
    save(record: Record) {
      writeJson(pathOf(record.requestId), { ...record, updatedAt: new Date().toISOString() });
    },
  };
}
