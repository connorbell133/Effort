/** A JSON file rex-effort keeps that no longer parses, or holds something other than an object. Names the file. */
export class DamagedFileError extends Error {
  readonly path: string;
  readonly reason: string;
  constructor(path: string, reason: string, message = path + " is damaged: " + reason) {
    super(message);
    this.name = "DamagedFileError";
    this.path = path;
    this.reason = reason;
  }
}

/** Parse a file's text, naming the file when it is not JSON. */
export function parseJsonFile(path: string, text: string): any {
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new DamagedFileError(path, (e as Error).message);
  }
}
