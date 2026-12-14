const assert = require("node:assert/strict");
const { appendFileSync } = require("node:fs");
const { join } = require("node:path");

const [command, op, body] = process.argv.slice(2);
assert.equal(command, "desktop-workflow");
const params = JSON.parse(body);
appendFileSync(join(process.env.REX_EFFORT_HOME, "fallback.jsonl"), JSON.stringify({ op, params }) + "\n");
assert.equal(op, "burst.create");
console.log(JSON.stringify({
  ok: true,
  result: {
    phase: "started", effort: params.effort, requestId: params.requestId,
    name: "Worker", block: "block:worker", label: "Worker", harness: "settled",
  },
}));
