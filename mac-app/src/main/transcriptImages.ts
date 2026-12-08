import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";

export const IMAGE_MEDIA = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
export const IMAGE_MAX = 10 * 1024 * 1024;

/** The codec returns undefined for another tool, null for a matching non-image, or its image payload. */
export async function readResultImage(path: string, tool: string, index: number,
  extract: (record: Record<string, any>) => { media: unknown; data: unknown } | null | undefined): Promise<string> {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(tool)) throw new Error("bad tool id");
  if (!Number.isInteger(index) || index < 0 || index > 255) throw new Error("bad image index");
  const needle = JSON.stringify(tool);
  const stream = createReadStream(path);
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      if (!line.includes(needle)) continue;
      let record;
      try {
        record = JSON.parse(line);
      } catch {
        continue;
      }
      const img = extract(record);
      if (img === undefined) continue;
      if (!img || typeof img.media !== "string" || !IMAGE_MEDIA.has(img.media) || typeof img.data !== "string") throw new Error("not an image");
      if ((img.data.length * 3) / 4 > IMAGE_MAX) throw new Error("image too large");
      if (!/^[A-Za-z0-9+/=]*$/.test(img.data)) throw new Error("not base64");
      return `data:${img.media};base64,${img.data}`;
    }
  } finally {
    lines.close();
    stream.destroy();
  }
  throw new Error("no such tool result");
}
