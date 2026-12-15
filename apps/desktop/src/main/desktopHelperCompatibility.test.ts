import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { EngineError } from "@effort/client-ts";
import { fromForwardedDesktop } from "./desktopHelperCompatibility.ts";
import { desktopDiagnostics } from "./desktopDiagnostics.ts";
import { desktopTranscript } from "./desktopTranscript.ts";

test("private helpers are selected only for known older local owners missing a capability", async t => {
  const directory = await mkdtemp(join(tmpdir(), "effort-helper-compatibility-"));
  const entry = join(directory, "helper.mjs");
  await writeFile(entry, `
    import { createInterface } from "node:readline";
    for await (const line of createInterface({ input: process.stdin })) {
      const input = JSON.parse(line);
      console.log(JSON.stringify({ id: input.id, result: { helper: process.argv[2], payload: input.value } }));
    }
  `);
  t.mock.property(process, "env", { ...process.env, REX_EFFORT_ENGINE_ENTRY: entry, REX_EFFORT_ENGINE_EXECUTABLE: "", SHELL: "/bin/sh" });
  let version = 0;
  let operations: string[] = [];
  let dispatches = 0;
  let legacyHelperAvailable = true;
  let implementation: string | null = null;
  const generation = Symbol();
  const owner = () => ({ generation, version, operations, implementation, legacyHelperAvailable, assertCurrent() {}, onDisconnect() { return () => {}; } });
  const diagnostics = desktopDiagnostics("1.2.3", async () => ({
    ...owner(), host: "local",
    async request() {
      dispatches++;
      throw new EngineError("disconnected_after_dispatch", "The owner disconnected after recording.");
    },
  }));
  const transcript = desktopTranscript(() => {}, async host => ({
    ...owner(), host,
    async locate() { throw Error("Unexpected typed lookup"); },
    subscribe: () => () => {},
    async read() { throw Error("Unexpected typed dispatch"); },
  }));
  t.after(async () => {
    transcript.stop();
    await diagnostics.stop();
    await rm(directory, { recursive: true, force: true });
  });
  const event = { code: "electron.renderer-crash", frame: "electron.window" };
  const target = { block: "block:worker", effort: "Fixture" };

  assert.deepEqual(await diagnostics.request("incident.record", event), { helper: "desktop-diagnostics", payload: event });
  assert.deepEqual(await transcript.read("session", target), { helper: "desktop-transcript" });
  await assert.rejects(transcript.read("session", { ...target, host: "studio" }), /selected host does not support/);
  await assert.rejects(fromForwardedDesktop(() => transcript.read("session", target)), { code: "unsupported_operation" });
  legacyHelperAvailable = false;
  await assert.rejects(diagnostics.request("incident.record", event), { code: "unsupported_operation" });
  let traced = 0;
  await diagnostics.trace("client", "board", async carrier => { assert.deepEqual(carrier, {}); traced++; });
  assert.equal(traced, 1);
  assert.equal(dispatches, 0);
  legacyHelperAvailable = true;

  implementation = "effort-python-peer";
  await assert.rejects(diagnostics.request("incident.record", event), { code: "unsupported_operation" });
  await assert.rejects(transcript.read("session", target), { code: "unsupported_operation" });
  implementation = "effort-node";
  assert.deepEqual(await transcript.read("session", target), { helper: "desktop-transcript" });

  version = 2;
  await assert.rejects(diagnostics.request("incident.record", event), /Unsupported engine protocol/);
  await assert.rejects(transcript.read("session", target), /Unsupported engine protocol/);
  version = 1;
  assert.deepEqual(await diagnostics.request("incident.record", event), { helper: "desktop-diagnostics", payload: event });

  operations = ["diagnostics.incidents.record"];
  await assert.rejects(diagnostics.request("incident.record", event), /disconnected after recording/);
  assert.equal(dispatches, 1, "an ambiguous typed write never starts the helper");
});

test("typed transcript events invalidate exact observed blocks and the disconnected host only", async t => {
  type Listener = Parameters<Awaited<ReturnType<NonNullable<Parameters<typeof desktopTranscript>[1]>>>["subscribe"]>[0];
  const listeners = new Map<string, Listener>();
  const calls: unknown[] = [];
  const changed: string[] = [];
  const owner = (host: string) => ({
    host, generation: Symbol(host), version: 1, implementation: "effort-node", legacyHelperAvailable: false, assertCurrent() {}, onDisconnect() { return () => {}; },
    operations: ["transcript.resolve", "transcript.slice", "transcript.image", "transcript.session"],
    async locate() { return "One"; },
    async read(op: string, params: object): Promise<never> { calls.push([host, op, params]); throw Error("Typed read closed"); },
    subscribe(listener: Listener) { listeners.set(host, listener); return () => listeners.delete(host); },
  });
  const local = owner("local");
  const studio = owner("studio");
  const transcript = desktopTranscript(block => changed.push(block), async host => host === "local" ? local : studio);
  t.after(() => transcript.stop());
  const first = { effort: "One", block: "block:shared" };
  const second = { effort: "Two", block: "block:shared", host: "studio" };

  await assert.rejects(transcript.read("slice", { ...first, query: {} }), /Typed read closed/);
  await assert.rejects(transcript.read("session", second), /Typed read closed/);
  assert.deepEqual(calls, [
    ["local", "slice", { ...first, query: {} }],
    ["studio", "session", { effort: "Two", block: "block:shared" }],
  ]);
  listeners.get("studio")!.changed(first);
  assert.deepEqual(changed, []);
  listeners.get("studio")!.changed({ effort: "Two", block: "block:shared" });
  listeners.get("studio")!.disconnected();
  assert.deepEqual(changed, ["block:shared@studio", "block:shared@studio"]);
  assert.equal(listeners.has("local"), true);
});

test("typed trace spans finish with the receiver that started them", async () => {
  let current = "first";
  const calls: unknown[] = [];
  const traceparent = "00-0123456789abcdef0123456789abcdef-0123456789abcdef-01";
  const diagnostics = desktopDiagnostics("1.2.3", async () => {
    const receiver = current;
    return {
      host: "local", generation: Symbol(receiver), version: 1, implementation: "effort-node", legacyHelperAvailable: false, assertCurrent() {}, onDisconnect() { return () => {}; },
      operations: ["diagnostics.trace.begin", "diagnostics.trace.end"],
      async request(op, params) {
        calls.push([receiver, op, params]);
        if (op === "diagnostics.trace.begin") return { span: 1, traceparent };
        return null;
      },
    };
  });
  await diagnostics.trace("client", "board", carrier => {
    assert.equal(carrier.traceparent, traceparent);
    current = "replacement";
  });
  assert.deepEqual(calls, [
    ["first", "diagnostics.trace.begin", { boundary: "client", name: "board", parent: undefined }],
    ["first", "diagnostics.trace.end", { span: 1, failed: false }],
  ]);
});
