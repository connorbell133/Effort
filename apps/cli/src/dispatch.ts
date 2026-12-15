import { existsSync } from "node:fs";
import { commandMetadata } from "./commandMetadata.ts";
import { commandRoutes } from "./commandRoutes.ts";
import { runShell, type ShellInvocation } from "./shell/run.ts";
import { runTerminal, terminalOperation } from "./terminal.ts";
import { provisioningRead, runProvisioningRead } from "./provisioningReads.ts";
import { configurationRead, runConfigurationRead } from "./configurationReads.ts";
import { initSelection, runEffortInit } from "./effortInit.ts";
import { runSignal, signalOperation } from "./signals.ts";
import { manualQueueEdit, queueEditUnavailable, runQueueEdit } from "./queueEdits.ts";
import { manualQueueStartName, runManualQueueStart } from "./queueStart.ts";
import { runSnapshot, snapshotOperation } from "./snapshots.ts";
import { runCheckout } from "./checkout.ts";
import { runCleanup } from "./cleanup.ts";
import { projectEditOperation, runProjectEdits } from "./projectEdits.ts";
import { withOfflineDoctor } from "./shell/offlineDoctor.ts";
import { withService } from "./shell/service.ts";
import { localSetup, withSetup } from "./shell/setup.ts";
import { execPrivateEngine, fallBackFromRefusal, installEngineMessage, privateEffortArgs, runPrivateEngine } from "./shell/privateEngine.ts";
import { runBurst, runRichBurst, supportsBurst, usesCallerBurst } from "./burst.ts";
import { reviewCommand, runReview } from "./review.ts";

const hostedFinishCommands = new Set(["pr", "checks", "proof"]);
const callerReads = new Set(["terminal.capture", "notes", "project.config", "kickoff.read", "queue.list", "signal.wait"]);
const selectEffort = "Select a configured effort with -e before running this command.";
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

function canRunOffline(engine: NonNullable<Awaited<ReturnType<typeof loadCliEngine>>>, error: unknown, requireOwnerCapability = false) {
  const code = (error as NodeJS.ErrnoException)?.code;
  return engine.canUseLegacyPath(error) && code !== "unsupported_version" && !(requireOwnerCapability && code === "unsupported_operation");
}

async function runOwnerCommand(invocation: ShellInvocation, options: Record<string, unknown>, cleanup: boolean,
  explicit: boolean, startIfNeeded: boolean) {
  const cwd = process.cwd();
  const fileProof = invocation.command === "proof" && !/^https?:\/\//.test(String(options.target));
  const callerGitEnvironment = Object.keys(process.env).some(key => /^(?:GH_|GITHUB_|GIT_|SSH_|XDG_CONFIG_HOME$)/.test(key));
  const scoped = async () => (await import("./callerDelivery.ts")).runCallerDelivery(invocation, options, cleanup, cwd);
  const engine = await loadCliEngine();
  if (!engine) return runPrivateEngine(invocation, [invocation.command, ...privateEffortArgs(invocation)]);
  if (explicit || fileProof || callerGitEnvironment) return scoped();
  let enteredWorkflow = false;
  return engine.withCliEngine(async (client, waitFor) => {
    const caller = engine.terminalCaller(invocation.effort);
    const needsLiveCaller = caller.block || (!caller.effort && caller.session);
    const hostedFinish = hostedFinishCommands.has(invocation.command);
    if (needsLiveCaller && !hostedFinish) await waitFor("checkout.run");
    enteredWorkflow = true;
    // The owner can verify live membership through Rex even while its background link is down.
    const canAwaitCaller = needsLiveCaller && hostedFinish && client.connectionState() === "rex-down";
    const selected = await client.requestEngine("caller.resolve", caller).catch(async error => {
      if (!canAwaitCaller || !(error instanceof engine.EngineError) || error.code !== "operation_failed") throw error;
      // Give a starting Rex instance the existing connection budget, then retry only the caller read.
      try { await waitFor("checkout.run"); } catch { throw error; }
      return client.requestEngine("caller.resolve", caller);
    });
    if (!selected) throw Error(selectEffort);
    if (cleanup) return runCleanup(invocation, options, client, selected.effort, waitFor, selected.block || process.env.REX_EFFORT_BY);
    const { runDelivery } = await import("./delivery.ts");
    return runDelivery(invocation, options, client, selected, cwd, scoped, waitFor);
  }, { startIfNeeded }).catch(error => {
    if (!enteredWorkflow && (canRunOffline(engine, error, true) || (error as NodeJS.ErrnoException).code === "ENOENT"))
      return fallBackFromRefusal(error, scoped);
    throw error;
  });
}

async function runOffline(invocation: ShellInvocation) {
  if (invocation.command === "live") {
    const options = invocation.options();
    if (options) await (await import("./read.ts")).readMain(options.args as string[]);
    return;
  }
  return withOfflineDoctor(invocation, request => withService(request, command => withSetup(command, async () => {
    throw Error("No CLI route for " + invocation.command);
  })));
}

async function dispatch(invocation: ShellInvocation) {
  const route = commandRoutes[invocation.command as keyof typeof commandRoutes];
  if (!route) throw Error("No CLI route for " + invocation.command);
  if (route.owner === "local") return runOffline(invocation);

  const options = invocation.options();
  if (!options) return;
  const env = process.env;
  const explicitFile = /[/\\]/.test(invocation.effort) || invocation.effort.endsWith(".json");
  const direct = env.REX_EFFORT_DIRECT_ENGINE === "1";
  const explicit = explicitFile || direct;
  const { handler } = route;
  const startIfNeeded = route.owner === "bootstrap" && (installed || handler === "tui");

  if (handler === "touch") {
    const fallback = () => runPrivateEngine(invocation, ["touched", ...privateEffortArgs(invocation)]);
    // An explicit selector belongs to the private helper. Preserve stdin for hooks with no owner.
    if (invocation.effort || direct) return fallback();
    const engine = await loadCliEngine();
    if (!engine || !engine.hasCliOwnerSocket()) return fallback();
    const { runTouched } = await import("./touched.ts");
    return runTouched(invocation, !!options.check, engine.withCliEngine);
  }
  if (handler === "tui") {
    if (!process.stdin.isTTY || !process.stdout.isTTY) throw Error("tui needs an interactive terminal");
    const fallback = () => execPrivateEngine(["tui", ...privateEffortArgs(invocation)], {
      ...process.env, REX_EFFORT_DIRECT_ENGINE: "1",
    });
    if (explicit) return fallback();
    const engine = await loadCliEngine();
    if (!engine) return fallback();
    const handled = await engine.withCliEngine(async client => {
      const selected = await client.requestEngine("caller.resolve", engine.terminalCaller(invocation.effort));
      if (!selected) return false;
      const { runBoardTui } = await import("./boardTui.ts");
      await runBoardTui(client, selected.effort);
      return true;
    }, { operation: "board.details", keepOwner: true, startIfNeeded });
    if (!handled) return fallback();
    return;
  }
  if (handler === "init") {
    const selection = initSelection(invocation.effort);
    if (!selection) return localSetup(invocation);
    const engine = await loadCliEngine();
    if (!engine) return localSetup(invocation);
    try {
      const handled = await invocation.withInterruption(signal => engine.withCliEngine(
        (client, waitFor) => runEffortInit(selection, invocation, client, waitFor, signal),
        { startIfNeeded, operation: "call", signal },
      ));
      if (handled) return;
    } catch (error) {
      if (!canRunOffline(engine, error)) throw error;
      return fallBackFromRefusal(error, () => localSetup(invocation));
    }
    return localSetup(invocation);
  }
  if (handler === "configuration") {
    const project = provisioningRead(invocation, options);
    const config = configurationRead(invocation, options);
    if (!project && !config) return localSetup(invocation);
    const engine = await loadCliEngine();
    if (!engine) return localSetup(invocation);
    // Host-only inspection never starts a daemon or requires a live Rex session.
    try {
      return await invocation.withInterruption(signal => engine.withCliEngine(
        client => project ? runProvisioningRead(project, invocation, client, signal)
          : runConfigurationRead(config!, invocation, client, signal),
        { startIfNeeded, operation: project?.op ?? config!.op, signal },
      ));
    } catch (error) {
      if (!canRunOffline(engine, error)) throw error;
      return fallBackFromRefusal(error, () => localSetup(invocation));
    }
  }
  if (handler === "cleanup" || handler === "delivery")
    return runOwnerCommand(invocation, options, handler === "cleanup", explicit, startIfNeeded);

  const terminal = handler === "terminal";
  const queue = handler === "queue";
  const kickoff = handler === "kickoff";
  const burst = handler === "burst";
  const signal = handler === "signal" ? signalOperation(invocation.command) : undefined;
  const checkout = handler === "checkout";
  const project = handler === "project";
  const read = handler === "snapshot";
  // Caller-local tooling and skill discovery must use the inherited environment for both preview and launch.
  const callerBurst = burst && usesCallerBurst(options);
  const fallback = () => {
    const useObservation = invocation.command === "board" && !explicit;
    const scoped = useObservation ? { ...invocation, raw: ["--dry-run", ...invocation.raw] } : invocation;
    const args = [invocation.command, ...privateEffortArgs(scoped)];
    const localEnv = { ...env };
    if (explicitFile) localEnv.REX_EFFORT_DIRECT_ENGINE = "1";
    if (callerBurst) localEnv.REX_EFFORT_DIRECT_BURST = "1";
    if (invocation.command === "hold" && options.wait) return execPrivateEngine(args, localEnv);
    return runPrivateEngine(invocation, args, localEnv);
  };
  if (explicit || callerBurst) return fallback();
  if (burst && !supportsBurst(options)) {
    const engine = await loadCliEngine();
    if (!engine) return fallback();
    let enteredWorkflow = false;
    try {
      return await invocation.withInterruption(signal => engine.withCliEngine(
        async (client, waitFor) => {
          enteredWorkflow = true;
          try { return await runRichBurst(invocation, options, client, waitFor, signal); }
          catch (error) {
            if (!(error as { afterDispatch?: boolean })?.afterDispatch) signal.throwIfAborted();
            throw error;
          }
        },
        { operation: "burst.cli.resolve", signal, startIfNeeded },
      ));
    } catch (error) {
      if (!enteredWorkflow && canRunOffline(engine, error, true)) return fallBackFromRefusal(error, fallback);
      throw error;
    }
  }
  const review = reviewCommand(invocation.command, options);
  const queueEdit = queue ? manualQueueEdit(options) : undefined;
  if (queue && !review && !queueEdit && !manualQueueStartName(options)) return fallback();
  const terminalOp = terminalOperation(invocation.command, options);
  if (terminal && !terminalOp) return fallback();
  const kickoffOp = kickoff ? options.ack === undefined ? "kickoff.read" : "kickoff.ack" : undefined;
  const operation = kickoffOp ?? review?.op ?? (queue ? queueEdit?.op ?? "queue.start" : terminalOp ?? signal ?? projectEditOperation(invocation.command, options));
  const snapshot = snapshotOperation(invocation.command, options);
  if ((read && !snapshot) || (project && !operation) ||
      ((signal === "signal.ask" || signal === "signal.done") && !env.REX_BLOCK) ||
      (signal === "block.sendLocal" && env.REX_EFFORT_BY && !["app", "engine"].includes(env.REX_EFFORT_BY)))
    return fallback();
  const engine = await loadCliEngine();
  if (!engine) return fallback();
  if (operation) {
    const requiresCaller = !callerReads.has(operation);
    let handled: boolean;
    let enteredSelection = false;
    try {
      handled = await invocation.withInterruption(abort =>
        engine.withCliEngine(async (client, waitFor) => {
          if (queueEdit) {
            if (client.connectionState() === "rex-down") throw queueEditUnavailable(invocation.effort);
            await waitFor("board");
          }
          // Caller discovery is read-only. Stop this private socket on interruption.
          const cancel = () => client.stop();
          abort.addEventListener("abort", cancel, { once: true });
          let selected;
          try {
            if (terminalOp) await waitFor("terminal.resolve");
            if (project && !invocation.effort) await waitFor("checkout.run");
            const caller = project && invocation.effort ? { effort: invocation.effort } : engine.terminalCaller(invocation.effort);
            if (requiresCaller) enteredSelection = true;
            selected = await client.requestEngine("caller.resolve", caller, abort);
          } catch (error) {
            abort.throwIfAborted();
            throw error;
          } finally {
            abort.removeEventListener("abort", cancel);
          }
          if (!selected) {
            if (requiresCaller) throw Error(selectEffort);
            return false;
          }
          abort.throwIfAborted();
          if (kickoffOp) {
            enteredSelection = true;
            await (await import("./kickoff.ts")).runKickoff(invocation, options, client, selected.effort, abort);
            return true;
          }
          if (review) {
            enteredSelection = true;
            await runReview(invocation, review, client, selected.effort, waitFor, abort, env);
            return true;
          }
          if (queueEdit && env.REX_BLOCK && selected.block !== env.REX_BLOCK)
            throw Error("The current Rex block does not belong to the selected effort.");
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
        }, { startIfNeeded: startIfNeeded && !queueEdit, operation, signal: abort }));
    } catch (error) {
      if (enteredSelection) throw error;
      if (installed && (error as NodeJS.ErrnoException).code === "ENOENT")
        throw Error(installEngineMessage, { cause: error });
      if (canRunOffline(engine, error, requiresCaller)) return fallBackFromRefusal(error, fallback);
      throw error;
    }
    if (!handled) return fallback();
    return;
  }
  if (snapshot) {
    let handled: boolean;
    try {
      handled = await engine.withCliEngine(async client => {
        if (snapshot === "portfolio" || snapshot === "portfolio.programs") return runSnapshot(invocation, options, client);
        const caller = engine.terminalCaller(invocation.effort);
        const selected = await client.requestEngine("caller.resolve", caller);
        const effort = selected?.effort ?? caller.effort ?? caller.block ?? caller.session;
        return !!effort && runSnapshot(invocation, options, client, effort);
      }, { startIfNeeded, operation: snapshot });
    } catch (error) {
      if (canRunOffline(engine, error, snapshot !== "portfolio" && snapshot !== "portfolio.programs"))
        return fallBackFromRefusal(error, fallback);
      throw error;
    }
    if (!handled) return fallback();
    return;
  }
  let enteredWorkflow = false;
  const readOnly = burst ? !!options.check : invocation.command === "holds" || invocation.command === "changed" ||
    (invocation.command === "switch" && !!options.check);
  try {
    return await engine.withCliEngine(async (client, waitFor) => {
      const operation = burst ? (options.check ? "burst.check" : "burst.create") : "checkout.run";
      // An ambient Rex block makes caller resolution consult the live session and its blocks.
      await waitFor(operation);
      enteredWorkflow = true;
      const selected = await client.requestEngine("caller.resolve", engine.terminalCaller(invocation.effort));
      if (!selected) {
        if (!readOnly) throw Error(selectEffort);
        return fallback();
      }
      await waitFor(operation);
      if (burst) {
        if (!await runBurst(invocation, options, client, selected.effort)) return fallback();
        return;
      }
      return runCheckout(invocation, options, client, selected.effort, {
        cwd: process.cwd(), block: selected.block, actor: process.env.REX_EFFORT_BY,
      });
    }, { startIfNeeded });
  } catch (error) {
    // Only capability discovery and local startup can precede a compatible dispatch.
    const code = (error as NodeJS.ErrnoException).code;
    if (!enteredWorkflow && installed && code === "ENOENT")
      throw Error(installEngineMessage, { cause: error });
    const requiresCapability = burst || !readOnly;
    if ((!enteredWorkflow || readOnly) && (checkout || burst) && canRunOffline(engine, error, requiresCapability))
      return fallBackFromRefusal(error, fallback);
    if (!enteredWorkflow && !installed && (canRunOffline(engine, error, requiresCapability) || code === "ENOENT"))
      return fallBackFromRefusal(error, fallback);
    throw error;
  }
}

export function runCli(args: string[]) {
  return runShell(args, commandMetadata, dispatch);
}
