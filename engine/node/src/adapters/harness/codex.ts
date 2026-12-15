// Codex CLI: chat from its thread's rollout JSONL (rex-effort records the path for a Codex burst: the thread it started,
// else effort.find_rollout), its built-in slash commands, and models from its own cache and config, the one in use from
// the rollout. When the block's TUI is a client of Codex's app-server daemon, sends and the picker go over the daemon
// (codexLive.ts); else they are typed and read from files, as before.
import { join } from "node:path";
import { codexCommands } from "../commands.ts";
import { argvState, codexConfigState, codexCatalog, firstKnown, read, withModel } from "../models.ts";
import type { Harness } from "./index.ts";
import { codexSession } from "../session.ts";
import { createCodexLive, SERVER, TYPED } from "./codexLive.ts";
import { readRolloutImage, rolloutModel, rolloutParser } from "./rollout.ts";

/** Codex takes effort on its /model line only ("Use '--reasoning=<level>'"), daemon client or not. */
const EFFORT_LINE = "/model {model} --reasoning={effort}";

export const codexHarness = (live: ReturnType<typeof createCodexLive>): Harness => ({
  transcript: { parser: rolloutParser, image: readRolloutImage },
  session: codexSession,
  // An Enter within about 120 ms of a burst of input is a newline in its composer: the text would sit unsent.
  submitPause: 300,
  commands: (b) => codexCommands(b.home, b.cwd),
  server: {
    readiness: live.readiness,
    send: live.send,
    live: async (home, session) => ((await live.watch(home, session)) ? live.liveOf(session) : { approvals: [], text: null }),
    approve: live.approve,
    onChange: live.onChange,
  },
  models: async (b, transcript, session) => {
    // The TUI a client of the daemon: the daemon's list and the thread's model and effort now; picks are typed as
    // `/model <id> --reasoning=<level>`, which the TUI applies to the thread (no request sets them outside a turn).
    const server = session ? await live.models(b.home, session) : null;
    // Only server.live owns thread/resume. A catalog read can run in a short-lived compatibility process.
    if (server) return { harness: "codex", ...server, effortLine: EFFORT_LINE, fast: false, channel: SERVER };
    const [cache, config, jsonl] = await Promise.all([
      read(join(b.home, ".codex/models_cache.json")),
      read(join(b.home, ".codex/config.toml")),
      transcript ? read(transcript) : "",
    ]);
    const ran = rolloutModel(jsonl); // what the thread's last turn ran on: a /model since start shows here first
    const current = firstKnown({ ...ran, fast: null }, argvState(b.args, "codex"), codexConfigState(config));
    const { models, efforts } = codexCatalog(cache, current.model);
    return { harness: "codex", models: withModel(models, current.model), efforts, effortLine: EFFORT_LINE, fast: false, current, channel: TYPED };
  },
});

export const codex = codexHarness(createCodexLive());
