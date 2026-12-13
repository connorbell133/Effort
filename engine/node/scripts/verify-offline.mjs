import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";

const call = promisify(execFile);
const decode = path => JSON.parse(readFileSync(path, "utf8"));

/** Runs in the same outside-checkout installation as the standalone wire smoke. */
export async function verifyOfflineInstall({ entry, legacy, temp, home, state, env }) {
  const invoke = (executable, args, options = {}) => spawnSync(process.execPath, [executable, ...args], {
    env, cwd: temp, encoding: "utf8", timeout: 10_000, ...options,
  });
  const verify = (result, status) => {
    assert.ifError(result.error);
    assert.equal(result.signal, null, result.stderr);
    assert.equal(result.status, status, result.stderr);
    return result;
  };
  const quiet = result => {
    verify(result, 0);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
  };

  const ghost = join(home, "efforts", "Offline.json");
  const stateFile = join(state, "offline-state.json");
  writeFileSync(ghost, JSON.stringify({ session: "Missing Rex session", state: stateFile }));
  const diagnosis = JSON.parse(verify(invoke(entry, ["doctor", "Offline"]), 0).stdout);
  assert.ok(diagnosis.problems.some(problem => problem.includes("no Rex session named 'Missing Rex session'")));
  if (legacy) {
    const report = verify(invoke(legacy, ["-e", ghost, "doctor", "--json"]), 0);
    assert.deepEqual(JSON.parse(report.stdout), { problems: diagnosis.problems });
    assert.equal(report.stderr, "");
    const text = verify(invoke(legacy, ["-e", "Offline", "doctor"]), 1);
    assert.equal(text.stdout, diagnosis.problems.join("\n") + "\n");
    assert.equal(text.stderr, "");

    const callers = ["first", "second"].map(value => call(process.execPath, [
      legacy, "-e", ghost, "config", "set", "fixture." + value, value,
    ], { env, cwd: temp, encoding: "utf8", timeout: 10_000 }));
    for (const result of await Promise.all(callers)) assert.equal(result.stderr, "");
    assert.deepEqual(decode(ghost).fixture, { first: "first", second: "second" });

    const week = ["--week", "2026-01-05", "--as-of", "2026-01-12T00:00:00Z"];
    const scorecard = verify(invoke(legacy, ["scorecard", ...week, "--json"]), 0);
    assert.equal(JSON.parse(scorecard.stdout).scope, "device");
    assert.equal(scorecard.stderr, "");
    writeFileSync(join(home, "telemetry-consent.json"), '{"diagnostics":false,"usage":false}', { mode: 0o600 });
    const denied = verify(invoke(legacy, ["scorecard", ...week, "--posthog"], {
      env: { ...env, REX_EFFORT_POSTHOG_PROJECT_TOKEN: "phc_fixture_no_usage_grant" },
    }), 1);
    assert.equal(denied.stdout, "");
    assert.equal(denied.stderr, "Enable local usage consent before publishing a scorecard.\n");
    assert.equal(existsSync(join(state, "telemetry-publisher.key")), false);
  }

  const block = "block:offline-hook";
  const hook = { env: { ...env, REX_BLOCK: block, REX_EFFORT_HOOK_TARGET: JSON.stringify({ block, effort: "Offline" }) } };
  quiet(invoke(entry, ["transcript"], {
    ...hook, input: JSON.stringify({ session_id: "offline-fixture-thread", transcript_path: join(temp, "offline.jsonl") }),
  }));
  assert.equal(decode(stateFile).transcripts[block].session_id, "offline-fixture-thread");
  if (legacy) quiet(invoke(legacy, ["-e", ghost, "transcript"], { ...hook, input: "{malformed" }));
  quiet(invoke(entry, ["touched", "--check"], { ...hook, input: "{malformed" }));
  assert.equal(decode(stateFile).transcripts[block].session_id, "offline-fixture-thread");

  if (legacy) {
    const parked = entry + ".offline-fixture";
    renameSync(entry, parked);
    try {
      const missing = verify(invoke(legacy, ["-e", "Offline", "doctor"]), 78);
      assert.equal(missing.stdout, "");
      assert.match(missing.stderr, /Effort engine executable is missing.*Reinstall Effort/);
      writeFileSync(entry, 'console.error("Unknown engine command: doctor"); process.exitCode = 1;\n', { mode: 0o700 });
      const incompatible = verify(invoke(legacy, ["-e", "Offline", "doctor"]), 78);
      assert.equal(incompatible.stdout, "");
      assert.equal(incompatible.stderr, "The installed Effort engine does not support local diagnosis. Reinstall Effort.\n");
    } finally {
      rmSync(entry, { force: true });
      renameSync(parked, entry);
    }
  }

  for (const name of ["serve.sock", "serve.lock", "serve.start.lock"])
    assert.equal(existsSync(join(state, name)), false, "offline inspection must not claim the engine owner");
  console.log(legacy
    ? "Installed offline repair, quiet hooks, consent, and private diagnosis verified without starting an owner"
    : "Installed private diagnosis and quiet hooks verified without starting an owner");
}
