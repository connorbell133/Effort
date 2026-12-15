import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { EngineError } from "../shared/engineProtocol.ts";
import { UnknownDelivery } from "../shared/signalProtocol.ts";
import { commandFailure, type CommandOutcome } from "./commandMetrics.ts";

const cli = fileURLToPath(new URL("../../../../bin/rex-effort", import.meta.url));
const collector = new URL("./commandMetrics.ts", import.meta.url).href;
const day = () => new Date().toISOString().slice(0, 10);

function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "effort-command-outcomes-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { ...process.env, REX_EFFORT_HOME: dir, REX_EFFORT_STATE: dir, REX_EFFORT_TRACE_FILE: "", REX_BLOCK: "" };
  const run = (args: string[], actor = "") => {
    const result = spawnSync(process.execPath, args, { encoding: "utf8", env: { ...env, REX_EFFORT_BY: actor }, timeout: 5_000 });
    assert.ifError(result.error);
    return result;
  };
  return { dir, root: join(dir, "command-outcomes"), run };
}

test("settled CLI results are counted without traces or private arguments", t => {
  const { root, run } = fixture(t);
  const success = run([cli, "settings", "--global", "--json"], "app");
  assert.equal(success.status, 0);
  assert.ok(JSON.parse(success.stdout).length > 0);
  const failed = run([cli, "project-lead", "--repo", "/seed-private-missing-folder", "--inspect"], "automation");
  assert.equal(failed.status, 1);
  assert.equal(failed.stderr, "Choose an existing project directory.\n");
  assert.equal(run([cli, "settings", "--help"]).status, 0);
  assert.equal(run([cli, "unregistered-seed-private-command"]).status, 1);

  const files = readdirSync(root);
  const items = files.flatMap(name => {
    const path = join(root, name);
    assert.equal(statSync(path).mode & 0o777, 0o600);
    const content = readFileSync(path, "utf8");
    assert.doesNotMatch(content, /seed-private|[\".]traceId|REX_EFFORT/);
    return content.trim().split(/\n+/).map(line => JSON.parse(line) as CommandOutcome);
  });
  assert.deepEqual(items.sort((a, b) => a.at - b.at).map(({ command, origin, outcome }) => ({ command, origin, outcome })), [
    { command: "settings", origin: "interactive", outcome: "succeeded" },
    { command: "project-lead", origin: "automation", outcome: "failed" },
  ]);
  assert.equal(new Set(items.map(({ id }) => id)).size, 2);
  assert.equal(statSync(root).mode & 0o777, 0o700);
});

test("a torn row leaves a readable local history and known incomplete coverage", t => {
  const { root, run } = fixture(t);
  assert.equal(run([cli, "settings", "--global", "--json"]).status, 0);
  const file = join(root, readdirSync(root)[0]!);
  writeFileSync(file, readFileSync(file) + '{"truncated":"SECRET', { mode: 0o600 });
  assert.equal(run([cli, "settings", "--global", "--json"]).status, 0);
  const result = run(["--input-type=module", "-e", `
    import { readCommandOutcomes } from ${JSON.stringify(collector)};
    console.log(JSON.stringify(readCommandOutcomes(0, Date.now() + 1)));
  `]);
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.records.length, 2);
  assert.equal(report.available, true);
  assert.equal(report.incomplete, true);
  assert.doesNotMatch(result.stdout, /SECRET/);
});

test("outcome logging leaves CLI streams and a symlink target intact when storage rejects the destination", t => {
  const { dir, root, run } = fixture(t);
  const target = join(dir, "private-file");
  writeFileSync(target, "untouched\n", { mode: 0o600 });
  mkdirSync(root, { mode: 0o700 });
  symlinkSync(target, join(root, day() + ".jsonl"));
  const result = run([cli, "settings", "--global", "--json"]);
  assert.equal(result.status, 0);
  assert.equal(result.stderr, "");
  assert.ok(JSON.parse(result.stdout).length > 0);
  assert.equal(readFileSync(target, "utf8"), "untouched\n");
});

test("only typed transport and exit states classify a cancellation or unconfirmed dispatch", () => {
  assert.equal(commandFailure(new EngineError("cancelled_before_dispatch", "secret")), "cancelled");
  assert.equal(commandFailure(new Error("secret", { cause: new EngineError("disconnected_after_dispatch", "secret") })), "uncertain");
  assert.equal(commandFailure(new UnknownDelivery()), "uncertain");
  assert.equal(commandFailure({ exitCode: 130 }), "cancelled");
  assert.equal(commandFailure(Error("cancelled with secret text")), "failed");
});
