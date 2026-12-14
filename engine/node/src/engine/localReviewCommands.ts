import { parse, splitLocalScope } from "./args.ts";
import { burstResultLine } from "../shared/burstResult.ts";
import { observeCliCommand } from "./cliOutcome.ts";
import { scope } from "./core.ts";
import { loadInvocationConfig } from "./repairCommands.ts";

type LocalReview = "accept" | "reject" | "queue" | "kickoff";

export async function localReviewCommand(command: LocalReview, args: string[]) {
  const { effort, raw } = splitLocalScope(args);
  await observeCliCommand(command, raw, async () => {
    const options = parse(command, raw);
    const cfg = loadInvocationConfig(command, options, effort);
    if (command === "kickoff") {
      if (!cfg._path) throw Error(cfg.session + " is not a configured effort");
      const { showKickoff, ackKickoff } = await import("./kickoff.ts");
      if (options.ack === undefined) return console.log(showKickoff(cfg, options.json));
      const { loadBurst } = await import("./burst.ts");
      return console.log(await ackKickoff(cfg, options.ack, loadBurst(cfg).texts));
    }
    if (cfg.session) try { scope(cfg); } catch { /* Review can use previously observed state. */ }
    const { cliVerdict, cliQueue } = await import("./reviewClient.ts");
    return console.log(await (command === "queue"
      ? cliQueue(cfg, options) : cliVerdict(cfg, command, options.block, options.text.join(" "))));
  });
}

export async function localBurstCommand(args: string[]) {
  const { effort, raw } = splitLocalScope(args);
  await observeCliCommand("burst", raw, async () => {
    const options = parse("burst", raw);
    const cfg = loadInvocationConfig("burst", options, effort);
    if (cfg.session) try { scope(cfg); } catch { /* An effort may need a new Rex session. */ }
    if (options.check) return console.log(JSON.stringify(await (await import("./burstCheck.ts")).burstCheck(cfg, options)));
    const result = await (await import("./burstClient.ts")).tryHostBurst(options, cfg);
    if (result) {
      if ("message" in result) throw Object.assign(Error(result.message + " Request " + result.requestId + "."), {
        commandOutcome: result.phase === "failed" ? "failed" : "uncertain",
      });
      return console.log(burstResultLine(result));
    }
    return (await import("./launch.ts")).launchCommand("burst", options, cfg, !!effort);
  });
}
