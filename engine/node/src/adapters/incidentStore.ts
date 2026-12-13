import { randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readSync, type Stats } from "node:fs";
import { open, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { acquireLock } from "../engine/core.ts";
import {
  addIncident, emptyIncidentPreview, INCIDENT_FILE_BYTES, INCIDENT_GROUP_LIMIT,
  parseIncidentPreview, type IncidentEvent, type IncidentPreview,
} from "../shared/incidents.ts";

const desktopIncidentPath = (stateDir: string) => join(stateDir, "desktop-incidents.json");
const readFlags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
const privateJournal = (info: Stats) => info.isFile() && (info.mode & 0o077) === 0 &&
  (process.getuid === undefined || info.uid === process.getuid()) && info.size > 0 && info.size <= INCIDENT_FILE_BYTES;

function parseJournal(text: string, now: number): IncidentPreview | null {
  if (text.length > INCIDENT_FILE_BYTES) return null;
  const decoded = JSON.parse(text);
  if (decoded?.version !== 1 || decoded.scope !== "desktop" || !Array.isArray(decoded.incidents)) return null;
  return parseIncidentPreview(decoded, "desktop", now);
}

/** Package-neutral read-only source for a local CLI or a diagnostic report. */
export function readDesktopIncidents(stateDir: string, now = Date.now()): IncidentPreview | null {
  try {
    const fd = openSync(desktopIncidentPath(stateDir), readFlags);
    try {
      const info = fstatSync(fd);
      if (!privateJournal(info)) return null;
      const buffer = Buffer.alloc(info.size + 1);
      const length = readSync(fd, buffer, 0, buffer.length, 0);
      return length === info.size ? parseJournal(buffer.toString("utf8", 0, length), now) : null;
    } finally { closeSync(fd); }
  } catch { return null; }
}

export function desktopIncidentStore(stateDir: string, build: string, now = Date.now) {
  const path = desktopIncidentPath(stateDir);
  let saved = emptyIncidentPreview("desktop");
  let writing = Promise.resolve();
  let waiting = 0;
  let unsaved: { event: IncidentEvent; at: number }[] = [];
  const resume = (disk: IncidentPreview) => unsaved.reduce((preview, item) => addIncident(preview, item.event, build, item.at), disk);
  const keep = (event: IncidentEvent, at: number) => { unsaved = [...unsaved, { event, at }].slice(-INCIDENT_GROUP_LIMIT); };

  async function read() {
    try {
      const file = await open(path, readFlags);
      try {
        const info = await file.stat();
        if (!privateJournal(info)) return null;
        const buffer = Buffer.alloc(info.size + 1);
        const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
        return bytesRead === info.size ? parseJournal(buffer.toString("utf8", 0, bytesRead), now()) : null;
      } finally { await file.close(); }
    } catch { return null; }
  }

  async function publish(event: IncidentEvent, at: number): Promise<boolean> {
    let updated = false;
    try {
      const release = (await acquireLock(path + ".lock", false, AbortSignal.timeout(1000)))!;
      try {
        const disk = await read();
        const current = disk ? resume(disk) : saved;
        const preview = addIncident(current, event, build, at);
        updated = preview !== current;
        if (!updated && !unsaved.length) return false;
        saved = preview;
        const tmp = join(stateDir, `.desktop-incidents-${randomUUID()}`);
        try {
          await writeFile(tmp, JSON.stringify(preview), { mode: 0o600, flag: "wx" });
          await rename(tmp, path);
          unsaved = [];
        } catch {
          await rm(tmp, { force: true }).catch(() => {});
          if (updated) keep(event, at);
        }
      } finally {
        release();
      }
    } catch {
      // Local persistence may be blocked. Diagnostics must not fail an application operation.
      const preview = addIncident(saved, event, build, at);
      updated = preview !== saved;
      saved = preview;
      if (updated) keep(event, at);
    }
    return updated;
  }

  return {
    record(event: IncidentEvent): Promise<boolean> {
      if (waiting >= INCIDENT_GROUP_LIMIT) return Promise.resolve(false);
      waiting++;
      const at = now();
      const result = writing.then(() => publish(event, at)).finally(() => { waiting--; });
      writing = result.then(() => {}, () => {});
      return result;
    },
    async preview() {
      await writing;
      const disk = await read();
      return parseIncidentPreview(disk ? resume(disk) : saved, "desktop", now());
    },
  };
}
