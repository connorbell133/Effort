import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { RexTerminal, RexTerminalAttachment } from "./rexTerminal.ts";

test("a legacy mouse sequence at column 101 maps to the targeted Rex mouse event", async t => {
  const transport = await import("./rexTerminal.ts").catch(error => {
    if (error.code === "ERR_MODULE_NOT_FOUND" && error.message.includes("undici")) return null;
    throw error;
  });
  if (!transport) return t.skip("requires mac-app dependencies");
  const { legacyMouseEvent } = transport;
  assert.deepEqual(legacyMouseEvent(Uint8Array.of(27, 91, 77, 32, 133, 35)),
    { action: "press", button: "left", mods: "", x: 100, y: 2 });
  assert.throws(() => legacyMouseEvent(Uint8Array.of(128)), /binary mouse/);
});

test("host-authorized refresh preserves the native typing and resize round trips", async t => {
  const transport = await import("./rexTerminal.ts");
  const fixture = readFileSync(new URL("./fixtures/normal.snapshot", import.meta.url));
  const ack = Buffer.alloc(32);
  ack[0] = 129;
  const controls: { type: string; method?: string; api_revision?: number; api_min_revision?: number }[] = [];
  let simulatedMs = 0;
  let grid = { columns: 80, rows: 24, owner: null };
  type Socket = {
    readyState: number;
    onopen?: () => void;
    onmessage?: (event: { data: string | Buffer }) => void;
    close(): void;
    send(data: string | Buffer): void;
  };
  t.mock.method(transport.RexTerminal.prototype as unknown as { socket(path: string): Socket }, "socket", (path: string) => {
    const fake: Socket = {
      readyState: 1,
      close() { fake.readyState = 3; },
      send(data) {
        if (path === "data") {
          assert.deepEqual(data, Buffer.from([1]));
          queueMicrotask(() => {
            fake.onmessage?.({ data: ack });
            fake.onmessage?.({ data: fixture });
          });
          return;
        }
        const request = JSON.parse(String(data));
        controls.push(request);
        queueMicrotask(() => {
          if (request.type === "hello") {
            fake.onmessage?.({ data: '{"type":"welcome"}' });
            return;
          }
          simulatedMs++;
          if (request.method === "com.superlogical.terminal.resize") grid = { ...grid, ...request.payload.args };
          const payload = request.method === "com.superlogical.terminal.size" ? grid : { ticket: "" };
          fake.onmessage?.({ data: JSON.stringify({ id: request.id, type: "response", payload }) });
        });
      },
    };
    queueMicrotask(() => fake.onopen?.());
    return fake;
  });
  const attachment = {
    socketPath: "/tmp/fixture-rex.sock", session: "session:fixture", block: "block:fixture", rexHost: "rex-fixture", apiRevision: 37,
  };
  const measure = async (terminal: RexTerminal) => {
    const beforeInput = simulatedMs;
    await terminal.input("a");
    const typing = simulatedMs - beforeInput;
    const size = await terminal.size();
    const beforeResize = simulatedMs;
    const resized = await terminal.resize(90, 30, size.revision);
    assert.equal(resized?.columns, 90);
    return { typing, resize: simulatedMs - beforeResize };
  };

  const baseline = new transport.RexTerminal(attachment);
  t.after(() => baseline.close());
  assert.equal((await baseline.read()).kind, "snapshot");
  const before = await measure(baseline);
  baseline.close();

  let confirmRefresh = (_attachment: RexTerminalAttachment) => {};
  const refresh = new Promise<RexTerminalAttachment>(resolve => { confirmRefresh = resolve; });
  let approvals = 0;
  const terminal = new transport.RexTerminal(attachment, () => {
    approvals++;
    return approvals === 1 ? refresh : Promise.resolve({ ...attachment, session: "session:other" });
  });
  t.after(() => terminal.close());
  assert.equal((await terminal.read()).kind, "snapshot");
  const after = await measure(terminal);
  assert.deepEqual(before, { typing: 1, resize: 2 });
  assert.deepEqual(after, before);
  assert.equal(approvals, 0, "ordinary input and resize never authorize over the owner");
  assert.deepEqual(controls.filter(frame => frame.type === "hello").map(frame => [frame.api_revision, frame.api_min_revision]),
    [[37, 37], [37, 37]]);

  const count = controls.length;
  const refreshing = terminal.refresh();
  assert.equal(terminal.refresh(), refreshing);
  assert.equal(approvals, 1);
  assert.equal(controls.length, count, "wait for the host before requesting another data socket");
  confirmRefresh(attachment);
  await refreshing;
  assert.equal((await terminal.read()).kind, "snapshot");
  assert.equal(controls.at(-1)?.method, "data.connect");
  assert.equal(controls.length, count + 1, "refresh preserves the control connection");
  await assert.rejects(terminal.refresh(), /attachment changed/);
  assert.equal(controls.length, count + 1, "a mismatched refresh never connects");
  await assert.rejects(terminal.input("b"), /owning host could not confirm/);
});
