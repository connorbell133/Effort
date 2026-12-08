// opencode: nothing yet. It keeps no transcript file: its chat, commands and models come from its local HTTP service
// (opencode-chat).
import type { Harness } from "./index.ts";

export const opencode: Harness = {
  transcript: null,
  session: null,
  commands: async () => [],
  models: null,
  submitPause: 0,
};
