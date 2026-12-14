import { parse } from "./args.ts";

const help = "Usage: rex-effort-engine serve [--daemon|--connect|--connect-only|--install|--uninstall]\n"
  + "       rex-effort-engine {supervise|transcript|touched|guard} [helper arguments]\n"
  + "       rex-effort-engine doctor EFFORT\n"
  + "       rex-effort-engine read-serve";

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
      return (await import("./serve.ts")).serveCommand(args);
    }
    case "harness-read": {
      const result = await (await import("./harnessReads.ts")).discoverOffline(args);
      // A model query may have opened a live Codex connection. Only this one-shot process ends here.
      process.stdout.write(JSON.stringify(result) + "\n", () => process.exit(0));
      return;
    }
    case "desktop-read": {
      console.log(JSON.stringify(await (await import("./desktopReads.ts")).desktopRead(args)));
      return;
    }
    case "read-serve":
      if (args.length) throw Error("Usage: rex-effort-engine read-serve");
      return (await import("./readObserver.ts")).serveReadObserver();
    case "doctor": {
      if (args.length !== 1) throw Error("Usage: rex-effort-engine doctor EFFORT");
      const { installedDiagnosis } = await import("./repairCommands.ts");
      console.log(JSON.stringify(await installedDiagnosis(args[0]!)));
      return;
    }
    case "queue-worker": {
      if (args.length !== 2 || !args[0] || !args[1]) throw Error("The private queue worker requires a config path and queued name.");
      await (await import("./queue.ts")).runQueueWorker(args[0], args[1]);
      return;
    }
    case "supervise": return (await import("./supervisor.ts")).supervisorMain(args);
    case "transcript":
      parse(command, args);
      return (await import("./hookCommands.ts")).transcriptHook();
    case "touched": {
      const options = parse(command, args);
      return (await import("./hookCommands.ts")).touchHook(options);
    }
    case "guard": return (await import("./guard.ts")).guardMain(args);
    default: throw Error("Unknown engine command: " + command);
  }
}
