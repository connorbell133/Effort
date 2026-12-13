import type { ChatMessage, ToolImage } from "../../shared/effort.ts";
import { jsonlParser } from "../transcript.ts";
import { IMAGE_MEDIA, readResultImage } from "../transcriptImages.ts";

// Codex CLI rollout JSONL (~/.codex/sessions/YYYY/MM/DD/rollout-<time>-<thread>.jsonl) → chat. Each line is
// {timestamp, ordinal, type, payload}. The chat is the thread's items, as Codex records each one when it completes
// (event_msg item_completed: UserMessage, AgentMessage, Reasoning, CommandExecution, FileChange, McpToolCall, …), the
// shape its app-server serves too. response_item lines repeat them for the model and are skipped, except a tool call and
// its output: the only place a viewed image's bytes are, and the row of an exec script that made no item (interrupted).
// A turn interrupted, a compaction and an error are system rows. A command shows when it ends: no line says it started.
// Unknown line and item types never throw: they render as "raw", as Claude Code's unknown content does.

type Json = Record<string, any>;

/** Line types that are bookkeeping: skipped unparsed. response_item is parsed only for a call output with an image. */
const SKIP = new Set(["session_meta", "turn_context", "token_usage_record", "world_state", "inter_agent_communication_metadata", "compacted"]);
const LEAD = /^\{"timestamp":"[^"]*",(?:"ordinal":\d+,)?"type":"([\w-]+)"/;

const ms = (n: unknown) => (typeof n === "number" ? new Date(n).toISOString() : null);
const texts = (content: unknown): string =>
  Array.isArray(content)
    ? content
        .map((x: Json) => (typeof x?.text === "string" ? x.text : x?.type === "local_image" || x?.type === "image" ? `[image${x.path ? `: ${x.path}` : ""}]` : ""))
        .filter(Boolean)
        .join("\n")
    : typeof content === "string"
      ? content
      : "";
/** A command as Codex ran it: the script of `zsh -lc <script>`, else its words. */
const commandOf = (c: unknown) =>
  Array.isArray(c) ? (c.length === 3 && /^-l?c$/.test(String(c[1])) ? String(c[2]) : c.map(String).join(" ")) : String(c ?? "");
const json = (o: unknown) => JSON.stringify(o ?? {}, null, 2);

export function parseRollout(jsonl: string): ChatMessage[] {
  const p = rolloutParser();
  p.feed(jsonl);
  return p.out;
}

/**
 * A resuming parser with the same contract as transcript.ts's transcriptParser: whole lines in, rows appended to `out`,
 * the indexes of earlier rows it changed back (a row that got its images when its tool call's output came).
 */
export function rolloutParser() {
  const out: ChatMessage[] = [];
  let callFrom = 0; // out.length when the last tool call started: the rows its output's images belong to
  let script: { id: string; input: string; at: string | null } | null = null; // the last exec call: a row if it made none
  return jsonlParser(out, skip, take);

  function skip(line: string) {
    const lead = LEAD.exec(line)?.[1];
    return (!!lead && SKIP.has(lead)) || (lead === "response_item" && !/"type"\s*:\s*"(custom_tool_call|function_call|custom_tool_call_output|function_call_output)"/.test(line));
  }

  function take(d: Json, n: number, changed: number[]) {
    const at = typeof d.timestamp === "string" ? d.timestamp : null;
    const p: Json = d.payload ?? {};
    if (d.type === "response_item") return call(p, at, changed);
    if (d.type !== "event_msg") {
      if (!SKIP.has(d.type)) out.push({ id: `line-${n}`, role: "raw", text: JSON.stringify(d), at });
      return;
    }
    if (p.type === "item_completed") return item(p.item ?? {}, p, at, n);
    if (p.type === "turn_aborted") out.push({ id: `line-${n}`, role: "system", text: p.reason === "interrupted" ? "Interrupted" : `Turn ended: ${p.reason ?? "aborted"}`, at });
    else if (p.type === "error" || p.type === "stream_error") out.push({ id: `line-${n}`, role: "system", text: `Error: ${p.message ?? json(p)}`, at });
    // a turn that failed (an unsupported model, a lost connection) ends with its error
    else if (p.type === "task_complete" && p.error) out.push({ id: `line-${n}`, role: "system", text: `Error: ${p.error.message ?? json(p.error)}`, at });
    // every other event (task_started, task_complete, token_count, thread_settings_applied, …) is bookkeeping
  }

  /** A tool call starts (rows from here are its), or its output arrives with the images its rows viewed. */
  function call(p: Json, at: string | null, changed: number[]) {
    if (p.type === "custom_tool_call" || p.type === "function_call") {
      callFrom = out.length;
      script = p.name === "exec" && typeof p.call_id === "string" ? { id: p.call_id, input: String(p.input ?? ""), at } : null;
      return;
    }
    if (!/_call_output$/.test(p.type) || typeof p.call_id !== "string") return;
    // An exec script that ran no command, edit or view (interrupted, or JavaScript only): the script is the row.
    if (script?.id === p.call_id && !out.slice(callFrom).some((m) => m.tool)) {
      const output = typeof p.output === "string" ? p.output : texts(p.output);
      out.push({ id: p.call_id, role: "tool", text: "exec", tool: { name: "exec", input: json({ command: script.input }), output, done: at }, at: script.at });
    }
    if (!Array.isArray(p.output)) return;
    const images: ToolImage[] = p.output.flatMap((x: Json, index: number) => {
      const m = typeof x?.image_url === "string" ? /^data:([\w/+.-]+);base64,/.exec(x.image_url) : null;
      return x?.type === "input_image" && m && IMAGE_MEDIA.has(m[1]!)
        ? [{ tool: p.call_id, index, media: m[1]!, bytes: Math.floor(((x.image_url.length - m[0].length) * 3) / 4) }]
        : [];
    });
    if (!images.length) return;
    // One image to each image view the call made, in order; the rest to its last tool row.
    const rows = [];
    for (let i = callFrom; i < out.length; i++) if (out[i]!.tool) rows.push(i);
    const views = rows.filter((i) => out[i]!.tool!.name === "view_image");
    const give = (i: number, imgs: ToolImage[]) => {
      const m = out[i]!;
      out[i] = { ...m, tool: { ...m.tool!, images: [...(m.tool!.images ?? []), ...imgs] } };
      changed.push(i);
    };
    views.forEach((i, k) => images[k] && give(i, [images[k]!]));
    const rest = images.slice(views.length);
    if (!rest.length) return;
    if (rows.length) give(rows[rows.length - 1]!, rest);
    else out.push({ id: `image-${p.call_id}`, role: "tool", text: "image", tool: { name: "image", input: "{}", done: null, images: rest }, at: null });
  }

  function item(it: Json, p: Json, lineAt: string | null, n: number) {
    const id = String(it.id ?? `line-${n}`);
    const at = ms(p.started_at_ms) ?? lineAt;
    const done = ms(p.completed_at_ms) ?? lineAt;
    const tool = (name: string, input: unknown, output?: string, suffix = "") =>
      out.push({ id: id + suffix, role: "tool", text: name, tool: { name, input: typeof input === "string" ? input : json(input), ...(output !== undefined ? { output } : {}), done }, at });
    switch (it.type) {
      case "UserMessage": {
        const t = texts(it.content);
        if (t.trim()) out.push({ id, role: "user", text: t, at: lineAt });
        return;
      }
      case "AgentMessage": {
        const t = texts(it.content);
        if (t.trim()) out.push({ id, role: "assistant", text: t, at: lineAt });
        return;
      }
      case "Reasoning": {
        // Codex keeps a summary only when asked for one; raw reasoning is not shown.
        const t = (Array.isArray(it.summary_text) ? it.summary_text.join("\n\n") : "").trim();
        if (t) out.push({ id, role: "thinking", text: t, at: lineAt });
        return;
      }
      case "CommandExecution": {
        const ran = it.status === "declined" ? "(declined)" : String(it.aggregated_output ?? "");
        const exit = typeof it.exit_code === "number" && it.exit_code !== 0 ? `\n(exit ${it.exit_code})` : "";
        return tool("shell", { command: commandOf(it.command), ...(it.cwd ? { cwd: String(it.cwd).replace(/^file:\/\//, "") } : {}) }, ran + exit);
      }
      case "FileChange": {
        // One row per file, as Claude Code's Edit / Write: its path, and the diff (or the content of a new file).
        const changes = it.changes && typeof it.changes === "object" ? Object.entries(it.changes as Json) : [];
        changes.forEach(([path, c]: [string, Json], i) =>
          tool(
            "apply_patch",
            { path, change: c?.type ?? "update", ...(c?.move_path ? { move_path: c.move_path } : {}) },
            String(c?.unified_diff ?? c?.content ?? "") + (it.status === "failed" && it.stderr ? `\n${it.stderr}` : ""),
            `:${i}`,
          ),
        );
        return;
      }
      case "McpToolCall": {
        const r = it.result ?? {};
        const o = texts(r.content) || (it.error ? json(it.error) : "");
        return tool(`mcp__${it.server ?? "mcp"}__${it.tool ?? "tool"}`, it.arguments ?? {}, it.status === "failed" && !o ? "(failed)" : o);
      }
      case "ImageView":
        return tool("view_image", { path: String(it.path ?? "").replace(/^file:\/\//, "") }, "");
      case "Extension":
        return tool(String(it.kind ?? "extension"), { ...(it.query ? { query: it.query } : {}), ...(it.action ? { action: it.action } : {}) }, it.results ? json(it.results) : "");
      case "CollabAgentToolCall":
        return tool(`agent_${it.tool ?? "call"}`, { receivers: it.receiver_agents ?? it.receiver_thread_ids ?? [] }, it.agents_states ? json(it.agents_states) : "");
      case "SubAgentActivity":
        // started / completed / interrupted; each message between agents ("interacted") is not a chat row
        if (it.kind !== "interacted") out.push({ id, role: "system", text: `Agent ${it.agent_path ?? it.agent_thread_id ?? ""} ${it.kind ?? ""}`.trim(), at: lineAt });
        return;
      case "ContextCompaction":
        out.push({ id, role: "system", text: "Context compacted", at: lineAt });
        return;
      default:
        out.push({ id, role: "raw", text: JSON.stringify(it), at: lineAt });
    }
  }
}

/** The model and reasoning effort the thread's last turn ran on (its last turn_context line). */
export function rolloutModel(jsonl: string): { model: string | null; effort: string | null } {
  let model: string | null = null;
  let effort: string | null = null;
  for (const l of jsonl.split("\n")) {
    if (LEAD.exec(l)?.[1] !== "turn_context") continue;
    try {
      const p = JSON.parse(l).payload ?? {};
      if (typeof p.model === "string") model = p.model;
      effort = typeof p.effort === "string" ? p.effort : effort;
    } catch {
      // a broken line: the next one
    }
  }
  return { model, effort };
}

/** A Codex tool output carries its images as data URLs in input_image entries. */
export function readRolloutImage(path: string, tool: string, index: number): Promise<string> {
  return readResultImage(path, tool, index, (d) => {
    const p = d?.payload;
    if (p?.call_id !== tool || !/_call_output$/.test(p.type) || !Array.isArray(p.output)) return;
    const x = p.output[index];
    const m = x?.type === "input_image" && typeof x.image_url === "string" ? /^data:([\w/+.-]+);base64,([\s\S]*)$/.exec(x.image_url) : null;
    return m ? { media: m[1], data: m[2] } : null;
  });
}
