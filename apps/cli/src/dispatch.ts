import { existsSync } from "node:fs";
import { commandMetadata } from "./commandMetadata.ts";
import { runShell, type ShellInvocation } from "./shell/run.ts";
import { runTerminal, terminalOperation } from "./terminal.ts";
import { provisioningRead, runProvisioningRead } from "./provisioningReads.ts";
import { configurationRead, isConfigurationRead, runConfigurationRead } from "./configurationReads.ts";
import { initSelection, runEffortInit } from "./effortInit.ts";
import { runSignal, signalOperation } from "./signals.ts";
import { manualQueueEdit, runQueueEdit } from "./queueEdits.ts";
import { manualQueueStartName, runManualQueueStart } from "./queueStart.ts";
import { runSnapshot, snapshotOperation } from "./snapshots.ts";
import { runCheckout, usesCheckout } from "./checkout.ts";
import { runCleanup, usesCleanup } from "./cleanup.ts";
import { projectEditOperation, runProjectEdits } from "./projectEdits.ts";
import { withOfflineDoctor } from "./shell/offlineDoctor.ts";
import { withService } from "./shell/service.ts";
import { runBurst, supportsBurst } from "./burst.ts";
import { reviewCommand, runReview } from "./review.ts";

const hostedFinishCommands = new Set(["pr", "checks", "proof"]);
const finishCommands = new Set([...hostedFinishCommands, "record", "recorded", "record-blocked"]);
const installed = existsSync(new URL("../cli-artifact.json", import.meta.url));

async function loadCliEngine() {
  try {
    return await import("./localEngine.ts");
  } catch (error) {
    if (installed || !(error instanceof Error) || (error as NodeJS.ErrnoException).code !== "ERR_MODULE_NOT_FOUND") throw error;
    if (error.message.startsWith("Cannot find package '@effort/client-ts' imported from ")) return;
    // A source link may exist before either of the public SDK entry points has been built.
    const { url } = error as Error & { url?: string };
    if (url && ["@effort/client-ts", "@effort/client-ts/node"].some(entry => {
      try { return import.meta.resolve(entry) === url; } catch { return false; }
    })) return;
    throw error;
  }
}

type Compatibility = (invocation: ShellInvocation, callerOwnedFinish?: boolean) => Promise<void>;

const unavailable: Compatibility = async invocation => {
  throw Error("The " + invocation.command + " command requires the Effort compatibility installation.");
};

async function runOwnerCommand(invocation: ShellInvocation, cleanup: boolean, legacy: Compatibility) {
  const options = invocation.options();
  if (!options) return;
  const cwd = process.cwd();
  const explicit = /[/\\]/.test(invocation.effort) || invocation.effort.endsWith(".json") ||
    process.env.REX_EFFORT_DIRECT_ENGINE === "1";
  const fileProof = invocation.command === "proof" && !/^https?:\/\//.test(String(options.target));
  if (explicit || fileProof) return legacy(invocation, !cleanup);
  const callerGitEnvironment = Object.keys(process.env).some(key => /^(?:GH_|GITHUB_|GIT_|SSH_|XDG_CONFIG_HOME$)/.test(key));
  if (callerGitEnvironment && (!cleanup || invocation.command === "sweep")) return legacy(invocation, !cleanup);

  const engine = await loadCliEngine();
  if (!engine) return legacy(invocation, !cleanup);
  return engine.withCliEngine(async (client, waitFor) => {
    const caller = engine.terminalCaller(invocation.effort);
    const needsLiveCaller = caller.block || (!caller.effort && caller.session);
    const hostedFinish = hostedFinishCommands.has(invocation.command);
    if (needsLiveCaller && !hostedFinish) await waitFor("checkout.run");
    // The owner can verify live membership through Rex even while its background link is down.
    const canAwaitCaller = needsLiveCaller && hostedFinish && client.connectionState() === "rex-down";
    const selected = await client.requestEngine("caller.resolve", caller).catch(async error => {
      if (!canAwaitCaller || !(error instanceof engine.EngineError) || error.code !== "operation_failed") throw error;
      // Give a starting Rex instance the existing connection budget, then retry only the caller read.
      try { await waitFor("checkout.run"); } catch { throw error; }
      return client.requestEngine("caller.resolve", caller);
    });
    if (!selected) throw Error("Select a configured effort with -e before running this command.");
    if (cleanup) return runCleanup(invocation, options, client, selected.effort, waitFor, selected.block || process.env.REX_EFFORT_BY);
    const { runDelivery } = await import("./delivery.ts");
    return runDelivery(invocation, options, client, selected, cwd, () => legacy(invocation, true), waitFor);
  });
}

async function dispatch(invocation: ShellInvocation, legacy: Compatibility) {
  if (invocation.command === "live") {
    const options = invocation.options();
    if (options) await (await import("./read.ts")).readMain(options.args as string[]);
    return;
  }
  if (installed && invocation.command === "init") {
    if (!invocation.options()) return;
    const selection = initSelection(invocation.effort);
    if (!selection) return legacy(invocation);
    const engine = await loadCliEngine();
    if (!engine) return legacy(invocation);
    const handled = await invocation.withInterruption(signal => engine.withCliEngine(
      (client, waitFor) => runEffortInit(selection, invocation, client, waitFor, signal),
      { operation: "call", signal },
    ));
    if (!handled) return legacy(invocation);
    return;
  }
  // The source adapter owns command reporting including parse failures. Keep that path intact.
  if (installed && (invocation.command === "project-lead" || isConfigurationRead(invocation.command))) {
    const options = invocation.options();
    if (!options) return;
    const project = provisioningRead(invocation, options);
    const config = configurationRead(invocation, options);
    if (!project && !config) return legacy(invocation);
    const engine = await loadCliEngine();
    if (!engine) return legacy(invocation);
    // Host-only inspection never starts a daemon or requires a live Rex session.
    return invocation.withInterruption(signal => engine.withCliEngine(
      client => project ? runProvisioningRead(project, invocation, client, signal)
        : runConfigurationRead(config!, invocation, client, signal),
      { startIfNeeded: false, operation: project?.op ?? config!.op, signal },
    ));
  }
  const cleanup = usesCleanup(invocation.command);
  if (cleanup || finishCommands.has(invocation.command)) return runOwnerCommand(invocation, cleanup, legacy);
  const terminal = invocation.command === "capture" || invocation.command === "key";
  const queue = invocation.command === "queue";
  const verdict = invocation.command === "accept" || invocation.command === "reject";
  const burst = invocation.command === "burst";
  const signal = signalOperation(invocation.command);
  const project = invocation.command === "note" || invocation.command === "project-config";
  const read = ["board", "inbox", "portfolio", "handoff"].includes(invocation.command)
    || (installed && invocation.command === "checkouts");
  if ((!read && !terminal && !queue && !verdict && !burst && !signal && !project && !usesCheckout(invocation.command)) || /[/\\]/.test(invocation.effort) || invocation.effort.endsWith(".json")) {
    return legacy(invocation);
  }
  const options = invocation.options();
  if (!options) return;
  if (burst && !supportsBurst(options)) return legacy(invocation);
  const review = reviewCommand(invocation.command, options);
  const queueEdit = queue ? manualQueueEdit(options) : undefined;
  if (queue && !review && !queueEdit && !manualQueueStartName(options)) return legacy(invocation);
  const terminalOp = terminalOperation(invocation.command, options);
  if (terminal && !terminalOp) return legacy(invocation);
  const operation = review?.op ?? (queue ? queueEdit?.op ?? "queue.start" : terminalOp ?? signal ?? projectEditOperation(invocation.command, options));
  const snapshot = snapshotOperation(invocation.command, options);
  const env = process.env;
  if ((read && !snapshot) || (project && !operation) ||
      ((read || operation) && env.REX_EFFORT_DIRECT_ENGINE === "1") ||
      ((signal === "signal.ask" || signal === "signal.done") && !env.REX_BLOCK) ||
      (signal === "block.sendLocal" && env.REX_EFFORT_BY && !["app", "engine"].includes(env.REX_EFFORT_BY)))
    return legacy(invocation);
  const engine = await loadCliEngine();
  if (!engine) return legacy(invocation);
  if (operation) {
    let handled: boolean;
    let enteredSelection = false;
    try {
      handled = await invocation.withInterruption(abort =>
        engine.withCliEngine(async (client, waitFor) => {
          if (queueEdit && !client.ready("board")) return false;
          // Caller discovery is read-only. Stop this private socket on interruption.
          const cancel = () => client.stop();
          abort.addEventListener("abort", cancel, { once: true });
          let selected;
          try {
            if (terminalOp) await waitFor("terminal.resolve");
            if (project && !invocation.effort) await waitFor("checkout.run");
            const caller = project && invocation.effort ? { effort: invocation.effort } : engine.terminalCaller(invocation.effort);
            selected = await client.requestEngine("caller.resolve", caller, abort);
          } catch (error) {
            abort.throwIfAborted();
            throw error;
          } finally {
            abort.removeEventListener("abort", cancel);
          }
          if (!selected) return false;
          if (review) {
            enteredSelection = true;
            await runReview(invocation, review, client, selected.effort, waitFor, abort, env);
            return true;
          }
          if (queueEdit && env.REX_BLOCK && selected.block !== env.REX_BLOCK) return false;
          await waitFor(operation);
          if (terminalOp) {
            enteredSelection = true;
            return runTerminal(terminalOp, invocation, options, client, selected.effort, abort);
          }
          if (queueEdit) {
            // An older owner can decline the write, but the compatibility path would reselect by name.
            enteredSelection = true;
            await runQueueEdit(invocation, queueEdit, client, selected.effort, abort, env);
          } else if (operation === "queue.start") {
            enteredSelection = true;
            await runManualQueueStart(invocation, options, client, selected.effort, abort);
          } else if (signal) await runSignal(signal, invocation, options, client, selected.effort, env, abort);
          else await runProjectEdits(invocation, options, client, selected.effort, { signal: abort });
          return true;
        }, { startIfNeeded: installed && !queueEdit && terminalOp !== "terminal.capture", operation, signal: abort }));
    } catch (error) {
      if (enteredSelection) throw error;
      if (installed && (error as NodeJS.ErrnoException).code === "ENOENT")
        throw Error("Install rex-effort-engine on PATH or start the Effort engine before running this command.", { cause: error });
      if (!installed && engine.canUseLegacyPath(error)) return legacy(invocation);
      throw error;
    }
    if (!handled) return legacy(invocation);
    return;
  }
  if (snapshot) {
    let handled: boolean;
    try {
      handled = await engine.withCliEngine(async client => {
        if (snapshot === "portfolio") return runSnapshot(invocation, options, client);
        const selected = await client.requestEngine("caller.resolve", engine.terminalCaller(invocation.effort));
        return !!selected && runSnapshot(invocation, options, client, selected.effort);
      }, { startIfNeeded: false, operation: snapshot });
    } catch (error) {
      if (!installed && engine.canUseLegacyPath(error)) return legacy(invocation);
      throw error;
    }
    if (!handled) return legacy(invocation);
    return;
  }
  let enteredWorkflow = false;
  try {
    return await engine.withCliEngine(async (client, waitFor) => {
      const operation = burst ? (options.check ? "burst.check" : "burst.create") : "checkout.run";
      // An ambient Rex block makes caller resolution consult the live session and its blocks.
      await waitFor(operation);
      const selected = await client.requestEngine("caller.resolve", engine.terminalCaller(invocation.effort));
      if (selected) await waitFor(operation);
      enteredWorkflow = true;
      if (!selected) {
        if (installed) throw Error("Select a configured effort with -e.");
        return legacy(invocation);
      }
      if (burst) {
        if (!await runBurst(invocation, options, client, selected.effort)) return legacy(invocation);
        return;
      }
      return runCheckout(invocation, options, client, selected.effort, {
        cwd: process.cwd(), block: selected.block, actor: process.env.REX_EFFORT_BY,
      });
    });
  } catch (error) {
    // Only capability discovery and local startup can precede a compatible dispatch.
    const code = (error as NodeJS.ErrnoException).code;
    if (!enteredWorkflow && installed && code === "ENOENT")
      throw Error("Install rex-effort-engine on PATH or start the Effort engine before running this command.", { cause: error });
    if (!enteredWorkflow && !installed && ["unsupported_version", "unsupported_operation", "unavailable_before_dispatch", "ENOENT"].includes(code ?? "")) {
      return legacy(invocation);
    }
    throw error;
  }
}

export function runCli(args: string[], compatibility: Compatibility = unavailable) {
  const legacy = installed ? unavailable : compatibility;
  return runShell(args, commandMetadata, request =>
    withOfflineDoctor(request, invocation => withService(invocation, command => dispatch(command, legacy))));
}
