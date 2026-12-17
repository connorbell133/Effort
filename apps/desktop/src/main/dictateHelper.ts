// The dictation helper a native client on this Mac (the Rune preview) runs inside the installed Effort app, so speech
// to text is this app's own (dictate.ts, unchanged): the same model file and its checks, the same glossary, queue,
// silence gate and Ollama choice. It is not part of the engine's wire. Run as
//   ELECTRON_RUN_AS_NODE=1 Effort.app/Contents/MacOS/Effort Effort.app/Contents/Resources/app/out/main/dictate-helper.js
// One JSON request per line on stdin; one answer per line on stdout, marked ANSWER so a stray native log line is
// never read as one. Answers carry the request's id and may come out of order. No audio, glossary or text is
// logged. stdin closing ends it.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_DICTATION_MODEL, MAX_PCM_BASE64, OLLAMA_DICTATION_PREFIX } from "@effort/ui/dictation";
import { dictationState, dispose, glossary, transcribe } from "./dictate.ts";
import { ollamaModels } from "./ollamaDictation.ts";

/** Bumped only for a change an older client cannot read; a client checks it in `hello`. */
export const HELPER_PROTOCOL = 1;
export const ANSWER = "@effort-dictate ";
/** The longest request: a 30 s segment's base64 and its glossary terms. */
export const MAX_LINE = MAX_PCM_BASE64 + 64 * 1024;
const MAX_GROUPS = 8;
const MAX_TERMS = 400;
const MAX_TERM = 200;
const MODEL = /^ollama\/[\w.:/-]{1,128}$/;

export type Deps = {
  transcribe: typeof transcribe;
  state: typeof dictationState;
  ollama: typeof ollamaModels;
  version: () => string | null;
};

/** The glossary's groups, general to specific, as dictate.ts's `glossary` takes them; anything else is refused. */
function terms(value: unknown): string[][] {
  if (value === undefined) return [];
  const bad = () => new Error("dictate: terms must be up to 8 lists of short strings");
  if (!Array.isArray(value) || value.length > MAX_GROUPS) throw bad();
  let count = 0;
  return value.map((group) => {
    if (!Array.isArray(group)) throw bad();
    return group.map((term) => {
      if (typeof term !== "string" || term.length > MAX_TERM || ++count > MAX_TERMS) throw bad();
      return term;
    });
  });
}

function model(value: unknown): string {
  if (value === undefined || value === DEFAULT_DICTATION_MODEL) return DEFAULT_DICTATION_MODEL;
  if (typeof value === "string" && value.startsWith(OLLAMA_DICTATION_PREFIX) && MODEL.test(value)) return value;
  throw new Error("dictate: model must be whisper or ollama/<name>");
}

/** One request's answer. Only an error's message leaves the helper. */
export async function handle(request: unknown, deps: Deps): Promise<Record<string, unknown>> {
  const r = request as Record<string, unknown> | null;
  const id = r && typeof r === "object" && Number.isSafeInteger(r.id) ? (r.id as number) : null;
  if (id === null) return { id: null, error: "dictate: a request needs a whole-number id" };
  try {
    switch (r!.op) {
      case "hello":
        return { id, ok: { protocol: HELPER_PROTOCOL, ops: ["hello", "state", "models", "transcribe"], version: deps.version() } };
      case "state":
        return { id, ok: await deps.state(r!.start === true, undefined, model(r!.model)) };
      case "models":
        return { id, ok: { default: DEFAULT_DICTATION_MODEL, ollama: await deps.ollama() } };
      case "transcribe": {
        const words = glossary(terms(r!.terms));
        return { id, ok: await deps.transcribe(r!.pcm, async () => words, undefined, model(r!.model)) };
      }
      default:
        return { id, error: "dictate: unknown op" };
    }
  } catch (error) {
    return { id, error: (error as Error).message };
  }
}

/**
 * Splits stdin into lines of at most `max` characters without holding a longer one: an overlong line is answered
 * `null` once and skipped to its end.
 */
export function lines(max: number, each: (line: string | null) => void) {
  let held = "";
  let skipping = false;
  return (chunk: string) => {
    let start = 0;
    for (let nl = chunk.indexOf("\n"); nl !== -1; nl = chunk.indexOf("\n", start)) {
      const part = chunk.slice(start, nl);
      start = nl + 1;
      if (skipping) skipping = false;
      else if (held.length + part.length > max) each(null);
      else each(held + part);
      held = "";
    }
    const rest = chunk.slice(start);
    if (skipping) return;
    if (held.length + rest.length > max) {
      held = "";
      skipping = true;
      each(null);
    } else held += rest;
  };
}

function appVersion(): string | null {
  try {
    return JSON.parse(readFileSync(join(__dirname, "../../package.json"), "utf8")).version ?? null;
  } catch {
    return null;
  }
}

export function serve(deps: Deps = { transcribe, state: dictationState, ollama: ollamaModels, version: appVersion }) {
  const reply = (answer: Record<string, unknown>) => process.stdout.write(`${ANSWER}${JSON.stringify(answer)}\n`);
  process.stdin.setEncoding("utf8");
  process.stdin.on(
    "data",
    lines(MAX_LINE, (line) => {
      if (line === null) return reply({ id: null, error: `dictate: a request is longer than ${MAX_LINE} characters` });
      if (!line.trim()) return;
      let request: unknown;
      try {
        request = JSON.parse(line);
      } catch {
        return reply({ id: null, error: "dictate: a request is not JSON" });
      }
      void handle(request, deps).then(reply);
    }),
  );
  process.stdin.on("end", () => {
    dispose();
    process.exitCode = 0;
  });
}
