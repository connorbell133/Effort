import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { proofEngineClient as serveLink } from "./proof-engine-client.mjs";
import { assertInstalledBurstAvailable, installedTranscriptEntry, openProofProbe } from "./installed-proof-support.mjs";

async function temp(t) {
  // readInstalledArtifacts supplies real paths; macOS's temp dir is a symlink.
  const path = await realpath(await mkdtemp(join(tmpdir(), "efft-joint-")));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

test("waits for the probe connection to close and uses a new connection after the gap", async t => {
  const socket = join(await temp(t), "owner.sock");
  const server = createServer();
  server.listen(socket);
  await once(server, "listening");
  t.after(() => server.close());
  let connections = 0;
  server.on("connection", () => connections++);

  const firstConnection = once(server, "connection");
  const first = openProofProbe(socket, serveLink);
  t.after(() => first.disconnect());
  const [oldPeer] = await firstConnection;
  const oldPeerClosed = once(oldPeer, "close");
  await first.disconnect();
  await oldPeerClosed;
  await delay(80);
  assert.equal(connections, 1, "the closed probe cannot reconnect");

  const nextConnection = once(server, "connection");
  const second = openProofProbe(socket, serveLink);
  t.after(() => second.disconnect());
  const [newPeer] = await nextConnection;
  assert.notEqual(newPeer, oldPeer);
  assert.equal(connections, 2);
  await second.disconnect();
});

test("uses the engine's declared private SessionStart hook and only allows the older launcher explicitly", async t => {
  const root = await temp(t);
  await mkdir(join(root, "hooks"));
  await mkdir(join(root, "bin"));
  const writeHook = launcher => writeFile(join(root, "hooks", "hooks.json"), JSON.stringify({
    hooks: { SessionStart: [{ hooks: [{ type: "command", command:
      'ELECTRON_RUN_AS_NODE=1 "${REX_EFFORT_NODE:-node}" "${CLAUDE_PLUGIN_ROOT}/bin/' + launcher + '" transcript' }] }] },
  }));
  const privateEntry = join(root, "bin", "rex-effort-engine");
  const legacyEntry = join(root, "bin", "rex-effort");
  await writeFile(privateEntry, "");
  await writeFile(legacyEntry, "");
  await writeHook("rex-effort-engine");
  assert.equal(installedTranscriptEntry({ root, entry: privateEntry }, false), privateEntry);
  await writeHook("rex-effort");
  assert.throws(() => installedTranscriptEntry({ root, entry: legacyEntry }, false), /private transcript launcher/);
  assert.equal(installedTranscriptEntry({ root, entry: legacyEntry }, true), legacyEntry);
  await rm(legacyEntry);
  const outside = join(await temp(t), "rex-effort");
  await writeFile(outside, "");
  await symlink(outside, legacyEntry);
  assert.throws(() => installedTranscriptEntry({ root, entry: legacyEntry }, true), /within the engine root/);
});

test("resolves the historical hook from the engine inside the application's installed resources", async t => {
  const root = await temp(t);
  const engine = join(root, "resources", "engine", "node");
  await mkdir(join(engine, "hooks"), { recursive: true });
  await mkdir(join(engine, "bin"));
  const entry = join(engine, "bin", "rex-effort");
  await writeFile(entry, "");
  await writeFile(join(engine, "hooks", "hooks.json"), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command:
    'ELECTRON_RUN_AS_NODE=1 "${REX_EFFORT_NODE:-node}" "${CLAUDE_PLUGIN_ROOT}/bin/rex-effort" transcript' }] }] } }));
  assert.equal(installedTranscriptEntry({ root, entry }, true), entry);
});

test("reports missing CLI burst capability without masking real command failures", () => {
  const cli = { revision: "1".repeat(40) }, engine = { revision: "2".repeat(40) };
  const check = (stderr, operations, code = 1) => assertInstalledBurstAvailable({ code, stderr }, cli, engine, { operations });
  const legacy = "The burst command requires the Effort compatibility installation.";
  assert.throws(() => check(legacy, ["board", "burst.create"]), error =>
    error.message.includes(cli.revision) && error.message.includes(engine.revision) && error.message.includes("did not advertise caller.resolve"));
  assert.throws(() => check(legacy, ["caller.resolve", "burst.create"]), /declined the required burst command/);
  assert.throws(() => check("Unsupported engine operation\n", ["board", "burst.create"]), /did not advertise caller.resolve/);
  assert.doesNotThrow(() => check("Checkout policy refuses this burst: main is protected", ["burst.create"]));
  assert.doesNotThrow(() => check("", ["burst.create"], 0));
});
