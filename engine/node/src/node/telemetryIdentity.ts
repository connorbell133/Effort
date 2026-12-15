import { randomBytes, randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, linkSync, mkdirSync, openSync, readSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { effortState } from "../adapters/effortPaths.ts";

function readSeed(path: string): Buffer {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const info = fstatSync(fd);
    const seed = Buffer.alloc(32);
    if (!info.isFile() || info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0
      || info.size !== seed.length || readSync(fd, seed) !== seed.length)
      throw Error("Invalid telemetry publisher key.");
    return seed;
  } finally { closeSync(fd); }
}

export function loadTelemetryPublisherSeed(state = effortState()) {
  const path = join(state, "telemetry-publisher.key");
  try { return readSeed(path); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
  mkdirSync(state, { recursive: true, mode: 0o700 });
  const temporary = join(state, ".telemetry-publisher-" + randomUUID());
  try {
    writeFileSync(temporary, randomBytes(32), { mode: 0o600, flag: "wx" });
    try { linkSync(temporary, path); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  } finally { rmSync(temporary, { force: true }); }
  return readSeed(path);
}

