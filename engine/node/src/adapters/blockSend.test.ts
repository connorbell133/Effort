import assert from "node:assert/strict";
import { test } from "node:test";
import type { TerminalLead } from "../shared/projectOpen.ts";
import { createBlockSender } from "./blockSend.ts";
import { harnessFor } from "./harness/index.ts";

const target: TerminalLead = { project: "p", effort: "effort", block: "block:abc", kind: "opencode" };
const { effort, block } = target;
const text = "- read this file\nthen summarize it";
type IO = Parameters<typeof createBlockSender>[0];

function fixture(overrides: Partial<IO> = {}) {
  const commands: string[][] = [], changes: string[][] = [];
  const send = createBlockSender({
    foreground: async (id) => { assert.equal(id, block); return { argv0: "opencode" }; },
    projectLead: async (name) => {
      assert.equal(name, effort);
      return { config: { project_lead: "p" }, state: { project_lead: { block } } };
    },
    leadBinding: async () => assert.fail("terminal input requested a native binding"),
    recordedLog: async () => assert.fail("terminal input requested a transcript"),
    rex: async (...args) => { commands.push(args); },
    guard: async () => {},
    changed: (...args) => { changes.push(args); },
    ...overrides,
  });
  return { send, commands, changes };
}

test("the main send handler types into the exact OpenCode lead and presses Enter once", async () => {
  for (const field of ["argv0", "invoked_path", "path"]) {
    const { send, commands, changes } = fixture({
      foreground: async (id) => {
        assert.equal(id, block);
        return { [field]: field === "argv0" ? "opencode" : "/opt/homebrew/bin/opencode" };
      },
    });
    await send(effort, block, text, target);
    assert.deepEqual(commands, [["send", "-b", block, "--", text], ["send-key", "-b", block, "enter"]]);
    assert.deepEqual(changes, [[effort, block]]);
  }
});

test("only an error before the input is attempted says nothing was sent", async () => {
  const unlocked = { mark: async () => true, release: () => { throw Error("The lock file is gone."); } };
  // Released after the text was typed: the send may have landed, so it is not a refusal.
  const typed = fixture({ lockWork: async () => unlocked });
  await assert.rejects(typed.send(effort, block, text, target), { name: "UnknownDelivery" });
  assert.equal(typed.commands.length, 2);
  const locked = fixture({ lockWork: async () => { throw Error("The block is no longer in Atlas."); } });
  await assert.rejects(locked.send(effort, block, text, target), { name: "Error", message: "The block is no longer in Atlas." });
  assert.deepEqual(locked.commands, []);
});

test("typing over someone's unsent text is refused before the work advances; a bound native send never asks", async t => {
  const draft = { name: "Error", message: "Worker has unsent text at its prompt." };
  let marked = false;
  const overrides: Partial<IO> = {
    guard: async (...args) => { assert.deepEqual(args.slice(0, 2), [effort, block]); throw Error(draft.message); },
    lockWork: async () => ({ mark: async () => (marked = true), release: () => {} }),
  };
  const lead = fixture(overrides);
  await assert.rejects(lead.send(effort, block, text, target), draft);
  const worker = fixture({ ...overrides, recordedLog: async () => null });
  await assert.rejects(worker.send(effort, block, text), draft);
  assert.deepEqual([lead.commands, worker.commands, marked], [[], [], false]);

  // A recorded Codex thread that its server does not hold is typed too, so the draft refuses it as well.
  const server = harnessFor("codex")!.server!;
  const native = t.mock.method(server, "send", async () => false);
  const readiness = t.mock.method(server, "readiness", async (): Promise<"ready" | "notLoaded" | "unavailable"> => "notLoaded");
  const codex = fixture({
    ...overrides, foreground: async () => ({ argv0: "codex" }), recordedLog: async () => ({ kind: "codex", session: "thread-a" }),
  });
  await assert.rejects(codex.send(effort, block, text), draft);
  readiness.mock.mockImplementation(async () => { throw Error("disconnected"); });
  await assert.rejects(codex.send(effort, block, text), draft);
  assert.deepEqual([codex.commands, marked], [[], false]);

  // A ready server can still reject the turn, so the draft refuses before the server is asked to take it.
  readiness.mock.mockImplementation(async () => "ready" as const);
  await assert.rejects(codex.send(effort, block, text), draft);
  assert.deepEqual([codex.commands, native.mock.callCount(), marked], [[], 0, false]);

  // A bound lead is never typed, so its terminal's draft is left as it is.
  native.mock.mockImplementation(async () => true);
  const binding = { ...target, session: "thread-a", kind: "codex" } as const;
  await fixture({ ...overrides, leadBinding: async () => binding }).send(effort, block, text, binding);
  assert.deepEqual([native.mock.callCount(), marked], [1, true]);
});

test("a stale, unowned or differently occupied terminal rejects before either Rex command", async () => {
  const valid = { project_lead: { block } };
  for (const state of [
    { ...valid, closed: true }, { ...valid, archived: { [block]: {} } },
    { project_lead: { block: "block:def" } }, { project_lead: { block, starting: true } },
    { project_lead: { block, failed_start: true } },
  ]) {
    const { send, commands } = fixture({
      projectLead: async () => ({ config: { project_lead: "p" }, state }),
    });
    await assert.rejects(send(effort, block, text, target), /conversation changed/);
    assert.deepEqual(commands, []);
  }
  for (const proc of [{ argv0: "codex" }, { argv0: "zsh" }, { path: "/tmp/opencode-helper" }, {}]) {
    const { send, commands } = fixture({ foreground: async () => proc });
    await assert.rejects(send(effort, block, text, target), /conversation changed/);
    assert.deepEqual(commands, []);
  }
  const { send, commands } = fixture();
  for (const other of [{ ...target, project: "another" }, { ...target, effort: "another" }, { ...target, block: "block:def" }]) {
    await assert.rejects(send(effort, block, text, other), /conversation changed/);
  }
  assert.deepEqual(commands, []);
});

test("queued terminal input rechecks the registered lead after a replacement", async () => {
  let current = block;
  let started!: () => void, release!: () => void;
  const typing = new Promise<void>((resolve) => { started = resolve; });
  const held = new Promise<void>((resolve) => { release = resolve; });
  const commands: string[][] = [];
  const { send } = fixture({
    projectLead: async () => ({ config: { project_lead: "p" }, state: { project_lead: { block: current } } }),
    rex: async (...args) => {
      commands.push(args);
      if (args[0] === "send") { started(); await held; }
    },
  });
  const first = send(effort, block, "first", target);
  const second = send(effort, block, "second", target);
  await typing;
  current = "block:def";
  release();
  await first;
  await assert.rejects(second, /conversation changed/);
  assert.deepEqual(commands, [["send", "-b", block, "--", "first"], ["send-key", "-b", block, "enter"]]);
});

test("a lead changed while waiting for the work lock is refused without advancing work", async () => {
  let current = block, marked = false, released = false;
  let waiting!: () => void, acquired!: () => void;
  const requested = new Promise<void>(resolve => { waiting = resolve; });
  const workLock = new Promise<void>(resolve => { acquired = resolve; });
  const { send, commands } = fixture({
    projectLead: async () => ({ config: { project_lead: "p" }, state: { project_lead: { block: current } } }),
    lockWork: async () => {
      waiting();
      await workLock;
      return { mark: async () => (marked = true), release: () => { released = true; } };
    },
  });
  const pending = send(effort, block, "must stay here", target);
  await requested;
  current = "block:def";
  acquired();
  await assert.rejects(pending, /conversation changed/);
  assert.deepEqual(commands, []);
  assert.equal(marked, false);
  assert.equal(released, true);
});

test("native Codex sends use the bound session and never type a fallback after a refusal", async (t) => {
  const binding = { ...target, session: "thread-a", kind: "codex" } as const;
  const { send, commands } = fixture({ leadBinding: async () => binding });
  const transport = t.mock.method(harnessFor("codex")!.server!, "send", async () => true);
  await send(effort, block, text, binding);
  assert.deepEqual(transport.mock.calls[0]!.arguments.slice(1), ["thread-a", text]);
  transport.mock.mockImplementation(async () => false);
  await assert.rejects(send(effort, block, text, binding), /thread is unavailable/);
  await assert.rejects(send(effort, block, text, { ...binding, session: "old" }), /conversation changed/);
  assert.equal(transport.mock.callCount(), 2);
  assert.deepEqual(commands, []);
});

test("explicit terminal input for a detached Codex lead revalidates its saved conversation and Rex block", async (t) => {
  const binding = { ...target, session: "thread-a", kind: "codex" } as const;
  const detached = { ...binding, terminal: true } as const;
  let connected = false;
  const { send, commands, changes } = fixture({ leadBinding: async () => connected ? binding : { detached } });
  t.mock.method(harnessFor("codex")!.server!, "send", async () => assert.fail("terminal input used the daemon"));

  await assert.rejects(send(effort, block, text, binding), /conversation changed/);
  await assert.rejects(send(effort, block, text, { ...detached, session: "old" }), /conversation changed/);
  assert.deepEqual(commands, []);
  await send(effort, block, text, detached);
  assert.deepEqual(commands, [["send", "-s", block, "-b", block, "--", text], ["send-key", "-s", block, "-b", block, "enter"]]);
  assert.deepEqual(changes, [[effort, block]]);
  connected = true;
  await assert.rejects(send(effort, block, text, detached), /conversation changed/);
  assert.equal(commands.length, 2);
});

test("unbound shell input keeps the existing Rex text and Enter sequence", async () => {
  const { send, commands } = fixture({ foreground: async () => ({ path: "/bin/zsh" }), recordedLog: async () => null });
  await send(effort, block, text);
  assert.deepEqual(commands, [["send", "-b", block, "--", text], ["send-key", "-b", block, "enter"]]);
});

test("unbound input checks its thread after the work lock and before dispatch", async t => {
  let locked = false;
  let thread = "thread-before";
  const observed: string[] = [];
  const { send, commands } = fixture({
    foreground: async () => { assert.ok(locked); return { argv0: "codex" }; },
    recordedLog: async () => {
      assert.ok(locked);
      observed.push(thread);
      return { kind: "codex", session: thread };
    },
    lockWork: async () => {
      locked = true;
      return { mark: async () => { thread = "thread-after"; return true; }, release: () => { locked = false; } };
    },
  });
  t.mock.method(harnessFor("codex")!.server!, "readiness", async () => "ready" as const);
  const native = t.mock.method(harnessFor("codex")!.server!, "send", async () => assert.fail("a stale thread received the message"));
  await assert.rejects(send(effort, block, text), /conversation changed/);
  assert.deepEqual(observed, ["thread-before", "thread-after"]);
  assert.equal(native.mock.callCount(), 0);
  assert.deepEqual(commands, []);
  assert.equal(locked, false);
});
