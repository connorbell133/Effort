// Files attached in the block chat. The main process saves each upload under the effort's state dir and answers its
// absolute path; the message then carries the paths, one per line, after the text. Agents read files by path, and
// Claude Code attaches an image when its path is in the message.

/** The largest file one upload takes. The HTTP bridge's body limit follows from it (base64 + JSON). */
export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "gif", "webp"]);

export function isImageName(name: string): boolean {
  const dot = name.lastIndexOf(".");
  return dot > 0 && IMAGE_EXTENSIONS.has(name.slice(dot + 1).toLowerCase());
}

/** The MIME type of an image name isImageName accepts. */
export const imageMime = (name: string) => {
  const ext = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
  return `image/${ext === "jpg" ? "jpeg" : ext}`;
};

/** The text, then each uploaded path on its own line. */
export function composeMessage(text: string, paths: readonly string[]): string {
  return [text.trim(), ...paths].filter(Boolean).join("\n");
}

/** Lines of a sent message that are upload paths (`…/rex-effort/<effort>/uploads/<block>/<file>`), and the rest. */
export function splitUploads(text: string): { text: string; paths: string[] } {
  const paths: string[] = [];
  const rest: string[] = [];
  for (const line of text.split("\n"))
    if (/^\/\S*\/rex-effort\/[^/\s]+\/uploads\/[^/\s]+\/[^/\s]+$/.test(line.trim())) paths.push(line.trim());
    else rest.push(line);
  return { text: rest.join("\n").trim(), paths };
}

/**
 * Whether a paste attaches its files instead of pasting text (t3code's shouldHandleComposerAttachmentPaste, curated):
 * files and no text, or text that is only the files' names (a Finder copy).
 */
export function pasteAttaches(fileNames: readonly string[], plainText: string): boolean {
  if (fileNames.length === 0) return false;
  const lines = plainText.split(/\r?\n/).filter((l) => l.length > 0);
  return lines.every((l) => fileNames.includes(l));
}

/** As t3code's formatAttachmentSize: KB rounded up, MB with one decimal. */
export function formatSize(bytes: number): string {
  if (bytes === 0) return "0 bytes";
  const kb = Math.max(1, Math.ceil(bytes / 1024));
  return kb < 1024 ? `${kb} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export const basename = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/**
 * Each attachment's uploaded path, uploading only those without one yet and keeping each path on its attachment as it
 * lands: a send that failed after (or between) uploads is retried with the same paths, nothing uploaded twice.
 */
export async function uploadOnce<A extends { path?: string }>(attachments: readonly A[], upload: (a: A) => Promise<string>): Promise<string[]> {
  for (const a of attachments) a.path ??= await upload(a);
  return attachments.map((a) => a.path!);
}
