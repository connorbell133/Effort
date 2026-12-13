import { readFile } from "node:fs/promises";
import type { BlockModels, HarnessModel } from "../shared/effort.ts";
import { CLAUDE_MODELS } from "./harnessModels.ts";

// What a chat block's model picker offers and shows, read per harness: its models and levels, and what the block runs
// now. Each kind's module (harness/) puts these together.

type Current = BlockModels["current"];
const NONE: Current = { model: null, effort: null, fast: null };

/** What Claude Code calls a model: "claude-opus-4-1" → "Opus 4.1", "opus" → "Opus", "Opus 4.1 (default)" → "Opus 4.1". */
export function modelLabel(model: string): string {
  const m = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(model);
  if (m) return `${m[1]![0]!.toUpperCase()}${m[1]!.slice(1)} ${m[2]}${m[3] ? `.${m[3]}` : ""}`;
  return CLAUDE_MODELS.find((x) => x.id === model && x.id !== "default")?.label ?? model.replace(/\s*\(default\)$/, "");
}

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;]*[A-Za-z]/g;

/**
 * The model, effort and fast mode a Claude Code transcript last recorded: an assistant turn's message.model, and what
 * /model, /effort and /fast printed (their local-command-stdout lines). null where it recorded none.
 */
export function claudeState(jsonl: string): Current {
  const cur: Current = { ...NONE };
  for (const line of jsonl.split("\n")) {
    if (!line.includes('"model"') && !line.includes("local-command-stdout")) continue; // most lines: skip the parse
    let d: any;
    try {
      d = JSON.parse(line);
    } catch {
      continue;
    }
    if (!d || typeof d !== "object" || d.isSidechain) continue;
    const model = d.type === "assistant" ? d.message?.model : undefined;
    if (typeof model === "string") {
      if (model !== "<synthetic>") cur.model = modelLabel(model);
      continue;
    }
    const content = d.type === "user" ? d.message?.content : d.type === "system" ? d.content : null;
    const out = typeof content === "string" ? /<local-command-stdout>([\s\S]*?)<\/local-command-stdout>/.exec(content)?.[1]?.replace(ANSI, "") : undefined;
    if (!out) continue;
    let m: RegExpExecArray | null;
    if ((m = /(?:Set model to|Kept model as) `([^`]+)`/.exec(out))) cur.model = modelLabel(m[1]!);
    else if ((m = /^(?:Set effort level to|Effort level set to) (\w+)/.exec(out))) cur.effort = m[1]!;
    else if ((m = /Fast mode (ON|OFF)/.exec(out))) {
      cur.fast = m[1] === "ON";
      const to = /model set to `([^`]+)`/.exec(out); // fast mode switches to its model
      if (to) cur.model = modelLabel(to[1]!);
    }
  }
  return cur;
}

/** The model and effort on a harness's command line (`ps -o args=`), before its `--` (the prompt). */
export function argvState(args: string, harness: BlockModels["harness"]): Current {
  const head = args.split(" -- ")[0]!;
  const flag = (re: RegExp) => re.exec(head)?.[1] ?? null;
  const model = flag(harness === "codex" ? /(?:^|\s)(?:-m|--model)[= ](\S+)/ : /(?:^|\s)--model[= ](\S+)/);
  const effort = flag(harness === "codex" ? /model_reasoning_effort=["']?(\w+)/ : /(?:^|\s)--effort[= ](\w+)/);
  return { model, effort, fast: null }; // the model as given: an alias or id, not yet a label
}

/** Claude Code's saved defaults (~/.claude/settings.json): what a session started without flags runs. */
export function claudeSettingsState(json: string): Current {
  try {
    const s = JSON.parse(json);
    return { model: typeof s?.model === "string" ? modelLabel(s.model) : null, effort: typeof s?.effortLevel === "string" ? s.effortLevel : null, fast: null };
  } catch {
    return { ...NONE };
  }
}

/** Codex's top-level `model` and `model_reasoning_effort` (~/.codex/config.toml), before its first [table]. */
export function codexConfigState(toml: string): Current {
  const top = toml.split(/^\s*\[/m)[0]!;
  const key = (k: string) => new RegExp(`^\\s*${k}\\s*=\\s*["']([^"']+)["']`, "m").exec(top)?.[1] ?? null;
  return { model: key("model"), effort: key("model_reasoning_effort"), fast: null };
}

/** Codex's model list as it caches it (~/.codex/models_cache.json): the ones its picker lists. */
export function codexCatalog(json: string, model: string | null): Pick<BlockModels, "models" | "efforts"> {
  let entries;
  try {
    entries = JSON.parse(json)?.models;
  } catch {
    // An absent or partially written cache has no model list.
  }
  if (!Array.isArray(entries)) return { models: [], efforts: [] };
  const models = entries.filter(m => m?.visibility === "list" && typeof m.slug === "string")
    .map(m => ({ id: m.slug, label: String(m.display_name ?? m.slug), description: String(m.description ?? "") }));
  const levels = entries.find(m => m?.slug === model)?.supported_reasoning_levels;
  const efforts = Array.isArray(levels) ? levels.map(l => l?.effort).filter(e => typeof e === "string") : [];
  return { models, efforts };
}

/** Per field, the first source that knows it. */
export const firstKnown = (...states: Current[]): Current => ({
  model: states.find((s) => s.model !== null)?.model ?? null,
  effort: states.find((s) => s.effort !== null)?.effort ?? null,
  fast: states.find((s) => s.fast !== null)?.fast ?? null,
});

/** The list, with the block's own model (its profile's, on its command line) added when the list lacks it. */
export function withModel(models: HarnessModel[], model: string | null, label = model): HarnessModel[] {
  if (!model || models.some((m) => m.id === model || m.label === label)) return models;
  return [...models, { id: model, label: label!, description: "The model this block was started with" }];
}

export const read = (path: string) => readFile(path, "utf8").catch(() => "");
