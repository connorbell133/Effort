// Claude Code: chat from its transcript JSONL (the SessionStart hook records the path), slash commands from its
// built-ins, skill and command folders and plugins, models from a list kept in code and what the transcript printed.
import { join } from "node:path";
import { claudeCommands, pluginDirs } from "../commands.ts";
import { CLAUDE_EFFORTS, CLAUDE_MODELS } from "../harnessModels.ts";
import { argvState, claudeSettingsState, claudeState, firstKnown, modelLabel, read, withModel } from "../models.ts";
import { readToolImage, transcriptParser } from "./claudeTranscript.ts";
import { claudeSession } from "../session.ts";
import type { Harness } from "./index.ts";

export const claude: Harness = {
  transcript: { parser: transcriptParser, image: readToolImage },
  session: claudeSession,
  submitPause: 0, // submits at once: the send echo stays as fast as it was
  commands: (b) => claudeCommands({ home: b.home, cwd: b.cwd, pluginDirs: pluginDirs(b.args) }),
  models: async (b, transcript) => {
    const started = argvState(b.args, "claude");
    const [jsonl, settings] = await Promise.all([transcript ? read(transcript) : "", read(join(b.home, ".claude/settings.json"))]);
    const label = started.model && modelLabel(started.model);
    const current = firstKnown(claudeState(jsonl), { ...started, model: label }, claudeSettingsState(settings), { model: null, effort: null, fast: false });
    return { harness: "claude", models: withModel(CLAUDE_MODELS, started.model, label), efforts: CLAUDE_EFFORTS, fast: true, current };
  },
};
