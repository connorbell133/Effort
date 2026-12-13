import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import http from "node:http";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { MAX_PCM_BASE64, SAMPLE_RATE } from "../../../../engine/node/src/shared/dictation.ts";
import { boardTerms, decodePcm, dictationState, glossary, MODEL, modelPath, queue, transcribe } from "./dictate.ts";
import { ollamaModels } from "./ollamaDictation.ts";

const pcm = (seconds: number, level = 0.3) => {
  const b = Buffer.alloc(Math.round(seconds * SAMPLE_RATE) * 2);
  for (let i = 0; i < b.length / 2; i++) b.writeInt16LE(Math.round(Math.sin(i / 5) * level * 32767), i * 2);
  return b.toString("base64");
};

test("decodePcm takes whole 16-bit samples of base64, 0.3 to 30 s", () => {
  const out = decodePcm(pcm(1));
  assert.equal(out.length, SAMPLE_RATE);
  assert.ok(Math.abs(out[5]! - Math.sin(1) * 0.3) < 1e-3);
  assert.equal(decodePcm(pcm(30)).length, 30 * SAMPLE_RATE);
});

test("decodePcm refuses what is not PCM before it decodes", () => {
  assert.throws(() => decodePcm(42), /base64 text/);
  assert.throws(() => decodePcm("A".repeat(MAX_PCM_BASE64 + 4)), /30 s/);
  assert.throws(() => decodePcm(pcm(30.1)), /30 s/);
  assert.throws(() => decodePcm(pcm(0.2)), /less than 0.3 s/);
  assert.throws(() => decodePcm(Buffer.alloc(16001).toString("base64")), /whole 16-bit/);
  const junk = pcm(1).split("");
  junk[100] = "!";
  assert.throws(() => decodePcm(junk.join("")), /not base64/);
  assert.throws(() => decodePcm(pcm(1).slice(1)), /not base64/); // not a multiple of 4
  assert.throws(() => decodePcm(`${pcm(1).slice(0, -4)}A=A=`), /not base64/);
});

test("silence is answered empty without the model; a missing model is said", async () => {
  const root = await mkdtemp(join(tmpdir(), "dictate-"));
  assert.deepEqual(await transcribe(pcm(2, 0), async () => ""), { text: "" });
  await assert.rejects(transcribe(pcm(2), async () => "", root), /not downloaded/);
});

test("dictationState: missing, then ready only at the model's full size", async () => {
  const root = await mkdtemp(join(tmpdir(), "dictate-"));
  assert.deepEqual(await dictationState(false, root), { state: "missing", bytes: MODEL.bytes });
  await mkdir(dirname(modelPath(root)), { recursive: true });
  await writeFile(modelPath(root), "short");
  assert.equal((await dictationState(false, root)).state, "missing");
  assert.ok(MODEL.url.startsWith("https://huggingface.co/") && /^[0-9a-f]{64}$/.test(MODEL.sha256));
});

test("glossary: each term once, specific last, cut from the front at the cap", () => {
  assert.equal(glossary([["Mac app", "rex-effort"], ["rex-effort", "bridge.ts"]]), "Glossary: Mac app, rex-effort, bridge.ts.");
  assert.equal(glossary([[" a,b ", "", null, "x"]]), "Glossary: a b.");
  assert.equal(glossary([[]]), "");
  const long = glossary([Array.from({ length: 100 }, (_, i) => `term${i}`), ["ChatComposer.tsx"]], 120);
  assert.ok(long.length <= 120);
  assert.ok(long.endsWith(", ChatComposer.tsx."));
  assert.ok(!long.includes("term0,"));
});

test("boardTerms: the effort, the other blocks, then the block's own", () => {
  const block = (id: string, name: string, cwd: string, branch: string | null) =>
    ({ id, name, cwd, branch, prs: [{ repo: "o/rex-effort" }] }) as never;
  const home = { name: "Mac app", prs: [{ repo: "o/rex-effort" }], blocks: [block("b1", "dictate", "/w/rex-effort-dictate", "dictate"), block("b2", "sample-worker", "/w/x", null)] } as never;
  assert.deepEqual(boardTerms(home, "b1"), [["Mac app", "rex-effort"], ["sample-worker", null, "x", "rex-effort"], ["dictate", "dictate", "rex-effort-dictate", "rex-effort"]]);
  assert.deepEqual(boardTerms(home, null)[2], []);
});

test("queue: one at a time, a bounded wait, then busy", async () => {
  const q = queue(1);
  const order: number[] = [];
  let release!: () => void;
  const first = q(() => new Promise<void>((r) => (release = r)).then(() => order.push(1)));
  const second = q(async () => order.push(2));
  await assert.rejects(q(async () => 3), /busy/);
  release();
  await Promise.all([first, second]);
  assert.deepEqual(order, [1, 2]);
  await q(async () => order.push(4)); // room again
  await assert.rejects(q(() => Promise.reject(new Error("boom"))), /boom/);
  await q(async () => order.push(5)); // a failed job does not stop the queue
  assert.deepEqual(order, [1, 2, 4, 5]);
});

test("Ollama discovery and dictation use a local audio-capable model and the original PCM", async (t) => {
  const audio = pcm(1);
  const tag = "speech-model:latest";
  const tags = [tag, "chat:latest", "speaker:latest", "remote:latest"];
  let installed = true;
  let uploads = 0;
  let version = "0.40.21";
  let responseCode = 200;
  let received: { model: FormDataEntryValue | null; wav: Buffer } | undefined;
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    let result: object;
    switch (req.url) {
      case "/api/version":
        result = { version };
        break;
      case "/api/tags":
        result = { models: installed ? tags.map((name) => ({ name })) : [] };
        break;
      case "/api/show": {
        const { model } = JSON.parse(body.toString());
        result = model === `${tag}:local` ? { capabilities: ["completion", "audio"] }
          : model === "remote:latest:local" ? { capabilities: ["audio"], remote_host: "https://example.com" }
          : { capabilities: [model === "speaker:latest:local" ? "speech" : "completion"] };
        break;
      }
      case "/v1/audio/transcriptions": {
        uploads++;
        const form = await new Response(body, { headers: { "content-type": req.headers["content-type"]! } }).formData();
        received = { model: form.get("model"), wav: Buffer.from(await (form.get("file") as File).arrayBuffer()) };
        res.statusCode = responseCode;
        result = { text: " Synthetic speech. " };
        break;
      }
      default:
        res.statusCode = 404;
        result = {};
    }
    res.end(JSON.stringify(result));
  }).listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const { port } = server.address() as { port: number };
  const request = http.request;
  t.mock.method(http, "request", (url: string, options: http.RequestOptions, cb: (response: http.IncomingMessage) => void) => {
    assert.match(url, /^http:\/\/127\.0\.0\.1:11434\//);
    assert.equal(options.agent, false);
    return request(url.replace(":11434/", `:${port}/`), options, cb);
  });

  const id = `ollama/${tag}`;
  assert.deepEqual(await ollamaModels(), { state: "ready", names: [tag] });
  assert.deepEqual(await transcribe(audio, async () => "", undefined, id), { text: "Synthetic speech." });
  assert.equal(received?.model, `${tag}:local`);
  const wav = received!.wav;
  assert.equal(wav.toString("ascii", 0, 4), "RIFF");
  assert.equal(wav.toString("ascii", 8, 12), "WAVE");
  assert.equal(wav.readUInt16LE(22), 1);
  assert.equal(wav.readUInt32LE(24), SAMPLE_RATE);
  assert.equal(wav.readUInt16LE(34), 16);
  assert.equal(wav.readUInt32LE(40), wav.length - 44);
  assert.deepEqual(wav.subarray(44), Buffer.from(audio, "base64"));
  await assert.rejects(transcribe(audio, async () => "", undefined, "ollama/remote:latest"), /local audio input/);
  await assert.rejects(transcribe(audio, async () => "", undefined, "ollama/chat:latest"), /audio input/);
  responseCode = 302;
  await assert.rejects(transcribe(audio, async () => "", undefined, id), /HTTP 302/);
  version = "0.39.0";
  assert.deepEqual(await ollamaModels(), { state: "unsupported", names: [] });
  version = "0.40.21";
  installed = false;
  assert.deepEqual(await ollamaModels(), { state: "ready", names: [] });
  await assert.rejects(transcribe(audio, async () => "", undefined, id), /no longer installed/);
  await new Promise<void>((resolve) => server.close(() => resolve()));
  assert.deepEqual(await ollamaModels(), { state: "offline", names: [] });
  await assert.rejects(transcribe(audio, async () => "", undefined, id), /Ollama.*unavailable/);
  assert.equal(uploads, 2);
});
