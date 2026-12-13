// The models and effort levels the composer's model picker offers, per harness. Picking one sends one command line
// (shared/models.ts pickCommand): Claude Code takes `/model <id>`, `/effort <level>` and `/fast on|off` on the line and
// applies them without its picker (each also saves the choice as the user's default for
// new sessions). Codex takes `/model <model>` (its docs); its list comes from ~/.codex/models_cache.json (models.ts).
import type { HarnessModel } from "../shared/effort.ts";

/** Claude Code's /model aliases, then the older models its picker lists under "More models", as /model takes them. */
export const CLAUDE_MODELS: HarnessModel[] = [
  { id: "default", label: "Default", description: "The account's recommended model" },
  { id: "opus", label: "Opus", description: "For complex work and everyday tasks" },
  { id: "sonnet", label: "Sonnet", description: "Most efficient for simpler tasks" },
  { id: "haiku", label: "Haiku", description: "Fastest for quick answers" },
  { id: "claude-opus-4", label: "Opus 4", description: "Best for everyday, complex tasks" },
  { id: "claude-sonnet-4", label: "Sonnet 4", description: "Efficient for routine tasks" },
  { id: "claude-haiku-4-5", label: "Haiku 4.5", description: "Fastest for quick answers" },
];

/** `/effort <level>`; auto leaves it to the model. As `claude --help` lists them for --effort. */
export const CLAUDE_EFFORTS = ["auto", "low", "medium", "high", "xhigh", "max"];
