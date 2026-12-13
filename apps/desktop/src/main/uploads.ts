import { mkdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import { imageMime, isImageName, MAX_UPLOAD_BYTES } from "../../../../engine/node/src/shared/attachments.ts";

import { STATE_DIR } from "../../../../engine/node/src/adapters/effortPaths.ts";

/** One path segment: no separators, no dotfiles, nothing a shell or a message would split on. */
export function safeName(name: string): string {
  const base = name.slice(Math.max(name.lastIndexOf("/"), name.lastIndexOf("\\")) + 1);
  const s = base.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[.-]+/, "").replace(/-+$/, "");
  if (s.length <= 100) return s || "file";
  const dot = s.lastIndexOf(".");
  const ext = dot > 0 && s.length - dot <= 10 ? s.slice(dot) : "";
  return s.slice(0, 100 - ext.length) + ext;
}

/** The folder a block's uploads go to: `block:00000004-…` → `00000004`. */
export function uploadDir(effort: string, blockId: string, root = STATE_DIR): string {
  const short = safeName(blockId.replace(/^block:/, "").slice(0, 8));
  return join(root, safeName(effort), "uploads", short);
}

/** Decodes and writes one upload; answers its absolute path. Refuses files over MAX_UPLOAD_BYTES; never overwrites. */
export async function saveUpload(effort: string, blockId: string, name: string, base64: string, root = STATE_DIR) {
  if (typeof base64 !== "string" || base64.length > Math.ceil(MAX_UPLOAD_BYTES / 3) * 4)
    throw new Error(`${name}: larger than ${MAX_UPLOAD_BYTES >> 20} MB`);
  const bytes = Buffer.from(base64, "base64");
  if (bytes.length > MAX_UPLOAD_BYTES) throw new Error(`${name}: larger than ${MAX_UPLOAD_BYTES >> 20} MB`);
  const dir = uploadDir(effort, blockId, root);
  await mkdir(dir, { recursive: true });
  const local = new Date(Date.now() - new Date().getTimezoneOffset() * 60_000); // the stamp in local time
  const stamp = local.toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
  const file = safeName(name);
  for (let n = 1; ; n++) {
    const path = join(dir, n === 1 ? `${stamp}-${file}` : `${stamp}-${n}-${file}`);
    try {
      await writeFile(path, bytes, { flag: "wx" });
      return path;
    } catch (e: any) {
      if (e?.code !== "EEXIST") throw e;
    }
  }
}

/** True when `path` is a file in some effort's uploads: `<root>/<effort>/uploads/<block>/<file>`. */
export function isUploadPath(path: string, root = STATE_DIR): boolean {
  const rel = relative(resolve(root), resolve(path));
  const parts = rel.split(sep);
  return !rel.startsWith("..") && parts.length === 4 && parts[1] === "uploads" && !parts.some((p) => p.startsWith("."));
}

/** An uploaded image as a data URL, for the chat's thumbnails. Only images inside the uploads dirs (symlinks resolved). */
export async function readUpload(path: string, root = STATE_DIR): Promise<string> {
  const real = await realpath(path);
  if (!isUploadPath(real, await realpath(root)) || !isImageName(real)) throw new Error(`not an uploaded image: ${path}`);
  if ((await stat(real)).size > MAX_UPLOAD_BYTES) throw new Error(`too large: ${path}`);
  return `data:${imageMime(real)};base64,${(await readFile(real)).toString("base64")}`;
}
