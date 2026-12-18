import { execFile } from "node:child_process";
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { createClient, type EngineOperation, type EngineParams } from "@effort/client-ts";
import { socketTransport } from "@effort/client-ts/node";
import { setupHarnessConfig, setupHarnessKind } from "@effort/gateway/node";
import { effortRoot } from "./appPath.ts";
import { keychainStore, withLinearCredentialLock } from "./linearKeychain.ts";
import { effortHome, STATE_DIR } from "./localPaths.ts";
import { createSetupActionAdapter } from "./setupActionAdapter.ts";
import { serveSetupActions } from "./setupActionHelper.ts";
import { openSetupTerminal } from "./setupTerminal.ts";

// Connect only to the existing local owner, using its existing app SDK contract.
// A missing owner does not launch it or undo a confirmed credential change.
async function owner<K extends EngineOperation>(op: K, params: EngineParams<K>) {
  const path = join(STATE_DIR, "serve.sock");
  const stat = lstatSync(path);
  if (!stat.isSocket() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0) throw Error("Local owner unavailable");
  const client = createClient({ connect: socketTransport(path), audience: "app" });
  client.start();
  try {
    const signal = AbortSignal.timeout(5000);
    return await client.requestEngine(op, params, signal, { timeoutMs: 5000 });
  } finally { client.stop(); }
}

const run = promisify(execFile);
const adapter = createSetupActionAdapter({
  identity: fetch,
  store: keychainStore(),
  inherited: () => process.env.LINEAR_API_KEY,
  withCredentialLock: withLinearCredentialLock,
  owner: {
    refreshCredential: async () => (await owner("linear-credential-changed", {})).ok,
    // The verified receipt invalidates the calling native Setup page. The
    // existing owner refresh above also recomputes its Linear-backed work.
    setupChanged: () => {},
  },
  terminal: {
    context: async () => {
      const settings = await owner("settings.global", {}).catch(() => []);
      return { harness: setupHarnessKind(setupHarnessConfig(settings)), root: effortRoot(), home: effortHome(), host: process.env.GH_HOST || "github.com" };
    },
    openPreview: action => openSetupTerminal(action, async path => {
      // Same fixed, Enter-gated .command file as the desktop's shell.openPath.
      // No interpolation of action text into the opener or shell.
      await run("/usr/bin/open", ["-a", "Terminal", path], { timeout: 5000 });
      return "";
    }),
  },
});

void serveSetupActions(adapter, process.stdin, process.stdout).catch(() => {process.exitCode = 1;});
