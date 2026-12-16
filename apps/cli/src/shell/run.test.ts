import assert from "node:assert/strict";
import { test } from "node:test";
import { commandMetadata } from "../commandMetadata.ts";
import { help as previousHelp, parse as previousParse } from "../../../../engine/node/src/engine/args.ts";
import { help, parse } from "./arguments.ts";
import { runShell, terminalColor, type CommandAdapter, type ShellStreams } from "./run.ts";

function fake(stdin = "") {
  const result = { stdout: "", stderr: "", status: 0, reads: 0 };
  const abort = new AbortController();
  const streams: ShellStreams = {
    stdin() { result.reads++; return stdin; },
    stdout(text) { result.stdout += text; },
    stderr(text) { result.stderr += text; },
    exit(code) { result.status = code; },
    withInterruption: run => run(abort.signal),
  };
  return { result, abort, run: (argv: string[], adapter: CommandAdapter) => runShell(argv, commandMetadata, adapter, streams) };
}

test("public shell and private helpers share command help and argument semantics", () => {
  assert.equal(help(commandMetadata), previousHelp());
  for (const cmd of Object.keys(commandMetadata)) assert.equal(help(commandMetadata, cmd), previousHelp(cmd));
  const cases: [string, string[]][] = [
    ["burst", ["-p", "ui", "--skill", "one", "--skill=two", "--", "- literal task"]],
    ["wait", ["--timeout", "-1", "--until=done", "worker"]],
    ["proof", ["post", "note with spaces", "--pr", "7"]],
    ["supervise", ["runner", "--its-own-option", "--help"]],
    ["config", ["patch", "burst.profiles", '{"ui":{}}', "--global"]],
  ];
  for (const [cmd, argv] of cases) assert.deepEqual(parse(commandMetadata, cmd, argv), previousParse(cmd, argv));
});

test("the client parses before effects and supplies lazy stdin and typed output to an adapter", async () => {
  const input = '{"fixture":"local stdin"}\n';
  const f = fake(input);
  await f.run(["--effort=/tmp/some config.json", "note", "--json", "--", "--literal"], async request => {
    assert.equal(request.command, "note");
    assert.equal(request.effort, "/tmp/some config.json");
    assert.equal(request.options()?.text, "--literal");
    assert.equal(f.result.reads, 0);
    assert.equal(request.stdin(), input);
    request.write({ kind: "json", value: [{ text: "--literal" }] });
    return 4;
  });
  assert.deepEqual(f.result, { stdout: '[{"text":"--literal"}]\n', stderr: "", status: 4, reads: 1 });
});

test("client-owned help, parse diagnostics and structured errors keep the shell streams", async () => {
  const f = fake();
  await f.run(["--help"], async () => { throw Error("adapter unexpectedly initialized"); });
  assert.equal(f.result.stdout, previousHelp() + "\n");
  const invalid = fake();
  await invalid.run(["archive", "--unknown"], async request => {
    request.options();
    assert.fail("invalid options must stop the operation");
  });
  assert.deepEqual(invalid.result, { stdout: "", stderr: "unknown option: --unknown\n", status: 1, reads: 0 });
  const refusal = fake();
  await refusal.run(["project-lead", "--json"], async request => {
    request.options();
    throw Object.assign(Error("Plain fallback"), { projectLead: { code: "workspace", message: "Pick a folder" }, exitCode: 3 });
  });
  assert.deepEqual(refusal.result, {
    stdout: "", stderr: '{"code":"workspace","message":"Pick a folder"}\n', status: 3, reads: 0,
  });
});

test("interrupted adapters preserve already-written progress and the reported signal exit policy", async () => {
  const f = fake();
  await f.run(["wait", "Worker", "--until", "done"], async request => {
    request.options();
    await request.withInterruption(async signal => {
      request.write({ kind: "raw", text: "queued\n" });
      f.abort.abort(Object.assign(Error("Cancelled."), { exitCode: 130 }));
      signal.throwIfAborted();
    });
  });
  assert.deepEqual(f.result, { stdout: "queued\n", stderr: "Cancelled.\n", status: 130, reads: 0 });
});

test("text output is coloured only for a terminal without NO_COLOR, and a fake stream is plain (EFT-303)", async () => {
  assert.equal(terminalColor({ isTTY: true }, {}), true);
  assert.equal(terminalColor({ isTTY: false }, {}), false, "a pipe or a file");
  assert.equal(terminalColor({}, {}), false);
  assert.equal(terminalColor({ isTTY: true }, { NO_COLOR: "1" }), false);
  assert.equal(terminalColor({ isTTY: true }, { NO_COLOR: "" }), true, "an empty NO_COLOR is unset (no-color.org)");
  let seen: boolean | undefined;
  await fake().run(["board"], async invocation => { seen = invocation.color; });
  assert.equal(seen, false);
});
