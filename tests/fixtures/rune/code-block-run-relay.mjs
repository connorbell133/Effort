// Disposable protocol peer. Synthetic Run always goes to the injected runner below.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { basename, join } from "node:path";
import { createInterface } from "node:readline";

const dir = process.argv.at(-1);
assert.match(basename(dir), /^eft393-run-proof-/);
const journal = join(dir, "synthetic-run.json");
const effort = "Run fixture";
const block = "block:source";
const created = "block:opened";
const command = "fixture only 雪\nnext";
const op = "window.run";
const lookup = "window.run.lookup";
const result = { status: "done", value: {
  session: "session:fixture", block: created, window: "window:fixture",
} };

function fakeRun(params) {
  assert.deepEqual(params, { effort, block, command, requireCwd: true, requestId: params.requestId });
  assert.match(params.requestId, /^[a-zA-Z0-9_-]{1,128}$/);
  // Exclusive creation is the fixture's one dispatch. It never spawns a program.
  const canonical = JSON.stringify(Object.fromEntries(Object.entries(params).sort(([a], [b]) => a.localeCompare(b))));
  const receipt = {
    operation: op, host: hostname(), effort, requestId: params.requestId,
    fingerprint: createHash("sha256").update(canonical).digest("hex"), result,
  };
  writeFileSync(journal, JSON.stringify(receipt), { flag: "wx", mode: 0o600 });
}

function readReceipt(params) {
  if (!existsSync(journal)) return null;
  const saved = JSON.parse(readFileSync(journal, "utf8"));
  return params.effort === saved.effort && params.requestId === saved.requestId
    && params.fingerprint === saved.fingerprint ? saved : null;
}

const emit = frame => process.stdout.write(JSON.stringify(frame) + "\n");
emit({ version: 1, engine: "typescript", link: "up" });
for await (const line of createInterface({ input: process.stdin })) {
  const frame = JSON.parse(line);
  const p = frame.params ?? {};
  const reply = result => emit({ version: 1, id: frame.id, result });
  switch (frame.op) {
    case "ping":
      reply({ runtime: "typescript", implementation: "effort-node", protocol: {
        version: 1, operations: ["portfolio", "board", "transcript.slice", "screen", op, lookup],
      } });
      break;
    case "portfolio": reply([{ name: effort, effort: true, live: true }]); break;
    case "board":
      assert.equal(p.effort, effort);
      reply({ name: effort, host: "local", blocks: [
        { id: block, name: "Synthetic worker", role: "agent", state: "idle", cwd: dir },
        { id: created, name: "Synthetic result", role: "agent", state: "idle" },
      ], inbox: [] });
      break;
    case "transcript.slice":
      assert.equal(p.effort, effort);
      reply({ start: 0, messages: p.block === block ? [{
        id: "fixture:message/1", role: "assistant", text: "```sh\n" + command + "\n```",
      }] : [] });
      break;
    case "screen": reply(""); break;
    case op:
      fakeRun(p);
      // Drop the first acknowledgement. The next relay can only read the saved receipt.
      process.exit(0);
      break;
    case lookup:
      assert.deepEqual(Object.keys(p).sort(), ["effort", "fingerprint", "requestId"]);
      reply(readReceipt(p));
      break;
    default:
      emit({ version: 1, id: frame.id, code: "unsupported_operation", error: "Synthetic fixture" });
  }
}
