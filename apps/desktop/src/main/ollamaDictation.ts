import http from "node:http";
import { SAMPLE_RATE, type OllamaDictationModels } from "../../../../engine/node/src/shared/dictation.ts";

const BASE_URL = "http://127.0.0.1:11434";
const LOCAL_TAG = /^(?:[\w.-]+(?::\d+)?\/)?(?:[\w.-]+\/)?[\w.-]+:(?!cloud$|.*-cloud$)[\w.-]+$/i;

async function ollama(path: string, body?: FormData | string) {
  // An unpooled direct connection keeps recorded speech off environment-configured proxies.
  const encoded = body === undefined ? undefined : new Response(body);
  const bytes = encoded && Buffer.from(await encoded.arrayBuffer());
  const contentType = typeof body === "string" ? "application/json" : encoded?.headers.get("content-type");
  return new Promise<Record<string, unknown>>((resolve, reject) => {
    const request = http.request(BASE_URL + path, {
      agent: false,
      method: bytes ? "POST" : "GET",
      headers: bytes && contentType ? { "Content-Type": contentType, "Content-Length": bytes.length } : undefined,
      signal: AbortSignal.timeout(body instanceof FormData ? 120_000 : 3_000),
    }, async (response) => {
      if (response.statusCode !== 200) {
        response.resume();
        reject(Error(`Ollama request failed (HTTP ${response.statusCode})`));
        return;
      }
      try {
        const chunks: Buffer[] = [];
        for await (const chunk of response) chunks.push(chunk);
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(Error("Ollama returned an incomplete or invalid response"));
      }
    });
    request.once("error", () => reject(Error("Ollama is unavailable or did not respond in time")));
    request.end(bytes);
  });
}

async function installedTags(): Promise<string[] | null> {
  const { version } = await ollama("/api/version");
  // The 0.40 API supports multipart transcription and the explicit :local source selector.
  const parts = typeof version === "string" && /^(\d+)\.(\d+)\.\d+$/.exec(version);
  if (!parts || (Number(parts[1]) === 0 && Number(parts[2]) < 40)) return null;
  const { models } = await ollama("/api/tags");
  if (!Array.isArray(models)) throw Error("Ollama returned an invalid model list");
  return [...new Set<string>(models.flatMap((model) =>
    typeof model?.name === "string" && LOCAL_TAG.test(model.name) && !model.remote_host && !model.remote_model
      ? [model.name] : [],
  ))].sort();
}

async function supportsAudio(name: string) {
  const model = await ollama("/api/show", JSON.stringify({ model: `${name}:local` }));
  return !model.remote_host && !model.remote_model && Array.isArray(model.capabilities) && model.capabilities.includes("audio");
}

export async function ollamaModels(): Promise<OllamaDictationModels> {
  try {
    const names = await installedTags();
    if (!names) return { state: "unsupported", names: [] };
    const supported = await Promise.allSettled(names.map(supportsAudio));
    return {
      state: supported.some((result) => result.status === "rejected") ? "partial" : "ready",
      names: names.filter((_, i) => supported[i]?.status === "fulfilled" && supported[i].value),
    };
  } catch {
    return { state: "offline", names: [] };
  }
}

export async function requireOllamaModel(name: string) {
  const names = await installedTags();
  if (!names) throw Error("Ollama 0.40 or later is required for local dictation");
  if (!names.includes(name)) throw Error(`The Ollama model "${name}" is no longer installed locally`);
  if (!await supportsAudio(name)) throw Error(`The Ollama model "${name}" does not support local audio input`);
}

export async function transcribeWithOllama(name: string, pcm: Buffer, prompt: string): Promise<{ text: string }> {
  await requireOllamaModel(name);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(pcm.length + 36, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16); // PCM format block size
  header.writeUInt16LE(1, 20); // linear PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(SAMPLE_RATE, 24);
  header.writeUInt32LE(SAMPLE_RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);

  const form = new FormData();
  // The Ollama handler passes this source qualifier through to chat, which rejects remote
  // aliases even if the tag is replaced between discovery and transcription.
  form.set("model", `${name}:local`);
  form.set("file", new Blob([header, new Uint8Array(pcm)], { type: "audio/wav" }), "dictation.wav");
  if (prompt) form.set("prompt", prompt);
  const result = await ollama("/v1/audio/transcriptions", form);
  if (typeof result?.text !== "string") throw Error("Ollama returned an invalid transcription");
  return { text: result.text.trim() };
}
