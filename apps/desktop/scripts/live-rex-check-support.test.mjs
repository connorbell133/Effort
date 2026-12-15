import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  downFindings, engineWrapper, forbiddenProcesses, isBusy, isHelper, judgeRefusal, openEffortApps, parseArgs, parseInvocations, rexShim,
} from "./live-rex-check-support.mjs";

function scratch(run) {
  const dir = mkdtempSync(join(tmpdir(), "live-rex-check-"));
  try { return run(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}

test("the wrapper logs each call, holds the relay to connect-only while down, and drops the shim from PATH", () => scratch(dir => {
  const runtime = join(dir, "runtime");
  writeFileSync(runtime, '#!/bin/sh\nprintf "%s|" "$@"\nprintf "\\n%s\\n%s\\n" "$PATH" "${REX_EFFORT_ENGINE_EXECUTABLE:-unset}"\n', { mode: 0o755 });
  const log = join(dir, "calls.log");
  const down = join(dir, "down");
  const shimDir = join(dir, "it's shim");
  const wrapper = join(dir, "engine");
  writeFileSync(wrapper, engineWrapper({ log, down, runtime, entry: "/entry", electron: true, shimDir }));
  chmodSync(wrapper, 0o755);
  const env = { ...process.env, PATH: `${shimDir}:/usr/bin:/bin`, REX_EFFORT_ENGINE_EXECUTABLE: wrapper };
  const run = (...args) => execFileSync(wrapper, args, { env, encoding: "utf8" }).split("\n");

  const [args, path, executable] = run("serve", "--connect");
  assert.equal(args, "/entry|serve|--connect|");
  assert.equal(path, "/usr/bin:/bin");
  assert.equal(executable, "unset");
  writeFileSync(down, "");
  assert.equal(run("serve", "--connect")[0], "/entry|serve|--connect-only|");
  assert.equal(run("desktop-read", "settings", '{"effort":"A\tB"}')[0], '/entry|desktop-read|settings|{"effort":"A\tB"}|');

  const calls = parseInvocations(readFileSync(log, "utf8"));
  assert.deepEqual(calls.map(call => call.args), ["serve --connect", "serve --connect", 'desktop-read settings {"effort":"A B"}']);
  assert.equal(calls[0].ppid, process.pid);
  assert.deepEqual(calls.map(isHelper), [false, false, true]);
}));

test("the rex shim logs and runs the real CLI, or refuses when there is none", () => scratch(dir => {
  const real = join(dir, "real-rex");
  writeFileSync(real, '#!/bin/sh\necho "real $*"\n', { mode: 0o755 });
  const log = join(dir, "rex.log");
  const shim = join(dir, "rex");
  writeFileSync(shim, rexShim({ log, realRex: real }), { mode: 0o755 });
  assert.equal(execFileSync(shim, ["events", "--all"], { encoding: "utf8" }), "real events --all\n");
  assert.equal(parseInvocations(readFileSync(log, "utf8"))[0].args, "events --all");
  writeFileSync(shim, rexShim({ log, realRex: null }), { mode: 0o755 });
  assert.throws(() => execFileSync(shim, [], { stdio: "pipe" }), error => error.status === 127);
  assert.ok(existsSync(log));
}));

test("forbidden processes are rex capture, rex events and the engine's private helpers", () => {
  const ps = [
    "  101     1 /usr/local/bin/rex events --all --json",
    "  102     1 rex capture block:1",
    "  103     1 /Applications/Effort.app/Contents/MacOS/Effort /x/bin/rex-effort-engine desktop-config settings.set {}",
    "  104     1 /x/bin/rex-effort-engine serve --connect",
    "  105     1 rex do --all link.lua",
    "  106     1 /usr/bin/vim rex-capture.txt",
  ].join("\n");
  assert.deepEqual(forbiddenProcesses(ps).map(row => row.pid), [101, 102, 103]);
});

test("a forbidden process is the check's only when its ancestry reaches the check's desktop or gateway", () => {
  const ps = [
    "  500     1 /x/electron /x/apps/desktop",
    "  501   500 /bin/zsh -c rex events --all --json",
    "  502   501 rex events --all --json",
    "  600     1 node bin/rex-effort serve --http",
    "  601   600 rex events --all --json",
  ].join("\n");
  const rows = forbiddenProcesses(ps, [500]);
  assert.deepEqual(rows.map(row => [row.pid, row.ours]), [[502, true], [601, false]]);
  assert.deepEqual(rows[1].ancestry, ["600 node bin/rex-effort serve --http"]);
  assert.deepEqual(downFindings({ desktopPid: 500, engineCalls: [], rexCalls: [], processes: rows }),
    ["process running while the engine was down: rex events --all --json"]);
  assert.ok(isBusy(Error("The engine is busy running commands. Try again.")));
  assert.ok(!isBusy(Error("Engine unavailable")));
});

test("a refusal is clean only when it fails before anything starts", () => {
  assert.equal(judgeRefusal("setting", { error: "Engine unavailable" }).ok, true);
  assert.equal(judgeRefusal("setting", { value: null }).ok, false);
  assert.equal(judgeRefusal("setting", { timedOut: true }).ok, false);
  assert.equal(judgeRefusal("burst", { value: { phase: "failed", message: "not sent" } }).ok, true);
  assert.equal(judgeRefusal("burst", { value: { phase: "uncertain", message: "?" } }).ok, false);
  assert.equal(judgeRefusal("burst", { value: { phase: "started" } }).ok, false);
  assert.equal(judgeRefusal("burst", { error: "Engine unavailable" }).ok, true);
});

test("down findings count helpers, the desktop's forbidden rex calls and live processes", () => {
  const findings = downFindings({
    desktopPid: 7,
    engineCalls: [
      { ppid: 7, parent: "Effort", args: "serve --connect" },
      { ppid: 7, parent: "Effort", args: "desktop-read settings {}" },
    ],
    rexCalls: [
      { ppid: 7, args: "events --all --json" },
      { ppid: 7, args: "events --all --json" },
      { ppid: 7, args: "version" },
      { ppid: 9, args: "capture block:1" },
    ],
    processes: [{ pid: 3, command: "rex events --all --json" }, { pid: 3, command: "rex events --all --json" }],
  });
  assert.deepEqual(findings, [
    "private engine helper ran: desktop-read settings {} (from Effort)",
    "desktop ran rex events --all --json (x2)",
    "process running while the engine was down: rex events --all --json",
  ]);
  assert.deepEqual(downFindings({ desktopPid: 7, engineCalls: [{ args: "serve --connect" }], rexCalls: [{ ppid: 7, args: "version" }], processes: [] }), []);
});

test("only an open app window counts as Effort running; its supervisors and helpers do not", () => {
  const ps = [
    "  10     1 /Applications/Effort.app/Contents/MacOS/Effort",
    "  11     1 /Applications/Effort.app/Contents/MacOS/Effort -psn_0_123",
    "  12     1 /usr/bin/env ELECTRON_RUN_AS_NODE=1 /Applications/Effort.app/Contents/MacOS/Effort /Applications/Effort.app/Contents/Resources/engine/node/src/engine/supervisor.ts --argv-file /x/argv.json",
    "  13     1 /Applications/Effort.app/Contents/MacOS/Effort /Applications/Effort.app/Contents/Resources/bin/rex-effort-engine serve --daemon",
    "  14     1 /Applications/Effort.app/Contents/Frameworks/Effort Helper (Renderer).app/Contents/MacOS/Effort Helper (Renderer) --type=renderer",
  ].join("\n");
  assert.deepEqual(openEffortApps(ps).map(line => line.split(/\s+/)[0]), ["10", "11"]);
});

test("options", () => {
  assert.deepEqual(parseArgs(["--effort", "Main", "--no-gateway", "--down-seconds", "12", "--launch"]),
    { downSeconds: 12, launch: true, gateway: false, app: undefined, effort: "Main", out: undefined, block: undefined });
  assert.throws(() => parseArgs(["--down-seconds", "2"]), /at least 6/);
  assert.throws(() => parseArgs(["--effort"]), /needs a value/);
  assert.throws(() => parseArgs(["--bogus"]), /Unknown option/);
});
