import type { DiffFile } from "../shared/effort.ts";

export const MAX_FILE_LINES = 3000;
const MAX_TOTAL_BYTES = 3 << 20;
const MAX_FILES = 500;

const escapes: Record<string, string> = { a: "\x07", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v", '"': '"', "\\": "\\" };

function gitPath(value: string): string {
  if (!value.startsWith('"') || !value.endsWith('"')) return value;
  return value.slice(1, -1).replace(/(?:\\[0-7]{3})+|\\[abfnrtv"\\]/g, escape => {
    if (escape.length === 2) return escapes[escape[1]!]!;
    return Buffer.from(escape.slice(1).split("\\").map(byte => parseInt(byte, 8))).toString("utf8");
  });
}

function fileOf(chunk: string): DiffFile {
  const lines = chunk.split("\n");
  if (lines.at(-1) === "") lines.pop();
  const first = lines.findIndex(line => line.startsWith("@@ "));
  const header = first < 0 ? lines : lines.slice(0, first);
  const field = (prefix: string) => header.find(line => line.startsWith(prefix))?.slice(prefix.length).replace(/\t$/, "") ?? null;
  const side = (prefix: string) => {
    const value = field(prefix);
    return value === null || value === "/dev/null" ? null : gitPath(value).slice(2);
  };
  const rename = field("rename from ");
  const destination = field("rename to ");
  let oldPath = rename === null ? side("--- ") : gitPath(rename);
  let newPath = destination === null ? side("+++ ") : gitPath(destination);
  if (oldPath === null && newPath === null) {
    // For binary and mode-only diffs, the two sides of a non-rename header name the same path.
    const paths = lines[0]!.slice("diff --git ".length);
    oldPath = newPath = gitPath(paths.slice(0, (paths.length - 1) / 2)).slice(2);
  }
  const status: DiffFile["status"] = header.some(line => line.startsWith("new file mode"))
    ? "added"
    : header.some(line => line.startsWith("deleted file mode"))
      ? "deleted"
      : rename !== null ? "renamed" : "modified";

  let additions = 0;
  let deletions = 0;
  let keptThrough = first;
  if (first >= 0) {
    for (let i = first; i < lines.length; i++) {
      const line = lines[i]!;
      if (line.startsWith("+")) additions++;
      else if (line.startsWith("-")) deletions++;
      else if (line.startsWith("@@ ") && i - first <= MAX_FILE_LINES) keptThrough = i;
    }
    if (lines.length - first <= MAX_FILE_LINES) keptThrough = lines.length;
  }
  return {
    path: (status === "deleted" ? oldPath : newPath) ?? oldPath ?? "",
    old_path: status === "renamed" ? oldPath : null,
    status,
    additions,
    deletions,
    binary: header.some(line => line.startsWith("Binary files ") || line === "GIT binary patch"),
    patch: keptThrough > first ? lines.slice(0, keptThrough).join("\n") + "\n" : "",
    truncated: first >= 0 && keptThrough < lines.length,
  };
}

export function parseBlockDiffPatch(text: string): DiffFile[] {
  return text.split(/^(?=diff --git )/m)
    .filter(chunk => chunk.startsWith("diff --git "))
    .map(fileOf)
    .filter(file => ![file.path, file.old_path].some(path => path?.toLowerCase().split("/").includes(".jj")));
}

export function capBlockDiffFiles(files: DiffFile[]): { files: DiffFile[]; note: string | null } {
  const sorted = files.slice().sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  let budget = MAX_TOTAL_BYTES;
  const kept = sorted.slice(0, MAX_FILES).map(file => {
    const bytes = Buffer.byteLength(file.patch);
    if (bytes <= budget) {
      budget -= bytes;
      return file;
    }
    budget = 0;
    return { ...file, patch: "", truncated: true };
  });
  const notes = [
    files.length > MAX_FILES ? `${files.length - MAX_FILES} more files not listed.` : "",
    kept.some(file => file.truncated) ? "Some files are too large to show in full." : "",
  ].filter(Boolean);
  return { files: kept, note: notes.length ? notes.join(" ") : null };
}
