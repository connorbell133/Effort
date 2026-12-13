import { burstResultLine } from "../shared/burstResult.ts";
import { projectConfig, projectConfigUpdate, withProjectResolution } from "./projectConfig.ts";
import { readFileSync } from "node:fs";
import { flushTelemetry, traceOperation } from "../node/telemetry.ts";
import { recordRemoteUsage, type RemoteUsageOutcome } from "../node/telemetryExport.ts";
import { help, parse, schema } from "./args.ts";
import { commandFailure, recordCommandOutcome, shouldCountCommand, type CommandOutcome } from "./commandMetrics.ts";
import {
  api,
  defaults,
  initConfig,
  loadConfig,
  loadState,
  rawBlocks,
  recordTranscript,
  scope,
  sessionId,
  sessionLabel,
  type Bag,
} from "./core.ts";
import { blockCommand, config, note } from "./localCommands.ts";

const exportOutcome: Record<CommandOutcome["outcome"], RemoteUsageOutcome> = {
  succeeded: "success", failed: "failure", denied: "failure", cancelled: "cancelled", uncertain: "unknown", unknown: "unknown",
};

type ClientCommands = { live: (args: string[]) => Promise<unknown>; serve: import("./serve.ts").ServeBridge };

export async function main(argv: string[], clients?: ClientCommands) {
  let effort = "";
  if (argv[0]?.startsWith("--effort=")) argv = ["-e", argv[0].slice(9), ...argv.slice(1)];
  if (argv[0]?.startsWith("-e") && !argv[0].startsWith("--") && argv[0].length > 2)
    argv = ["-e", argv[0].slice(2), ...argv.slice(1)];
  if (argv[0] === "-e" || argv[0] === "--effort") {
    if (!argv[1]) throw Error("-e needs an effort name or config path");
    effort = argv[1];
    argv = argv.slice(2);
  }
  const [cmd, ...raw] = argv;
  if (!cmd || cmd === "-h" || cmd === "--help") return console.log(help());
  if (!Object.hasOwn(schema, cmd)) throw Error("unknown command: " + cmd);
  const started = shouldCountCommand(cmd, raw) ? Date.now() : null;
  let outcome: CommandOutcome["outcome"] = "succeeded";
  try {
    if (["serve", "tui", "supervise", "live"].includes(cmd)) return await execute(cmd, raw, effort, clients);
    const output = await traceOperation("cli", cmd, () => withProjectResolution(() => execute(cmd, raw, effort, clients)));
    if (process.exitCode) outcome = commandFailure({ exitCode: Number(process.exitCode) });
    return output;
  } catch (error) {
    outcome = commandFailure(error);
    throw error;
  } finally {
    if (started !== null) {
      recordCommandOutcome(cmd, started, outcome);
      recordRemoteUsage(cmd, exportOutcome[outcome]);
    }
    await flushTelemetry();
  }
}
async function execute(cmd: string, raw: string[], effort: string, clients?: ClientCommands) {
  const before = raw.includes("--") ? raw.slice(0, raw.indexOf("--")) : raw;
  if ((cmd === "supervise" ? raw.length === 1 : true) && before.some((s) => s === "--help" || s === "-h"))
    return console.log(help(cmd));
  const a = parse(cmd, raw);
  if (cmd === "scorecard") return (await import("./scorecardCli.ts")).scorecardCommand(a, effort);
  if (cmd === "transcript") {
    try {
      const bid = process.env.REX_BLOCK;
      if (bid) {
        const hook = JSON.parse(readFileSync(0, "utf8"));
        const target = JSON.parse(process.env.REX_EFFORT_HOOK_TARGET || "null");
        const bound = !effort && target?.block === bid && typeof target.effort === "string" && target.effort;
        const cfg = loadConfig(bound || effort);
        if ((cfg._path || bound) && hook.session_id)
          recordTranscript(cfg, bid, hook, undefined, process.env.REX_EFFORT_GENERATION);
      }
    } catch {
      /* A SessionStart hook must stay silent even outside Rex. */
    }
    return;
  }
  if (cmd === "touched") {
    try {
      const out = await (await import("./checkoutClient.ts")).touchCheckout(a, readFileSync(0, "utf8"), effort);
      if (out) console.log(out);
    } catch {
      /* A tool hook must never stop the harness. */
    }
    return;
  }
  if (cmd === "live") {
    if (!clients) throw Error("The live command requires the Effort CLI client");
    return clients.live(a.args);
  }
  if (cmd === "serve") return (await import("./serve.ts")).serveCommand(raw, clients?.serve);
  if (cmd === "init")
    return console.log(
      initConfig(sessionLabel(sessionId(effort.endsWith(".json") || effort.includes("/") ? "" : effort))),
    );
  const global = { ...structuredClone(defaults), session: "", name: "" };
  if (cmd === "project-lead" && a.repo !== undefined && effort) throw Error("Choose either --repo or -e");
  const independent = ["portfolio", "new", "supervise"].includes(cmd) || (cmd === "project-lead" && a.repo !== undefined) || (a.glob && cmd === "settings");
  let cfg: Bag = global;
  if (!independent) {
    try {
      cfg = loadConfig(effort);
    } catch (err) {
      const unavailable =
        ((err as NodeJS.ErrnoException).code === "ENOENT" &&
          (err as NodeJS.ErrnoException).syscall?.startsWith("spawnSync rex")) ||
        (err instanceof Error && /^(rex:|not in a Rex session)/.test(err.message));
      if (!unavailable || effort || !(["profiles", "settings", "burst"].includes(cmd) || (cmd === "config" && a.glob)))
        throw err;
    }
  }
  if (cmd === "send" || cmd === "ask" || cmd === "done" || cmd === "wait")
    return console.log(await (await import("./signalClient.ts")).signalCommand(cmd, a, cfg));
  if (cmd === "pr" || cmd === "proof" || cmd === "checks" || cmd === "record" || cmd === "recorded" || cmd === "record-blocked")
    return (await import("./finishCli.ts")).finishCommand(cfg, cmd, a);
  if (cmd === "note") return console.log(note(cfg, a));
  if (cmd === "kickoff") {
    if (!cfg._path) throw Error(cfg.session + " is not a configured effort");
    const k = await import("./kickoff.ts");
    if (a.ack === undefined) return console.log(k.showKickoff(cfg, a.json));
    const { loadBurst } = await import("./burst.ts");
    return console.log(await k.ackKickoff(cfg, a.ack, loadBurst(cfg).texts));
  }
  if (cmd === "config") return console.log(config(cfg, a));
  if (cmd === "writer" || cmd === "changed") {
    if (await (await import("./checkoutClient.ts")).tryCheckoutCommand(cmd, cfg, a)) return;
    const commands = await import("./sharedCheckouts.ts");
    return console.log(await (cmd === "writer" ? commands.writerCommand : commands.changedCommand)(cfg, a));
  }
  if (cmd === "project-config") return console.log(JSON.stringify(a.update === undefined ? projectConfig(cfg) : projectConfigUpdate(cfg, JSON.parse(a.update)), null, 2));
  let caller: ReturnType<typeof scope> = null;
  if (cfg.session && !(cmd === "project-lead" && (a.inspect || a.provider)) && !["settings", "profiles", "prompt"].includes(cmd)) {
    try {
      caller = scope(cfg);
    } catch {
      /* Offline effort commands can read state and archives. */
    }
  }
  if (["hold", "release", "holds", "checkouts"].includes(cmd)
    && await (await import("./checkoutClient.ts")).tryCheckoutCommand(cmd, cfg, a)) return;
  if (cmd === "accept" || cmd === "reject")
    return console.log(await (await import("./reviewClient.ts")).cliVerdict(cfg, cmd, a.block, a.text.join(" ")));
  if (cmd === "queue") return console.log(await (await import("./reviewClient.ts")).cliQueue(cfg, a));
  if (cmd === "burst" && a.check) {
    const { burstCheck } = await import("./burstCheck.ts");
    return console.log(JSON.stringify(await burstCheck(cfg, a)));
  }
  if (cmd === "burst") {
    const { tryHostBurst } = await import("./burstClient.ts");
    const result = await tryHostBurst(a, cfg);
    if (result) {
      if ("message" in result) throw Object.assign(Error(result.message + " Request " + result.requestId + "."), {
        commandOutcome: result.phase === "failed" ? "failed" : "uncertain",
      });
      return console.log(burstResultLine(result));
    }
  }
  if (["open", "new", "project-lead", "supervise", "burst", "recorder-add", "switch", "settings", "profiles", "prompt"].includes(cmd))
    return (await import("./launch.ts")).launchCommand(cmd, a, cfg, !!effort);
  if (["fork", "checkpoint", "merge-back", "catch-up", "abandon"].includes(cmd))
    return (await import("./forks.ts")).forkCommand(cmd, a, cfg);
  if (cmd === "tui") return (await import("./boardTui.ts")).tuiCommand(cfg);
  if (cmd === "reopen") {
    const r = await (await import("./reopen.ts")).reopen(cfg, a.agent);
    return console.log(a.json ? JSON.stringify(r) : r.reopened ? `reopened ${a.agent} in ${r.block}` : `${a.agent} is still open in ${r.block}`);
  }
  if (cmd === "detach") {
    const sid = sessionId(cfg.session),
      { roles } = await import("./model.ts"),
      { spawned } = loadState(cfg);
    const moved = [];
    for (const b of roles(cfg, rawBlocks(sid, cfg))) {
      // Only blocks this effort started; a hand-started agent, server or shell stays in its window.
      if (!b.placed || !spawned[b.id] || b.wlabel === "Block" || ["cockpit", "orchestrator"].includes(b.role)) continue;
      const label = b.folder + "/" + b.name;
      api(sid, "session.set_block_label", { block_id: b.id, label });
      api(sid, "session.detach_block", { block_id: b.id });
      moved.push(label);
    }
    return console.log(moved.join("\n") || "nothing to detach");
  }
  if (["hold", "release", "holds", "capture", "place", "key", "port", "service"].includes(cmd))
    return console.log(await blockCommand(cmd, cfg, a, caller));
  return (await import("./model.ts")).modelCommand(cmd, raw, cfg, a);
}
