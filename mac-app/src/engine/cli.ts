import { burstResultLine } from "../shared/burstResult.ts";
import { projectConfig, projectConfigUpdate, withProjectResolution } from "./projectConfig.ts";
import { readFileSync } from "node:fs";
import { flushTelemetry, traceOperation } from "../node/telemetry.ts";
import { help, parse, schema } from "./args.ts";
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
import { blockCommand, callerBlock, config, note, signal } from "./localCommands.ts";

export async function main(argv: string[]) {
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
  try {
    if (["serve", "tui", "supervise", "live"].includes(cmd)) return await execute(cmd, raw, effort);
    return await traceOperation("cli", cmd, () => withProjectResolution(() => execute(cmd, raw, effort)));
  } finally {
    await flushTelemetry();
  }
}
async function execute(cmd: string, raw: string[], effort: string) {
  const before = raw.includes("--") ? raw.slice(0, raw.indexOf("--")) : raw;
  if ((cmd === "supervise" ? raw.length === 1 : true) && before.some((s) => s === "--help" || s === "-h"))
    return console.log(help(cmd));
  const a = parse(cmd, raw);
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
  if (cmd === "live") return (await import("../main/readCli.ts")).readMain(a.args);
  if (cmd === "serve") return (await import("./serve.ts")).serveCommand(raw);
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
  if (cmd === "done" || cmd === "ask") {
    // `done` with no argument records the burst's report, and refuses while a finish check is left.
    const report = cmd === "done" && !a.text.length ? await (await import("./finish.ts")).doneDefault(cfg) : "";
    return console.log(signal(cfg, cmd, report || a.text.join(" ")));
  }
  if (cmd === "pr") return console.log((await import("./finish.ts")).openPr(cfg, a));
  if (cmd === "proof") return console.log((await import("./finish.ts")).postProof(cfg, a));
  if (cmd === "checks") {
    const r = await (await import("./finish.ts")).checksReport(cfg, a);
    if (r.left) process.exitCode = 1;
    return console.log(r.text);
  }
  if (cmd === "note") return console.log(note(cfg, a));
  if (cmd === "recorded" || cmd === "record-blocked") {
    const { recorderAnswer } = await import("./recorder.ts");
    const kind = cmd === "recorded" ? "recorded" : "record_blocked";
    return console.log(recorderAnswer(cfg, kind, a.pr, cmd === "recorded" ? a.url : a.text.join(" "), callerBlock(cfg, cmd)));
  }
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
  if (cmd === "burst" && a.check) {
    const { burstCheck } = await import("./burstCheck.ts");
    return console.log(JSON.stringify(await burstCheck(cfg, a)));
  }
  if (cmd === "burst") {
    const { tryHostBurst } = await import("./burstClient.ts");
    const result = await tryHostBurst(a, cfg);
    if (result) {
      if ("message" in result) throw Error(result.message + " Request " + result.requestId + ".");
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
  if (cmd === "wait") return console.log(await (await import("./blockControl.ts")).waitFor(cfg, a.name, a.until, a.timeout));
  if (cmd === "accept" || cmd === "reject")
    return console.log(await (await import("./verdicts.ts")).verdictCommand(cfg, cmd, a.block, a.text.join(" ")));
  if (cmd === "queue") return console.log(await (await import("./queue.ts")).queueCommand(cfg, a));
  if (cmd === "record") {
    const { findPr, requestRecording } = await import("./recorder.ts");
    const d = await (await import("./model.ts")).collect(cfg);
    return console.log(requestRecording(cfg, d, findPr(d.prs, a.pr), { recorder: a.recorder, direct: true }));
  }
  if (["hold", "release", "holds", "capture", "place", "send", "key", "port", "service"].includes(cmd))
    return console.log(await blockCommand(cmd, cfg, a, caller));
  return (await import("./model.ts")).modelCommand(cmd, raw, cfg, a);
}
