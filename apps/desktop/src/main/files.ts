// Desktop preview and text discovery use the same owner-side path policy as archived report reads.
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { imageMime, isImageName, MAX_UPLOAD_BYTES } from "@effort/ui/attachments";
import type { FileText } from "@effort/ui/bridge";
import { head, isBinary, MAX_FILE_BYTES, resolveAllowed } from "./fileLinkPolicy.generated.ts";

export { fileRoots, isSecretPath, MAX_FILE_BYTES, resolveAllowed } from "./fileLinkPolicy.generated.ts";

/** The most paths one findFiles call takes. */
export const MAX_FIND = 200;

/** A file a link names: its text (the first MAX_FILE_BYTES), or an image as a data URL for a document's <img>. */
export async function readText(input: unknown, cwd: string, roots: string[], home = homedir()): Promise<FileText> {
  const path = await resolveAllowed(input, cwd, roots, home);
  const st = await stat(path);
  const mtime = st.mtime.toISOString();
  if (isImageName(path)) {
    if (st.size > MAX_UPLOAD_BYTES) throw new Error(`${input}: larger than ${MAX_UPLOAD_BYTES >> 20} MB`);
    const data = await head(path, st.size);
    return { path, kind: "image", text: `data:${imageMime(path)};base64,${data.toString("base64")}`, truncated: false, mtime };
  }
  const buf = await head(path, MAX_FILE_BYTES);
  if (isBinary(buf)) throw new Error(`${input}: not a text file`);
  return { path, kind: "text", text: buf.toString("utf8"), truncated: st.size > MAX_FILE_BYTES, mtime };
}

/** For each path: the real path when it is a text file readText would answer, else null. */
export async function findTexts(paths: unknown, cwd: string, roots: string[], home = homedir()): Promise<(string | null)[]> {
  if (!Array.isArray(paths) || paths.length > MAX_FIND) throw new Error(`paths: a list of at most ${MAX_FIND}`);
  return Promise.all(
    paths.map(async (p) => {
      try {
        const real = await resolveAllowed(p, cwd, roots, home);
        return isImageName(real) || isBinary(await head(real, 8000)) ? null : real;
      } catch {
        return null;
      }
    }),
  );
}
