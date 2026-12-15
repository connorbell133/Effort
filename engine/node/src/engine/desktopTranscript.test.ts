import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";

test("the installed desktop transcript reader preserves cursors and notices changes with no owner or Rex", { timeout: 10_000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), "effort-desktop-transcript-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const block = "block:chat";
  const transcript = join(dir, "test.jsonl");
  const state = join(dir, "state", "fixture");
  const user = (message: string) => JSON.stringify({ type: "user", uuid: message, message: { role: "user", content: message } }) + "\n";
  await mkdir(state, { recursive: true });
  await writeFile(transcript, user("first"));
  await writeFile(join(state, "state.json"),
    JSON.stringify({ transcripts: { [block]: { kind: "claude", transcript_path: transcript, session_id: "demo" } } }));
  const entry = fileURLToPath(new URL("../../bin/rex-effort-engine", import.meta.url));
  const start = () => {
    const child = spawn(process.execPath, [entry, "desktop-transcript"], {
      env: { ...process.env, HOME: dir, PATH: dir, REX_EFFORT_STATE: join(dir, "state") },
    });
    t.after(() => child.kill());
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    const pending = new Map<number, (reply: any) => void>();
    let next = 0;
    let changed!: (block: string) => void;
    const change = new Promise<string>(resolve => { changed = resolve; });
    lines.on("line", line => {
      const message = JSON.parse(line);
      if (message.changed) changed(message.changed);
      else pending.get(message.id)?.(message);
    });
    return {
      change,
      call(op: string, params: object = {}) {
        const id = ++next;
        const reply = new Promise<any>(resolve => pending.set(id, resolve));
        child.stdin.write(JSON.stringify({ id, op, block, ...params }) + "\n");
        return reply;
      },
      async close() {
        child.stdin.end();
        assert.deepEqual(await once(child, "close"), [0, null]);
      },
    };
  };
  const host = start();
  const first = (await host.call("slice")).result;
  assert.deepEqual(first.messages.map((m: { text: string }) => m.text), ["first"]);
  assert.equal((await host.call("session")).result.session, "demo");
  await appendFile(transcript, user("second"));
  assert.equal(await host.change, block);
  const updated = (await host.call("slice", { query: { log: first.log, rev: first.rev } })).result;
  assert.equal(updated.log, first.log);
  assert.deepEqual(updated.messages.map((m: { text: string }) => m.text), ["second"]);
  assert.match((await host.call("slice", { block: "../test.jsonl" })).error, /recorded Rex block/);
  await host.close();
  const restarted = start();
  const recovered = (await restarted.call("slice", { query: {
    log: updated.log, rev: updated.rev, start: 0, continuity: updated.continuity,
  } })).result;
  assert.notEqual(recovered.log, updated.log);
  assert.equal(recovered.restored, true);
  assert.deepEqual(recovered.messages.map((m: { text: string }) => m.text), ["first", "second"]);
  await restarted.close();
});

test("typed transcript reads scope identical block IDs to their configured effort", { timeout: 8000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), "effort-transcript-scope-"));
  const home = join(root, "config");
  const state = join(root, "state");
  t.mock.property(process, "env", { ...process.env, REX_EFFORT_HOME: home, REX_EFFORT_STATE: state });
  const { createTranscriptConnection, resolveDesktopTranscript } = await import("./desktopTranscript.ts");
  const block = "block:chat";
  let notify!: (target: { effort: string; block: string }) => void;
  const change = new Promise(resolve => { notify = resolve; });
  const reader = createTranscriptConnection(notify);
  t.after(async () => { reader.close(); await rm(root, { recursive: true, force: true }); });
  await mkdir(join(home, "efforts"), { recursive: true });

  const record = (value: object) => JSON.stringify(value) + "\n";
  const user = (text: string) => record({ type: "user", uuid: text, message: { role: "user", content: text } });
  for (const [effort, image] of [["First", "YQ=="], ["Second", "Yg=="]]) {
    const directory = join(state, effort);
    const transcript = join(directory, "chat.jsonl");
    await mkdir(directory, { recursive: true });
    await writeFile(join(home, "efforts", effort + ".json"), JSON.stringify({ session: effort }));
    await writeFile(transcript, user(effort) + record({ type: "user", uuid: "tool-reply", message: {
      content: [{ type: "tool_result", tool_use_id: "tool-image", content: [{ type: "image", source: {
        type: "base64", media_type: "image/png", data: image,
      } }] }],
    } }));
    const entry = { kind: "claude", session_id: "session-" + effort, [effort === "Second" ? "transcript" : "transcript_path"]: transcript };
    await writeFile(join(directory, "state.json"), JSON.stringify({ [effort === "Second" ? "archived" : "transcripts"]: { [block]: entry } }));
  }

  const first = { effort: "First", block };
  const second = { effort: "Second", block };
  await assert.rejects(resolveDesktopTranscript(block), /more than one effort/);
  assert.equal(await resolveDesktopTranscript("block:missing"), null);
  const a = await reader.read("transcript.slice", first);
  const b = await reader.read("transcript.slice", second);
  assert.equal(a.messages[0]?.text, "First");
  assert.equal(b.messages[0]?.text, "Second");
  assert.equal(await reader.read("transcript.image", { ...second, tool: "tool-image", index: 0 }), "data:image/png;base64,Yg==");
  assert.equal((await reader.read("transcript.session", second))?.session, "session-Second");
  await appendFile(join(state, "First", "chat.jsonl"), user("next"));
  assert.deepEqual(await change, first);
  assert.ok((await reader.read("transcript.slice", { ...first, query: { log: a.log, rev: a.rev } })).messages.some(message => message.text === "next"));
  assert.deepEqual((await reader.read("transcript.slice", { effort: "First", block: "block:missing" })).messages, []);
  await assert.rejects(reader.read("transcript.slice", { ...first, rawPath: "/untrusted" } as typeof first), /Unexpected/);
  await writeFile(join(home, "efforts", "Broken.json"), JSON.stringify({ session: "Broken", state: "" }));
  await assert.rejects(reader.read("transcript.slice", { ...first, effort: "Broken" }), /Could not read/);
  await assert.rejects(reader.read("transcript.slice", { ...first, query: { rawPath: "/untrusted" } as {} }), /Invalid transcript/);
  reader.close();
  await assert.rejects(reader.read("transcript.slice", first), /busy or closed/);
});
