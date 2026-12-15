import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import { test } from "node:test";

test("the private desktop diagnostics helper persists bounded incidents without a session owner", t => {
  const state = mkdtempSync(join(tmpdir(), "effort-desktop-diagnostics-"));
  t.after(() => rmSync(state, { force: true, recursive: true }));
  const incident = { code: "electron.renderer-crash", frame: "electron.window" };
  const request = (...rows: object[]) => {
    const executable = fileURLToPath(new URL("../../bin/rex-effort-engine", import.meta.url));
    const command = spawnSync(process.execPath, [executable, "desktop-diagnostics", "1.2.3"], {
      env: { HOME: state, REX_EFFORT_STATE: state, REX_EFFORT_HOME: join(state, "config") },
      input: rows.map((row, i) => JSON.stringify({ id: i + 1, ...row }) + "\n").join(""), encoding: "utf8",
    });
    assert.equal(command.status, 0, command.stderr);
    return command.stdout.trim().split("\n").map(line => JSON.parse(line));
  };
  const written = request(
    { op: "incident.record", value: incident },
    { op: "incident.record", value: { ...incident, text: "private details" } },
    { op: "incident.read" },
  );
  assert.equal(written[0].result, null);
  assert.ok(written[1].error);
  assert.equal(written[2].result.incidents[0].count, 1);
  assert.equal(written[2].result.incidents[0].build, "1.2.3");
  assert.ok(!readFileSync(join(state, "desktop-incidents.json"), "utf8").includes("private details"));
  assert.deepEqual(request({ op: "incident.read" })[0].result, written[2].result);
});

test("desktop spans preserve their parent across the helper and drain to the opt-in local file", async t => {
  const state = mkdtempSync(join(tmpdir(), "effort-desktop-traces-"));
  const trace = join(state, "trace.jsonl");
  const executable = fileURLToPath(new URL("../../bin/rex-effort-engine", import.meta.url));
  const child = spawn(process.execPath, [executable, "desktop-diagnostics", "1.2.3"], {
    env: { HOME: state, REX_EFFORT_HOME: state, REX_EFFORT_STATE: state, REX_EFFORT_TRACE_FILE: trace },
    stdio: ["pipe", "pipe", "inherit"],
  });
  const stopped = once(child, "close");
  const replies = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  t.after(async () => {
    child.kill();
    await stopped;
    rmSync(state, { force: true, recursive: true });
  });
  let id = 0;
  const send = async (op: string, value: object) => {
    child.stdin.write(JSON.stringify({ id: ++id, op, value }) + "\n");
    const reply = await replies.next();
    assert.equal(reply.done, false);
    const row = JSON.parse(reply.value);
    assert.equal(row.id, id);
    assert.ok(!row.error, row.error);
    return row.result;
  };
  const ipc = await send("trace.begin", { boundary: "ipc", name: "board" });
  const call = await send("trace.begin", { boundary: "client", name: "board", parent: ipc.traceparent });
  assert.match(call.traceparent, /^00-[a-f0-9]{32}-[a-f0-9]{16}-01$/);
  await send("trace.end", { span: call.span, failed: false });
  await send("trace.end", { span: ipc.span, failed: false });
  child.stdin.end();
  assert.equal((await stopped)[0], 0);
  const spans = readFileSync(trace, "utf8").trim().split("\n").map(line => JSON.parse(line));
  const parent = spans.find(span => span.name === "effort.ipc.board");
  const nested = spans.find(span => span.name === "effort.client.board");
  assert.equal(nested.traceId, parent.traceId);
  assert.equal(nested.parentSpanId, parent.spanId);
});

test("typed diagnostics validates event fields, scopes trace lifetime and flushes accepted spans", async t => {
  const state = mkdtempSync(join(tmpdir(), "effort-typed-diagnostics-"));
  const trace = join(state, "trace.jsonl");
  t.mock.property(process, "env", { HOME: state, REX_EFFORT_HOME: state, REX_EFFORT_STATE: state, REX_EFFORT_TRACE_FILE: trace });
  t.after(() => rmSync(state, { force: true, recursive: true }));
  const { createDesktopDiagnosticsReceiver } = await import("./desktopDiagnostics.ts");
  const receiver = createDesktopDiagnosticsReceiver(state);
  const first = receiver.connect();
  const other = receiver.connect();
  t.after(async () => { await first.close(); await other.close(); });

  const build = "1.2.3";
  const event = { code: "electron.renderer-crash", frame: "electron.window" } as const;
  await first.request("diagnostics.incidents.record", { build, event });
  await assert.rejects(first.request("diagnostics.incidents.record", { build, event: { ...event, text: "never store this" } } as { build: string; event: typeof event }), /Invalid/);
  const preview = await other.request("diagnostics.incidents.read", { build });
  assert.equal(preview.incidents[0]?.count, 1);
  assert.doesNotMatch(readFileSync(join(state, "desktop-incidents.json"), "utf8"), /never store this/);
  assert.equal(await first.request("diagnostics.trace.begin", { boundary: "client", name: "arbitrary secret" }), null);
  const span = await first.request("diagnostics.trace.begin", { boundary: "client", name: "board" });
  assert.ok(span && "span" in span);
  await other.request("diagnostics.trace.end", { span: span.span, failed: false });
  await other.close();
  await first.close();
  const spans = readFileSync(trace, "utf8").trim().split("\n").map(line => JSON.parse(line));
  assert.equal(spans.length, 1);
  assert.equal(spans[0].name, "effort.client.board");
  assert.equal(spans[0].errorType, "operation_failed", "only a disconnect closed the span");
});
