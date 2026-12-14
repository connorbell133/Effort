import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { manageLaunchAgent } from "./launchAgent.ts";

test("the isolated launchd sequence installs private engine and web agents and removes them without a binary", t => {
  const home = mkdtempSync(join(tmpdir(), "effort-agent-install-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const calls: string[][] = [];
  const executable = join(home, "install", "bin", "rex-effort-engine");
  let missing = false;
  const host = {
    platform: "darwin", home, effortHome: join(home, ".rex-effort"), stateDir: join(home, "state"),
    uid: 501, runtime: process.execPath, electron: true, path: "/usr/bin:/bin",
    resolveExecutable: () => { if (missing) throw Error("missing installed engine"); return executable; },
    credentialRunner: () => { throw Error("not configured"); },
    bootout: (target: string) => { calls.push(["bootout", target]); },
    bootstrap: (domain: string, file: string) => { calls.push(["bootstrap", domain, file]); },
  };
  const folder = join(home, "Library", "LaunchAgents");
  const file = join(folder, "com.rex-effort.serve.plist");
  assert.equal(manageLaunchAgent(false, false, undefined, host), file + ": rex-effort serve --daemon runs now and at every login");
  const engine = readFileSync(file, "utf8");
  assert.ok(engine.includes("<string>" + executable + "</string>"));
  assert.match(engine, /<string>--daemon<\/string>/);
  assert.match(engine, /<key>ELECTRON_RUN_AS_NODE<\/key><string>1<\/string>/);
  assert.equal(statSync(file).mode & 0o777, 0o600);

  const bridgeEntry = join(home, "install", "bin", "rex-effort");
  const bridge = join(folder, "com.rex-effort.bridge.plist");
  assert.equal(manageLaunchAgent(false, true, bridgeEntry, host), bridge + ": rex-effort serve --http runs now and at every login");
  assert.ok(readFileSync(bridge, "utf8").includes("<string>" + bridgeEntry + "</string>"));
  assert.deepEqual(calls, [
    ["bootout", "gui/501/com.rex-effort.serve"], ["bootstrap", "gui/501", file],
    ["bootout", "gui/501/com.rex-effort.bridge"], ["bootstrap", "gui/501", bridge],
  ]);

  missing = true;
  assert.throws(() => manageLaunchAgent(false, false, undefined, host), /missing installed engine/);
  assert.equal(readFileSync(file, "utf8"), engine);
  assert.equal(calls.length, 4, "missing replacement must leave the existing agent alone");
  assert.equal(manageLaunchAgent(true, false, undefined, host), "removed " + file);
  assert.equal(manageLaunchAgent(true, true, bridgeEntry, host), "removed " + bridge);
  assert.ok(!existsSync(file) && !existsSync(bridge));
  assert.deepEqual(calls.slice(4), [
    ["bootout", "gui/501/com.rex-effort.serve"], ["bootout", "gui/501/com.rex-effort.bridge"],
  ]);
});
