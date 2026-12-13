// The default is Whisper small.en through transcribe-cpp, in this process. Nothing
// of it is imported, and no model memory held, until the first dictation; the model is disposed after IDLE_MS. The
// model file is downloaded once on request, checked against its SHA-256, and kept under the state dir.
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Block, EffortHome } from "../../../../engine/node/src/shared/effort.ts";
import { DEFAULT_DICTATION_MODEL, type DictationState, hasSpeech, MAX_PCM_BASE64, MIN_SEGMENT_SECONDS, OLLAMA_DICTATION_PREFIX, SAMPLE_RATE } from "../../../../engine/node/src/shared/dictation.ts";
import { STATE_DIR } from "../../../../engine/node/src/adapters/effortPaths.ts";
import { requireOllamaModel, transcribeWithOllama } from "./ollamaDictation.ts";

/** The one model, pinned to a revision; never taken from a request. Weights: Apache-2.0 (the repo's model card). */
export const MODEL = {
  file: "whisper-small.en-Q8_0.gguf",
  url: "https://huggingface.co/handy-computer/whisper-small.en-gguf/resolve/ab86448a84fcc15a96a9a2216d93a8dac8427da3/whisper-small.en-Q8_0.gguf",
  sha256: "9614e6b7fda2d26018e4f268aece8ca25a83296ea0b534169a585b740bfd71ef",
  bytes: 269_674_144,
};
/** `<state dir>/models/whisper-small.en-Q8_0.gguf`: remove it to free the space; the next dictation asks again. */
export const modelPath = (root = STATE_DIR) => join(root, "models", MODEL.file);

/** At most this many waiting behind the one running; more is "this Mac is busy". */
export const MAX_WAITING = 3;
const IDLE_MS = 10 * 60_000;
/** The glossary's length: Whisper's prompt holds about 220 tokens, and the library keeps the end of a longer one. */
export const GLOSSARY_CHARS = 600;

/**
 * The PCM a request carries, checked before and after decoding: a string of base64 at most MAX_PCM_BASE64 long, only
 * base64 characters (Buffer.from skips junk silently), whole 16-bit samples, at least MIN_SEGMENT_SECONDS.
 */
export function decodePcm(b64: unknown): Float32Array {
  if (typeof b64 !== "string") throw new Error("dictate: pcm must be base64 text");
  if (b64.length > MAX_PCM_BASE64) throw new Error(`dictate: more than ${MAX_PCM_BASE64} characters (30 s)`);
  if (b64.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) throw new Error("dictate: pcm is not base64");
  const buf = Buffer.from(b64, "base64");
  const pad = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
  if (buf.length !== (b64.length / 4) * 3 - pad) throw new Error("dictate: pcm is not base64");
  if (buf.length % 2) throw new Error("dictate: pcm must be whole 16-bit samples");
  if (buf.length < MIN_SEGMENT_SECONDS * SAMPLE_RATE * 2) throw new Error(`dictate: less than ${MIN_SEGMENT_SECONDS} s of audio`);
  const ints = new Int16Array(buf.buffer, buf.byteOffset, buf.length >> 1);
  return Float32Array.from(ints, (v) => v / 32768);
}

/**
 * Whisper's prompt: "Glossary: a, b, c." from groups of terms, general first. Each term once (its last place wins), and
 * over `cap` the earliest go, so the most specific (this block's files) are kept.
 */
export function glossary(groups: (string | null | undefined)[][], cap = GLOSSARY_CHARS): string {
  const all = groups.flat().map((t) => (t ?? "").replace(/[\s,]+/g, " ").trim()).filter((t) => t.length > 1 && t.length <= 80);
  const seen = new Set<string>();
  const terms: string[] = [];
  for (let i = all.length - 1; i >= 0; i--) if (!seen.has(all[i]!)) seen.add(all[i]!), terms.unshift(all[i]!);
  while (terms.length && `Glossary: ${terms.join(", ")}.`.length > cap) terms.shift();
  return terms.length ? `Glossary: ${terms.join(", ")}.` : "";
}

/** The words an effort's board knows, general to specific: the effort, its blocks, branches, repos, then `block`'s own. */
export function boardTerms(home: Pick<EffortHome, "name" | "blocks" | "prs">, blockId: string | null): (string | null)[][] {
  const base = (p: string) => p.replace(/\/+$/, "").split("/").pop() ?? "";
  const repo = (r: string) => r.split("/").pop() ?? "";
  const own = home.blocks.find((b) => b.id === blockId);
  const other = home.blocks.filter((b) => b !== own);
  const of = (b: Block) => [b.name, b.branch, base(b.cwd), ...b.prs.map((p) => repo(p.repo))];
  return [[home.name, ...home.prs.map((p) => repo(p.repo))], other.flatMap(of), own ? of(own) : []];
}

/** Runs one job at a time, with at most MAX_WAITING behind it; more is refused at once. */
export function queue(max = MAX_WAITING) {
  let chain: Promise<unknown> = Promise.resolve();
  let count = 0;
  return <T>(job: () => Promise<T>): Promise<T> => {
    if (count > max) return Promise.reject(new Error("This Mac is busy transcribing: try again in a moment"));
    count++;
    const run = chain.then(job);
    chain = run.catch(() => {});
    return run.finally(() => count--);
  };
}

// --- the model file ---

let download: { progress: number } | null = null;
let failed: string | null = null;

/** Whether the model is here (its full size), being downloaded, or failed; start: begin the download if missing. */
export async function dictationState(start = false, root = STATE_DIR, selected = DEFAULT_DICTATION_MODEL): Promise<DictationState> {
  if (selected.startsWith(OLLAMA_DICTATION_PREFIX)) {
    try {
      await requireOllamaModel(selected.slice(OLLAMA_DICTATION_PREFIX.length));
      return { state: "ready", bytes: 0 };
    } catch (error) {
      return { state: "unavailable", bytes: 0, error: (error as Error).message };
    }
  }
  const here = await stat(modelPath(root)).then((s) => s.size === MODEL.bytes, () => false);
  if (here) return { state: "ready", bytes: MODEL.bytes };
  if (start === true && !download) void fetchModel(root);
  if (download) return { state: "downloading", progress: download.progress, bytes: MODEL.bytes };
  return failed ? { state: "error", error: failed, bytes: MODEL.bytes } : { state: "missing", bytes: MODEL.bytes };
}

/** Downloads to a .part file beside the model, hashing as it goes; renamed into place only when the SHA-256 matches. */
async function fetchModel(root: string) {
  const dest = modelPath(root);
  const part = `${dest}.part`;
  download = { progress: 0 };
  failed = null;
  try {
    await mkdir(join(root, "models"), { recursive: true });
    const res = await fetch(MODEL.url, { signal: AbortSignal.timeout(30 * 60_000) });
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
    const hash = createHash("sha256");
    let got = 0;
    const counted = Readable.fromWeb(res.body as never).on("data", (c: Buffer) => {
      hash.update(c);
      got += c.length;
      download!.progress = Math.min(1, got / MODEL.bytes);
    });
    await pipeline(counted, createWriteStream(part));
    if (got !== MODEL.bytes || hash.digest("hex") !== MODEL.sha256) throw new Error("the file did not match its checksum");
    await rename(part, dest);
  } catch (e: any) {
    failed = `Download failed: ${e?.cause?.message ?? e?.message ?? e}`;
    await rm(part, { force: true });
  } finally {
    download = null;
  }
}

// --- the model, loaded on the first dictation ---

type Model = import("transcribe-cpp").TranscribeModel;
let model: Promise<Model> | null = null;
let idle: NodeJS.Timeout | undefined;
const one = queue();

function loaded(root: string): Promise<Model> {
  model ??= import("transcribe-cpp").then((t) => t.TranscribeModel.load(modelPath(root)));
  model.catch(() => (model = null)); // a failed load is tried again next time
  return model;
}

/** Text for one segment of speech. prompt: the glossary (built here, never sent by the page). */
export function transcribe(b64: unknown, prompt: () => Promise<string>, root = STATE_DIR, selected = DEFAULT_DICTATION_MODEL): Promise<{ text: string }> {
  const pcm = decodePcm(b64);
  if (!hasSpeech(pcm)) return Promise.resolve({ text: "" });
  const words = prompt().catch(() => "");
  return one(async () => {
    if (selected.startsWith(OLLAMA_DICTATION_PREFIX)) {
      return transcribeWithOllama(selected.slice(OLLAMA_DICTATION_PREFIX.length), Buffer.from(b64 as string, "base64"), await words);
    }
    if ((await dictationState(false, root)).state !== "ready") throw new Error("The speech model is not downloaded");
    clearTimeout(idle);
    try {
      const m = await loaded(root);
      const initialPrompt = await words;
      const r = await m.transcribe(pcm, { language: "en", family: { kind: "whisper", ...(initialPrompt ? { initialPrompt } : {}) } });
      return { text: r.text.trim() };
    } finally {
      idle = setTimeout(dispose, IDLE_MS);
    }
  });
}

/** Frees the model's memory (also at quit); the next dictation loads it again. */
export function dispose() {
  clearTimeout(idle);
  const m = model;
  model = null;
  void m?.then((x) => x.dispose(), () => {});
}
