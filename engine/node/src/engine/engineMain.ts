import { parse, splitLocalScope } from "./args.ts";

const help = "Usage: rex-effort-engine serve [--daemon|--connect|--connect-only|--install|--uninstall]\n"
  + "       rex-effort-engine {supervise|transcript|touched|guard} [helper arguments]\n"
  + "       rex-effort-engine doctor EFFORT [--repair]\n"
  + "       rex-effort-engine read-serve\n"
  + "       rex-effort-engine {config|init|new|note|open|profiles|project-config|project-lead|prompt|recorder-add|scorecard|settings|tui} [--effort EFFORT] [options]";

export async function engineMain([command, ...args]: string[]) {
  switch (command) {
    case undefined:
    case "-h":
    case "--help":
      console.log(help);
      return;
    case "serve": {
      if (args.length === 1 && (args[0] === "-h" || args[0] === "--help")) return console.log(help);
      if (args.length > 1 || args.some(arg => !["--daemon", "--connect", "--connect-only", "--install", "--uninstall"].includes(arg)))
        throw Error("Unknown engine service arguments. Run rex-effort-engine --help.");
      const { flushTelemetry } = await import("../node/telemetry.ts");
      try { await (await import("./serve.ts")).serveCommand(args); }
      finally { await flushTelemetry(); }
      return;
    }
    case "harness-read": {
      const result = await (await import("./harnessReads.ts")).discoverOffline(args);
      // A model query may have opened a live Codex connection. Only this one-shot process ends here.
      process.stdout.write(JSON.stringify(result) + "\n", () => process.exit(0));
      return;
    }
    case "desktop-transcript":
      if (args.length) throw Error("Usage: rex-effort-engine desktop-transcript");
      return (await import("./desktopTranscript.ts")).serveDesktopTranscript();
    case "desktop-diagnostics": return (await import("./desktopDiagnostics.ts")).desktopDiagnostics(args);
    case "desktop-config": {
      console.log(JSON.stringify(await (await import("./desktopConfig.ts")).desktopConfig(args)));
      return;
    }
    case "desktop-read": {
      console.log(JSON.stringify(await (await import("./desktopReads.ts")).desktopRead(args)));
      return;
    }
    case "read-serve":
      if (args.length) throw Error("Usage: rex-effort-engine read-serve");
      return (await import("./readObserver.ts")).serveReadObserver();
    case "caller-delivery": return (await import("./callerDelivery.ts")).callerDeliveryMain(args);
    case "doctor": {
      const repair = args[1] === "--repair";
      if (args.length !== (repair ? 2 : 1)) throw Error("Usage: rex-effort-engine doctor EFFORT [--repair]");
      const { installedDiagnosis } = await import("./repairCommands.ts");
      console.log(JSON.stringify(await installedDiagnosis(args[0]!, repair)));
      return;
    }
    case "desktop-workflow": {
      console.log(JSON.stringify(await (await import("./desktopWorkflow.ts")).desktopWorkflow(args)));
      return;
    }
    case "desktop-hosts": {
      if (args.length !== 1) throw Error("The desktop host settings command requires connection data.");
      const { writeRoutingHosts } = await import("./routingSettings.ts");
      console.log(JSON.stringify(writeRoutingHosts(JSON.parse(args[0]!))));
      return;
    }
    case "queue-worker": {
      if (args.length !== 2 || !args[0] || !args[1]) throw Error("The private queue worker requires a config path and queued name.");
      await (await import("./queue.ts")).runQueueWorker(args[0], args[1]);
      return;
    }
    case "supervise": return (await import("./supervisor.ts")).supervisorMain(args);
    case "transcript": {
      const { effort, raw } = splitLocalScope(args);
      parse(command, raw);
      return (await import("./hookCommands.ts")).transcriptHook(effort);
    }
    case "touched": {
      const { effort, raw } = splitLocalScope(args);
      const options = parse(command, raw);
      return (await import("./hookCommands.ts")).touchHook(options, effort);
    }
    case "guard": return (await import("./guard.ts")).guardMain(args);
    case "abandon": case "capture": case "catch-up": case "changed": case "checkpoint": case "detach": case "fork":
    case "hold": case "holds": case "key": case "merge-back": case "place": case "port": case "release": case "service":
    case "switch": case "writer":
      return (await import("./localCheckoutCommands.ts")).localCheckoutCommand(command, args);
    case "send": case "ask": case "done": case "wait":
      return (await import("./localCheckoutCommands.ts")).localSignalCommand(command, args);
    case "accept": case "reject": case "queue": case "kickoff":
      return (await import("./localReviewCommands.ts")).localReviewCommand(command, args);
    case "burst":
      return (await import("./localReviewCommands.ts")).localBurstCommand(args);
    case "archived": case "blocks": case "board": case "checkouts": case "handoff": case "inbox": case "portfolio": case "tickets":
      return (await import("./localProjectionCommands.ts")).localProjectionCommand(command, args);
    case "archive": case "checks": case "close": case "pr": case "proof": case "record": case "recorded": case "record-blocked":
    case "reopen": case "retire": case "sweep":
      return (await import("./localFinishCommands.ts")).localFinishCommand(command, args);
    case "config": case "init": case "new": case "note": case "open": case "profiles": case "project-config":
    case "project-lead": case "prompt": case "recorder-add": case "scorecard": case "settings": case "tui":
      return (await import("./administration.ts")).administrationCommand(command, args);
    default: throw Error("Unknown engine command: " + command);
  }
}
