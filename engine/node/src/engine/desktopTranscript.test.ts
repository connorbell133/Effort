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
