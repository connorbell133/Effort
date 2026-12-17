import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { MIN_SEGMENT_SECONDS, SAMPLE_RATE } from "@effort/ui/dictation";
import { ANSWER, HELPER_PROTOCOL, MAX_LINE, handle, lines, type Deps } from "./dictateHelper.ts";

const fake = (over: Partial<Deps> = {}): Deps & { calls: unknown[][] } => {
  const calls: unknown[][] = [];
  return {
    calls,
    transcribe: (async (pcm: unknown, prompt: () => Promise<string>, _root?: string, selected?: string) => {
      calls.push(["transcribe", pcm, await prompt(), selected]);
      return { text: "hello" };
    }) as Deps["transcribe"],
    state: (async (start?: boolean, _root?: string, selected?: string) => {
      calls.push(["state", start, selected]);
      return { state: "missing", bytes: 1 };
    }) as Deps["state"],
    ollama: async () => ({ state: "offline", names: [] }),
    version: () => "9.9.9",
    ...over,
  };
};

test("hello names the protocol, the ops and the app's version", async () => {
  assert.deepEqual(await handle({ id: 1, op: "hello" }, fake()), {
    id: 1, ok: { protocol: HELPER_PROTOCOL, ops: ["hello", "state", "models", "transcribe"], version: "9.9.9" },
  });
});

test("a transcription gets dictate.ts's glossary from the client's terms, and whisper unless an Ollama model is named", async () => {
  const deps = fake();
  const answer = await handle({ id: 2, op: "transcribe", pcm: "AAAA", terms: [["Atlas"], ["fix-login", "Atlas"], ["src/app.ts"]] }, deps);
  assert.deepEqual(answer, { id: 2, ok: { text: "hello" } });
  assert.deepEqual(deps.calls[0], ["transcribe", "AAAA", "Glossary: fix-login, Atlas, src/app.ts.", "whisper"]);
  await handle({ id: 3, op: "transcribe", pcm: "AAAA", model: "ollama/gemma3n:e2b" }, deps);
  assert.equal(deps.calls[1]![3], "ollama/gemma3n:e2b");
  await handle({ id: 4, op: "state", start: true }, deps);
  assert.deepEqual(deps.calls[2], ["state", true, "whisper"]);
});

test("bad requests are refused by message, with no audio or terms in it", async () => {
  const deps = fake();
  assert.deepEqual(await handle({ op: "hello" }, deps), { id: null, error: "dictate: a request needs a whole-number id" });
  assert.deepEqual(await handle({ id: 5, op: "speak" }, deps), { id: 5, error: "dictate: unknown op" });
  assert.match((await handle({ id: 6, op: "transcribe", pcm: "AAAA", model: "../../etc" }, deps)).error as string, /model must be/);
  assert.match((await handle({ id: 7, op: "transcribe", pcm: "AAAA", terms: [[1]] }, deps)).error as string, /terms must be/);
  const many = [Array.from({ length: 401 }, (_, i) => `t${i}`)];
  assert.match((await handle({ id: 8, op: "transcribe", pcm: "AAAA", terms: many }, deps)).error as string, /terms must be/);
  assert.equal(deps.calls.length, 0);
  const thrown = fake({ transcribe: (() => { throw new Error("dictate: pcm is not base64"); }) as never });
  assert.deepEqual(await handle({ id: 9, op: "transcribe", pcm: "secret!" }, thrown), { id: 9, error: "dictate: pcm is not base64" });
});

test("lines splits across chunks and skips an overlong line once, whole", () => {
  const got: (string | null)[] = [];
  const feed = lines(5, (l) => got.push(l));
  feed("ab");
  feed("c\nde\n");
  feed("123456789");
  feed("0123\nok\n");
  feed("toolong\nfine\n");
  assert.deepEqual(got, ["abc", "de", null, "ok", null, "fine"]);
});

test("the helper process answers in its framing, on its own state, and ends with stdin", async () => {
  const state = mkdtempSync(join(tmpdir(), "dictate-helper-"));
  const helper = spawn(process.execPath, [join(import.meta.dirname, "dictateHelperMain.ts")], {
    env: { ...process.env, REX_EFFORT_STATE: state }, stdio: ["pipe", "pipe", "pipe"],
  });
  try {
    const answers = new Map<unknown, Record<string, unknown>>();
    const waiting = new Map<unknown, (a: Record<string, unknown>) => void>();
    createInterface({ input: helper.stdout }).on("line", (line) => {
      assert.ok(line.startsWith(ANSWER), line);
      const a = JSON.parse(line.slice(ANSWER.length));
      answers.set(a.id, a);
      waiting.get(a.id)?.(a);
    });
    const ask = (request: Record<string, unknown> | string) => new Promise<Record<string, unknown>>((done) => {
      const id = typeof request === "string" ? null : request.id;
      waiting.set(id, done);
      helper.stdin.write(`${typeof request === "string" ? request : JSON.stringify(request)}\n`);
    });
    assert.equal(((await ask({ id: 1, op: "hello" })).ok as { protocol: number }).protocol, HELPER_PROTOCOL);
    assert.deepEqual(await ask({ id: 2, op: "state" }), { id: 2, ok: { state: "missing", bytes: 269_674_144 } });
    // Silence never reaches the model, so it answers without one.
    const silence = Buffer.alloc(Math.ceil(MIN_SEGMENT_SECONDS * SAMPLE_RATE) * 2).toString("base64");
    assert.deepEqual(await ask({ id: 3, op: "transcribe", pcm: silence }), { id: 3, ok: { text: "" } });
    const loud = Buffer.from(Int16Array.from({ length: SAMPLE_RATE }, (_, i) => (i % 40 < 20 ? 8000 : -8000)).buffer).toString("base64");
    assert.deepEqual(await ask({ id: 4, op: "transcribe", pcm: loud }), { id: 4, error: "The speech model is not downloaded" });
    assert.deepEqual(await ask("not json"), { id: null, error: "dictate: a request is not JSON" });
    assert.match((await ask("x".repeat(MAX_LINE + 1))).error as string, /longer than/);
    assert.equal(((await ask({ id: 5, op: "hello" })).ok as { protocol: number }).protocol, HELPER_PROTOCOL, "still serving after a refusal");
    helper.stdin.end();
    const code = await new Promise((done) => helper.once("exit", done));
    assert.equal(code, 0);
  } finally {
    helper.kill();
    rmSync(state, { recursive: true, force: true });
  }
});
