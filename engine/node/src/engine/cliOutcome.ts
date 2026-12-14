import { flushTelemetry, traceOperation } from "../node/telemetry.ts";
import { recordRemoteUsage, type RemoteUsageOutcome } from "../node/telemetryExport.ts";
import { commandFailure, recordCommandOutcome, shouldCountCommand, type CommandOutcome } from "./commandMetrics.ts";
import { withProjectResolution } from "./projectConfig.ts";

const exportOutcome: Record<CommandOutcome["outcome"], RemoteUsageOutcome> = {
  succeeded: "success", failed: "failure", denied: "failure", cancelled: "cancelled", uncertain: "unknown", unknown: "unknown",
};

export async function observeCliCommand(command: string, args: string[], execute: () => unknown) {
  const started = shouldCountCommand(command, args) ? Date.now() : null;
  let outcome: CommandOutcome["outcome"] = "succeeded";
  try {
    if (["serve", "tui", "supervise", "live"].includes(command)) {
      await execute();
      return;
    }
    await traceOperation("cli", command, () => withProjectResolution(async () => execute()));
    if (process.exitCode) outcome = commandFailure({ exitCode: Number(process.exitCode) });
  } catch (error) {
    outcome = commandFailure(error);
    throw error;
  } finally {
    if (started !== null) {
      recordCommandOutcome(command, started, outcome);
      recordRemoteUsage(command, exportOutcome[outcome]);
    }
    await flushTelemetry();
  }
}
