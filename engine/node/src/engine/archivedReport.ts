import { constants } from "node:fs";
import { lstat, open, realpath, type FileHandle } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileLinkPath, fileRoots, MAX_FILE_BYTES, resolveAllowed } from "../adapters/fileLinkPolicy.ts";
import { checkEffort } from "../adapters/effortPaths.ts";
import { isImageName } from "../shared/attachments.ts";
import { parseJsonFile } from "../shared/damagedFile.ts";
import { engineRecord, EngineError, type EngineParams, type EngineResult } from "../shared/engineProtocol.ts";
import { effortHome, stateDir } from "./core.ts";

const noReport = () => new EngineError("operation_failed", "Archived report unavailable");

async function readExactFile<T>(path: string, signal: AbortSignal, read: (file: FileHandle) => Promise<T>) {
  signal.throwIfAborted();
  if (await realpath(path) !== path) throw noReport();
  // Reject an exchanged symlink or special file before reading anything. After reading, check
  // that the descriptor still identifies the same canonical directory entry and file version.
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const identity = await file.stat();
    const verify = async () => {
      const current = await lstat(path);
      if (!identity.isFile() || !current.isFile() || identity.dev !== current.dev || identity.ino !== current.ino
        || identity.size !== current.size || identity.mtimeMs !== current.mtimeMs
        || await realpath(path) !== path) throw noReport();
    };
    await verify();
    const value = await read(file);
    await verify();
    signal.throwIfAborted();
    return { value, size: identity.size, mtime: identity.mtime.toISOString() };
  } finally {
    await file.close();
  }
}

async function ownerJson(path: string, signal: AbortSignal) {
  const { value } = await readExactFile(path, signal, file => file.readFile({ encoding: "utf8", signal }));
  return parseJsonFile(path, value);
}

async function recordedReport({ effort, block, path }: EngineParams<"archived.report">, signal: AbortSignal) {
  const name = checkEffort(effort);
  // Address the configured effort by its bare name. Session labels and other owners' aliases
  // are never consulted, and even a configured alternate state file stays inside this effort.
  const config = await ownerJson(resolve(effortHome, "efforts", name + ".json"), signal);
  if (config.name !== undefined && config.name !== name) throw noReport();
  const stateRoot = resolve(stateDir, name);
  const recordFile = resolve(config.state ?? join(stateRoot, "state.json"));
  const inside = relative(stateRoot, recordFile);
  if (!inside || isAbsolute(inside) || inside.split(sep)[0] === "..") throw noReport();
  const state = await ownerJson(recordFile, signal);
  if (!engineRecord(state.archived) || (state.predecessors != null && !engineRecord(state.predecessors))) throw noReport();
  const matching = Object.entries(state.archived)
    .filter(([id, row]) => id === block || (engineRecord(row) && row.id === block));
  const match = matching[0];
  if (matching.length !== 1 || !match || match[0] !== block || Object.values(state.predecessors ?? {}).includes(block)) throw noReport();
  const [, row] = match;
  if (!engineRecord(row) || (row.id !== undefined && row.id !== block) || row.report !== path || typeof row.cwd !== "string"
    || (row.cwd !== "" && !isAbsolute(row.cwd)))
    throw noReport();
  return { report: row.report, cwd: row.cwd, recordFile };
}

/** A report is selected by archive identity. The expected path is an equality guard, not a path selector. */
export async function readArchivedReport(
  params: EngineParams<"archived.report">, signal: AbortSignal,
): Promise<EngineResult<"archived.report">> {
  try {
    const row = await recordedReport(params, signal);
    const roots = await fileRoots(params.effort, row.cwd, undefined, stateDir, true);
    const path = await resolveAllowed(row.report, row.cwd, roots);
    if (fileLinkPath(row.report, row.cwd) !== path || isImageName(path)) throw noReport();

    const { value: bytes, size, mtime } = await readExactFile(path, signal, async file => {
      const buffer = Buffer.alloc(MAX_FILE_BYTES);
      let count = 0;
      while (count < buffer.length) {
        signal.throwIfAborted();
        const { bytesRead } = await file.read(buffer, count, buffer.length - count, count);
        if (!bytesRead) break;
        count += bytesRead;
      }
      return buffer.subarray(0, count);
    });
    const currentRow = await recordedReport(params, signal);
    if (currentRow.cwd !== row.cwd || currentRow.recordFile !== row.recordFile || bytes.includes(0)) throw noReport();
    const truncated = size > bytes.length;
    // Permit only valid UTF-8. If the cap split a trailing character, do not show half of it.
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes, { stream: truncated });
    return { path, kind: "text", text, truncated, mtime };
  } catch {
    // Paths, raw filesystem exceptions and file content never enter a refusal.
    throw noReport();
  }
}
