import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { Client, EngineOperation, Note, ProjectConfig } from "@effort/client-ts";
import { projectEditOperation, runProjectEdits } from "./projectEdits.ts";
import type { Output } from "./shell/run.ts";

const notes: Note[] = [
  { n: 2, at: "2026-12-12 14:09", text: "Exact text ©\non two lines" },
  { n: 1, at: null, text: "an old undated note" },
];
const project: ProjectConfig = {
  host: "local", key: "fixture", root: "/repo", name: "Fixture",
  folders: [{ path: "/repo" }], linear_projects: [], conflicts: [], burst: {},
};

function fixture(command: string, respond: (op: EngineOperation) => unknown) {
  const output: Output[] = [];
  const calls: { op: EngineOperation; params: unknown; signal?: AbortSignal }[] = [];
  const client = {
    async requestEngine(op: EngineOperation, params: unknown, signal?: AbortSignal) {
      calls.push({ op, params, signal });
      return respond(op);
    },
  } as Pick<Client, "requestEngine">;
  return { output, calls, client, invocation: { command, write: (value: Output) => { output.push(value); } } };
}

test("note keeps chronological text and newest-first JSON using the exact canonical effort", async () => {
  const f = fixture("note", () => notes);
  await runProjectEdits(f.invocation, {}, f.client, "Canonical effort");
  await runProjectEdits(f.invocation, { json: true, text: "" }, f.client, "Canonical effort");
  assert.deepEqual(f.calls.map(({ op, params }) => [op, params]), [
    ["notes", { effort: "Canonical effort" }], ["notes", { effort: "Canonical effort" }],
  ]);
  assert.deepEqual(f.output, [
    { kind: "text", text: "1. an old undated note\n2. 2026-12-12 14:09 Exact text ©\non two lines" },
    { kind: "json", value: notes },
  ]);
  const empty = fixture("note", () => []);
  await runProjectEdits(empty.invocation, {}, empty.client, "Canonical effort");
  assert.deepEqual(empty.output, [{ kind: "text", text: "no notes" }]);
});

test("append generates one request identity and keeps the caller's literal input", async () => {
  const f = fixture("note", () => notes);
  const signal = new AbortController().signal;
  await runProjectEdits(f.invocation, { text: "  exact\ntext  ", json: true }, f.client, "Fixture", { signal });
  assert.equal(f.calls.length, 1);
  const call = f.calls[0]!;
  const { requestId, ...params } = call.params as Record<string, unknown>;
  assert.equal(call.op, "notes.append");
  assert.equal(call.signal, signal);
  assert.match(String(requestId), /^[a-f0-9-]{36}$/);
  assert.deepEqual(params, { effort: "Fixture", text: "  exact\ntext  " });
  assert.deepEqual(f.output, [{ kind: "json", value: notes }]);
});

test("project-config reads and atomically updates the selected project with pretty JSON", async () => {
  const f = fixture("project-config", () => project);
  await runProjectEdits(f.invocation, {}, f.client, "Fixture");
  await runProjectEdits(f.invocation, { update: '{"name":"  exact  ","bootstrap.setup":"echo x","bootstrap.copy":null}' }, f.client, "Fixture");
  assert.deepEqual(f.calls.map(({ op, params }) => [op, params]), [
    ["project.config", { effort: "Fixture" }],
    ["project.config.update", { effort: "Fixture", changes: { name: "  exact  ", "bootstrap.setup": "echo x", "bootstrap.copy": null } }],
  ]);
  assert.deepEqual(f.output, [
    { kind: "json", value: project, pretty: true },
    { kind: "json", value: project, pretty: true },
  ]);
});

test("malformed project updates and offline note removal dispatch no operation", async () => {
  const f = fixture("project-config", () => assert.fail("unexpected operation"));
  for (const update of ["{", "{}", "[]", '{"name":37}'])
    await assert.rejects(runProjectEdits(f.invocation, { update }, f.client, "Fixture"), /JSON|expected project changes|expected config string/);
  assert.equal(projectEditOperation("note", { clear: 1, text: "ignored" }), undefined);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.output, []);
});

test("lost write replies propagate without retry, fallback, or a success line", async () => {
  const lost = Object.assign(Error("confirmation was lost"), { code: "disconnected_after_dispatch", afterDispatch: true });
  for (const [verb, options, op, expected] of [
    ["note", { text: "exact note" }, "notes.append", { effort: "Fixture", requestId: "fixture-id", text: "exact note" }],
    ["project-config", { update: '{"name":"New"}' }, "project.config.update", { effort: "Fixture", changes: { name: "New" } }],
  ] as const) {
    const f = fixture(verb, () => { throw lost; });
    await assert.rejects(runProjectEdits(f.invocation, options, f.client, "Fixture", { requestId: "fixture-id" }), error => error === lost);
    assert.deepEqual(f.calls.map(({ op, params }) => [op, params]), [[op, expected]]);
    assert.deepEqual(f.output, []);
  }
});

test("installed project commands use the owner without Rex events or a private executable", { timeout: 15_000 }, async t => {
  const cwd = mkdtempSync("/tmp/effort-cli-project-");
  const source = (path: string) => fileURLToPath(new URL(path, import.meta.url));
  const installed = join(cwd, "installed");
  execFileSync(process.execPath, [source("../scripts/build.mjs"),
    "--commands", source("../../../engine/node/src/engine/commands.json"),
    "--sdk", source("../../../packages/client-ts"), "--output", installed], { cwd, stdio: "pipe" });

  const calls: { op: string; params: Record<string, unknown> }[] = [];
  const operations = ["caller.resolve", "notes", "notes.append", "project.config", "project.config.update"];
  const server = createServer(socket => {
    const write = (value: object) => socket.write(JSON.stringify(value) + "\n");
    write({ link: "down", engine: "typescript", version: 1 });
    createInterface({ input: socket }).on("line", line => {
      const { id, op, params } = JSON.parse(line);
      if (op === "ping") {
        write({ version: 1, id, result: { runtime: "typescript", protocol: { version: 1, operations } } });
        return;
      }
      calls.push({ op, params });
      const result = op === "caller.resolve" ? { effort: "Canonical" } : op.startsWith("notes") ? notes : project;
      write({ version: 1, id, result });
    });
  });
  server.listen(join(cwd, "serve.sock"));
  await once(server, "listening");
  t.after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    rmSync(cwd, { recursive: true, force: true });
  });

  const entry = join(installed, "bin", "rex-effort");
  const env = { HOME: cwd, REX_EFFORT_HOME: cwd, REX_EFFORT_STATE: cwd, REX_BLOCK: "block:unrelated", PATH: cwd };
  const run = (args: string[], state = cwd) => promisify(execFile)(process.execPath,
    [entry, "-e", "Alias", ...args], { cwd, env: { ...env, REX_EFFORT_STATE: state }, timeout: 5000 });
  const getNotes = await run(["note", "--json"]);
  assert.equal(getNotes.stdout, JSON.stringify(notes) + "\n");
  const append = await run(["note", "a literal note", "--json"]);
  assert.equal(append.stdout, getNotes.stdout);
  const getProject = await run(["project-config"]);
  assert.equal(getProject.stdout, JSON.stringify(project, null, 2) + "\n");
  const update = await run(["project-config", "--update", '{"name":"New"}']);
  assert.equal(update.stdout, getProject.stdout);
  assert.deepEqual(calls.map(({ op }) => op), [
    "caller.resolve", "notes", "caller.resolve", "notes.append", "caller.resolve", "project.config", "caller.resolve", "project.config.update",
  ]);
  assert.deepEqual(calls[0]?.params, { effort: "Alias" });
  assert.deepEqual(calls[1]?.params, { effort: "Canonical" });
  assert.equal(calls[3]?.params.text, "a literal note");
  assert.match(String(calls[3]?.params.requestId), /^[0-9a-f-]{36}$/);
  assert.deepEqual(calls[7]?.params, { effort: "Canonical", changes: { name: "New" } });

  for (const argv of [["note"], ["send", "worker", "message"]]) {
    await assert.rejects(run(argv, join(cwd, "no-owner")), (error: unknown) => {
      const result = error as Error & { code: number; stdout: string; stderr: string };
      assert.equal(result.code, 1);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /Install rex-effort-engine on PATH or start the Effort engine/);
      return true;
    });
  }
  assert.equal(calls.length, 8);
});
