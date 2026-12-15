import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { installGatewayLogin, removeGatewayLogin } from "../src/launchAgent.ts";

test("bridge login installs the packaged gateway and leaves the engine job alone", t => {
  const home = mkdtempSync(join(tmpdir(), "effort-gateway-agent-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const calls: string[][] = [];
  const host = {
    platform: "darwin", home, uid: 501, node: "/path/to/node", path: "/a&b", electron: false,
    credentialRunner: () => "/usr/local/bin/dev-env",
    bootout: (target: string) => { calls.push(["bootout", target]); },
    bootstrap: (target: string, path: string) => { calls.push(["bootstrap", target, path]); },
  };
  const entry = join(home, "rex-effort-gateway.mjs");
  const effortHome = join(home, "effort");
  const state = join(home, "state");
  const args = ["--socket", join(state, "serve.sock"), "--web-root", join(home, "web"), "--port", "5199"];
  const legacy = join(home, "old Node & engine");
  const executable = join(home, "separate & engine");
  const legacyArgs = [...args, "--engine", legacy];
  writeFileSync(entry, "");
  const folder = join(home, "Library", "LaunchAgents");
  const bridge = join(folder, "com.rex-effort.bridge.plist");
  const engine = join(folder, "com.rex-effort.serve.plist");

  assert.equal(installGatewayLogin({ entry, args: legacyArgs, effortHome, state }, host),
    bridge + ": rex-effort serve --http runs now and at every login");
  const first = readFileSync(bridge, "utf8");
  assert.ok(first.includes("<string>/path/to/node</string><string>" + realpathSync(entry) + "</string>"));
  assert.match(first, /<string>--socket<\/string>/);
  assert.match(first, /<string>--web-root<\/string>/);
  assert.match(first, /<string>5199<\/string>/);
  assert.ok(first.includes("<string>--engine</string><string>" + legacy.replace("&", "&amp;") + "</string>"));
  assert.match(first, /<key>REX_EFFORT_HOME<\/key>/);
  assert.match(first, /<key>REX_EFFORT_STATE<\/key>/);
  assert.match(first, /<string>\/a&amp;b<\/string>/);
  assert.doesNotMatch(first, /<string>--daemon<\/string>/);
  assert.equal(statSync(bridge).mode & 0o777, 0o600);
  writeFileSync(engine, "existing engine agent");
  assert.throws(() => installGatewayLogin({ entry: entry + ".missing", args, effortHome, state }, host), { code: "ENOENT" });
  assert.equal(readFileSync(bridge, "utf8"), first);
  assert.equal(calls.length, 2);

  writeFileSync(join(effortHome, ".env.onepass"), "");
  installGatewayLogin({ entry, args: [...args, "--engine-executable", executable], effortHome, state }, { ...host, electron: true });
  const replaced = readFileSync(bridge, "utf8");
  assert.match(replaced, /<string>\/usr\/local\/bin\/dev-env<\/string><string>--<\/string>/);
  assert.match(replaced, /<key>ELECTRON_RUN_AS_NODE<\/key><string>1<\/string>/);
  assert.ok(replaced.includes("<string>--engine-executable</string><string>" + executable.replace("&", "&amp;") + "</string>"));

  rmSync(entry);
  assert.equal(removeGatewayLogin(host), "removed " + bridge);
  assert.equal(existsSync(bridge), false);
  assert.equal(readFileSync(engine, "utf8"), "existing engine agent");
  assert.deepEqual(calls, [
    ["bootout", "gui/501/com.rex-effort.bridge"], ["bootstrap", "gui/501", bridge],
    ["bootout", "gui/501/com.rex-effort.bridge"], ["bootstrap", "gui/501", bridge],
    ["bootout", "gui/501/com.rex-effort.bridge"],
  ]);
});
