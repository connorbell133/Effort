// Electron preserves the message across IPC, but not Error.cause or custom error fields.
export const openInRexPrefix = "Open in Rex: ";
export const remoteControlHelp = "Turn on Rex.app > Settings > General > Remote Control, then retry.";

export function remoteControlRefused(reason: string) {
  return /(?:turn on|enable) remote control|remote control (?:is )?(?:off|turned off|disabled|not enabled)/i.test(reason);
}

export function openInRexFeedback(error: unknown) {
  const message = String(error).replace(/^(?:Error: )?(?:Error invoking remote method '[^']+': )?(?:Error: )?/, "");
  if (message.startsWith(openInRexPrefix)) return message.slice(openInRexPrefix.length);
  if (message === "Sample blocks cannot open in Rex." || message === "Open a Rex app connected to this server, then try again.") return message;
  // Older bridges embedded the CLI diagnostics after the completed layout effects.
  if (remoteControlRefused(message)) {
    const effect = message.includes("Rex moved the block into its Block window.") ? "Rex moved the block into its Block window. "
      : message.includes("Rex focused the block.") ? "Rex focused the block. " : "";
    return effect + remoteControlHelp;
  }
  return "Effort could not complete the request. Check the connection to Rex and retry.";
}
