import type { ChatMessage, ToolImage } from "../../shared/effort.ts";
import { jsonlParser } from "../transcript.ts";
import { IMAGE_MEDIA, readResultImage } from "../transcriptImages.ts";

// Claude Code transcript JSONL → chat. The format is internal and unversioned: never throw, and render what we
// don't recognise inside a user or assistant line as "raw". Every other line type is bookkeeping (mode, cost-state,
// attachment, snapshots, api-request-blob, …) and is skipped; so are sidechain (subagent) lines. Thinking summaries show.
// One attachment is chat: a message the human sent while the agent was mid-turn (a queued_command prompt).

type Json = Record<string, any>;

const text = (c: unknown): string =>
  typeof c === "string"
    ? c
    : Array.isArray(c)
      ? c
          .map((x) =>
            typeof x === "string" ? x : x?.type === "text" ? x.text : x?.type === "image" ? "[image]" : JSON.stringify(x),
          )
          .join("\n")
      : c == null
        ? ""
        : JSON.stringify(c);

/** The images a tool result carries, as references (ToolImage): the base64 stays in the file. */
const imageRefs = (tool: string, content: unknown): ToolImage[] =>
  Array.isArray(content)
    ? content.flatMap((x: Json, index) =>
        x?.type === "image" && x.source?.type === "base64" && typeof x.source.data === "string" && IMAGE_MEDIA.has(x.source.media_type)
          ? [{ tool, index, media: x.source.media_type as string, bytes: Math.floor((x.source.data.length * 3) / 4) }]
          : [],
      )
    : [];

/** A slash command the human sent, which Claude Code records as <command-name>/x</command-name> tags, as it was typed. */
const typed = (t: string): string => {
  const name = /<command-name>\/?(.*?)<\/command-name>/s.exec(t)?.[1];
  if (!name) return t;
  const args = /<command-args>(.*?)<\/command-args>/s.exec(t)?.[1]?.trim();
  return args ? `/${name} ${args}` : `/${name}`;
};

/**
 * What Claude Code records around a local command (/context, /model), in user or system lines, as chat: the command
 * as typed (user), its stdout/stderr without ANSI colors (output), or nothing for the caveat it prepends. undefined:
 * not a local command line.
 */
const local = (t: string): Pick<ChatMessage, "role" | "text"> | null | undefined => {
  if (/^\s*<local-command-caveat>/.test(t)) return null;
  const out = /<local-command-(?:stdout|stderr)>(.*?)<\/local-command-(?:stdout|stderr)>/s.exec(t)?.[1];
  // eslint-disable-next-line no-control-regex
  if (out !== undefined) return { role: "output", text: out.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "").replace(/^\s*\n|\s+$/g, "") };
  if (/^\s*<command-(name|message)>/.test(t)) return { role: "user", text: typed(t) };
  return undefined;
};

/** The line types that can carry chat; every other one is bookkeeping. */
const CHAT_TYPES = new Set(["user", "assistant", "system", "attachment"]);

export function parseTranscript(jsonl: string): ChatMessage[] {
  const p = transcriptParser();
  p.feed(jsonl);
  return p.out;
}

/**
 * A parser that resumes: feed it a transcript in pieces of whole lines and it appends to `out`, pairing a tool result
 * with its call from an earlier piece. feed answers the indexes in `out` of earlier messages it changed (a tool call
 * that got its result). Line numbers (ids of lines without a uuid) count across pieces, as one whole parse counts them.
 */
export function transcriptParser() {
  const out: ChatMessage[] = [];
  const tools = new Map<string, number>(); // tool_use id → index of its tool message in out, for pairing results
  return jsonlParser(out, skip, take);

  function skip(line: string) {
    // Bookkeeping lines lead with their type. Skip their potentially large payloads without parsing them.
    const lead = /^\{"type":"([\w-]+)"/.exec(line)?.[1];
    return !!lead && !CHAT_TYPES.has(lead);
  }

  function take(d: Json, n: number, changed: number[]) {
    if (d === null || typeof d !== "object" || d.isSidechain) return;
    const at = typeof d.timestamp === "string" ? d.timestamp : null;
    const base = String(d.uuid ?? `line-${n}`);
    const push = (m: Omit<ChatMessage, "at">) => out.push({ ...m, at });
    if (d.type === "system") {
      if (!d.content) return;
      const l = local(text(d.content));
      if (l !== null) push({ id: base, ...(l ?? { role: "system", text: text(d.content) }) });
      return;
    }
    const a = d.type === "attachment" ? d.attachment : null;
    if (a?.type === "queued_command" && (a.humanTurn === true || a.commandMode === "prompt")) {
      const t = text(a.prompt);
      if (t.trim()) push({ id: base, role: "user", text: t });
      return;
    }
    // Other line types are bookkeeping, some with a `message` (api-request-blob copies every request): not chat.
    if (d.type !== "user" && d.type !== "assistant") return;
    const content = d.message?.content;
    if (typeof content === "string") {
      const l = d.type === "user" ? local(content) : undefined;
      if (l !== undefined) {
        if (l) push({ id: base, ...l });
        return;
      }
      push(d.isMeta ? { id: base, role: "system", text: content } : { id: base, role: d.type, text: d.type === "user" ? typed(content) : content });
      return;
    }
    if (!Array.isArray(content)) {
      push({ id: base, role: "raw", text: JSON.stringify(d) });
      return;
    }
    content.forEach((b: Json, i: number) => {
      const id = `${base}:${i}`;
      if (b?.type === "text") {
        if (b.text) push({ id, role: d.isMeta ? "system" : d.type, text: b.text });
      } else if (b?.type === "thinking") {
        // The summary the terminal shows as it works; an empty one (redacted, signature only) has nothing to show.
        if (typeof b.thinking === "string" && b.thinking.trim()) push({ id, role: "thinking", text: b.thinking.trim() });
      } else if (b?.type === "redacted_thinking") {
        // not shown
      } else if (b?.type === "tool_use") {
        const m: ChatMessage = {
          id,
          role: "tool",
          text: String(b.name ?? "tool"),
          tool: { name: String(b.name ?? "tool"), input: JSON.stringify(b.input ?? {}, null, 2) },
          at,
        };
        if (b.id) tools.set(b.id, out.length);
        out.push(m);
      } else if (b?.type === "tool_result") {
        const i = tools.get(b.tool_use_id);
        const m = i === undefined ? undefined : out[i];
        if (m?.tool) {
          // A new object: a reader that sent the call before shows the result as a changed message.
          const images = imageRefs(String(b.tool_use_id), b.content);
          // its output, when it came (its run ends: the chat places rex-effort actions in it), references to its images
          out[i!] = { ...m, tool: { ...m.tool, output: text(b.content), done: at, ...(images.length ? { images } : {}) } };
          changed.push(i!);
        } else push({ id, role: "raw", text: JSON.stringify(b) });
      } else {
        push({ id, role: "raw", text: JSON.stringify(b) });
      }
    });
  }
}

/** A Claude tool_result carries its images in base64 source blocks. */
export function readToolImage(path: string, tool: string, index: number): Promise<string> {
  return readResultImage(path, tool, index, (d) => {
    const content = d?.message?.content;
    if (!Array.isArray(content)) return;
    const result = content.find(b => b?.type === "tool_result" && b.tool_use_id === tool);
    if (!result) return;
    const img = Array.isArray(result.content) ? result.content[index] : null;
    const src = img?.type === "image" ? img.source : null;
    return src?.type === "base64" ? { media: src.media_type, data: src.data } : null;
  });
}
