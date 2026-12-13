import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";

const path = "engine/node/src/engine/checkoutRuntime.test.ts";
const original = readFileSync(path, "utf8");
const mode = process.argv[2];
assert.ok(["old", "fixed"].includes(mode));
function replace(source, anchor, content) {
  assert.equal(source.split(anchor).length, 2, "Unique instrumentation anchor missing");
  return source.replace(anchor, () => content);
}
let source = replace(original,
  '  const pid = join(dir, "setup.pid");',
  '  const pid = join(dir, "setup.pid");\n  const actualPid = join(dir, "actual.pid");\n  const openGate = join(dir, "publish");');
source = replace(source,
  '    setup: "echo $$ > " + JSON.stringify(pid) + "; sleep 300",',
  '    setup: "echo $$ > " + JSON.stringify(actualPid) + "; : > " + JSON.stringify(pid) +\n' +
  '      "; while [ ! -f " + JSON.stringify(openGate) + " ]; do sleep 0.05; done; echo $$ > " + JSON.stringify(pid) + "; sleep 300",');
if (mode === "old") {
  source = replace(source, '  const setup = Number(readFileSync(pid, "utf8"));\n  await wait(750);',
    '  const setup = Number(readFileSync(pid, "utf8"));\n  writeFileSync(openGate, "");\n  await wait(750);');
} else {
  source = replace(source, '      const record = existsSync(pid) ? readFileSync(pid, "utf8") : "";',
    '      const record = existsSync(pid) ? readFileSync(pid, "utf8") : "";\n' +
    '      if (record === "" && existsSync(pid)) writeFileSync(openGate, "");');
}
source = replace(source, '  assert.throws(() => process.kill(setup, 0), { code: "ESRCH" });',
  '  const shell = Number(readFileSync(actualPid, "utf8"));\n' +
  '  assert.ok(Number.isSafeInteger(shell) && shell > 0);\n' +
  '  assert.throws(() => process.kill(shell, 0), { code: "ESRCH" });\n' +
  '  assert.equal(existsSync(path), false);\n' +
  '  assert.equal(runGit("branch", "--list", "worker"), "");\n' +
  '  console.log("Publication probe selected=" + (setup === 0 ? "zero" : "positive") + "; real shell ESRCH; worktree and branch removed");\n' +
  '  assert.throws(() => process.kill(setup, 0), { code: "ESRCH" });');
writeFileSync(path, source);
