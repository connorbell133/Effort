import assert from "node:assert/strict";
import { readFileSync, realpathSync } from "node:fs";
import { createConnection } from "node:net";
import { dirname, isAbsolute, join, relative, sep } from "node:path";

export function openProofProbe(socketPath, serveLink) {
  const closing = new Set();
  const link = serveLink({
    start: () => {
      const socket = createConnection(socketPath);
      const closed = new Promise(resolve => socket.once("close", resolve));
      closing.add(closed);
      void closed.then(() => closing.delete(closed));
      return socket;
    },
    engine: "typescript", onState() {}, onEvent() {}, retryMs: 40, timeoutMs: 2000,
  });
  link.start();
  return Object.assign(link, {
    async disconnect() {
      link.stop();
      await Promise.all(closing);
    },
  });
}

const transcriptHook = /^ELECTRON_RUN_AS_NODE=1 "\$\{REX_EFFORT_NODE:-node\}" "\$\{CLAUDE_PLUGIN_ROOT\}\/bin\/(rex-effort(?:-engine)?)" transcript$/;

function owns(root, entry) {
  const part = relative(root, entry);
  return !isAbsolute(part) && part !== ".." && !part.startsWith(".." + sep);
}

export function installedTranscriptEntry(engine, allowLegacyEngine) {
  // The historical manifest can place the engine entry inside the desktop's Resources tree.
  const hookRoot = dirname(dirname(engine.entry));
  assert.ok(owns(engine.root, hookRoot), "the installed engine declares an entry below its resource root");
  const hooks = JSON.parse(readFileSync(join(hookRoot, "hooks", "hooks.json"), "utf8"));
  const launchers = (hooks.hooks?.SessionStart ?? []).flatMap(group => group.hooks ?? [])
    .filter(hook => hook.type === "command" && typeof hook.command === "string")
    .map(hook => hook.command.match(transcriptHook)?.[1]).filter(Boolean);
  assert.equal(launchers.length, 1, "the installed engine declares one recognized SessionStart transcript launcher");
  const [launcher] = launchers;
  assert.ok(allowLegacyEngine || launcher === "rex-effort-engine", "the independent engine declares the private transcript launcher");
  const entry = realpathSync(join(hookRoot, "bin", launcher));
  assert.ok(owns(engine.root, entry), "the installed SessionStart launcher resolves within the engine root");
  return entry;
}

export function assertInstalledBurstAvailable(result, cli, engine, protocol) {
  const operations = Array.isArray(protocol?.operations) ? protocol.operations : [];
  const missing = ["caller.resolve", "burst.create"].filter(op => !operations.includes(op));
  const unsupportedOperation = missing.length && /^Unsupported engine operation\s*$/i.test(result.stderr);
  const compatibilityRefusal = /The burst command requires the Effort compatibility installation\.|Unknown (?:engine )?command: burst\b/i.test(result.stderr);
  if (result.code === 0 || (!unsupportedOperation && !compatibilityRefusal)) return;
  const detail = missing.length ? ` The owner did not advertise ${missing.join(" and ")}.` : "";
  assert.fail(`Installed CLI ${cli.revision} declined the required burst command against engine ${engine.revision}.${detail} `
    + `${result.stderr.trim()} Use an independently packaged CLI and engine that support this command together.`);
}
