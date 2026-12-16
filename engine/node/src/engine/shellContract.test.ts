import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { interruptAfter, observed, shellHome, type Transcript } from "./fixtures/shellTranscript.ts";

const ok = (stdout = ""): Transcript => ({ code: 0, signal: null, stdout, stderr: "" });
const failed = (stderr: string, code = 1): Transcript => ({ code, signal: null, stdout: "", stderr });
const denied = failed("already held: db:fixture (held by Holder). Holds are exclusive: release them there, or hold --wait\n");
const timedOut = failed("timeout: Worker is not done after 0s (state working)\n", 124);
const wait = ["wait", "Worker", "--until", "done", "--timeout", "0"];
const hold = ["hold", "--for", "Worker", "db:fixture"];

function seed(f: ReturnType<typeof shellHome>) {
  const named = join(f.config, "efforts", "Fixture.json");
  const state = join(f.state, "Fixture", "state.json");
  writeFileSync(named, JSON.stringify({ session: "Fixture", checkout: f.cwd, interval: 3600, pr_poll_seconds: 3600 }));
  writeFileSync(state, JSON.stringify({
    holds: { "block:holder": ["db:fixture"] }, notes: ["old note", "2026-01-02 03:04 new note"],
  }));
  // This file uses the same Rex session name as Fixture, but its data and identity belong only to the caller.
  const external = join(f.home, "chosen", "explicit.json");
  mkdirSync(join(f.home, "chosen"));
  writeFileSync(external, JSON.stringify({ session: "Fixture", state: join(f.home, "chosen", "state.json") }));
  writeFileSync(join(f.home, "chosen", "state.json"), '{"notes":["explicit config note"]}');
  return { named, state, external };
}

test("shell baseline freezes JSON, literal argv, explicit config and quiet stdin hooks", async t => {
  const f = shellHome(t);
  const { state, external } = seed(f);
  const named = ["-e", "Fixture"];
  assert.deepEqual(await f.run([...named, "note", "--json"]),
    ok('[{"n":2,"at":"2026-01-02 03:04","text":"new note"},{"n":1,"at":null,"text":"old note"}]\n'));
  assert.deepEqual(await f.run(["--effort=" + external, "note", "--json"]),
    ok('[{"n":1,"at":null,"text":"explicit config note"}]\n'));
  const appended = await f.run([...named, "note", "--json", "--", "--literal-option"]);
  assert.equal(appended.code, 0);
  assert.equal(appended.signal, null);
  assert.equal(appended.stderr, "");
  const date = JSON.parse(appended.stdout)[0].at;
  assert.match(date, /^\d{4}-\d\d-\d\d \d\d:\d\d$/);
  assert.equal(appended.stdout.replace(date, "<minute>"),
    '[{"n":3,"at":"<minute>","text":"--literal-option"},{"n":2,"at":"2026-01-02 03:04","text":"new note"},{"n":1,"at":null,"text":"old note"}]\n');
  assert.deepEqual(await f.run(["not-a-command"]), failed("unknown command: not-a-command\n"));
  assert.deepEqual(await f.run([...named, "archive", "--unknown"]), failed("unknown option: --unknown\n"));

  const env = { REX_BLOCK: "block:worker" };
  const transcript = join(f.home, "recorded.jsonl");
  assert.deepEqual(await f.run([...named, "transcript"], {
    env, stdin: JSON.stringify({ session_id: "fixture-run", transcript_path: transcript }) + "\n",
  }), ok());
  assert.deepEqual(JSON.parse(readFileSync(state, "utf8")).transcripts["block:worker"],
    { session_id: "fixture-run", transcript_path: transcript });
  for (const argv of [["transcript"], ["touched"], ["touched", "--check"]])
    assert.deepEqual(await f.run([...named, ...argv], { env, stdin: "{not JSON\n" }), ok());
  assert.equal(existsSync(join(f.state, "serve.sock")), false);
});

test("shell baseline keeps offline diagnosis, denial, wait timeout and interrupt streams distinct", async t => {
  const f = shellHome(t);
  const { state } = seed(f);
  const ghostPath = join(f.config, "efforts", "Ghost.json");
  writeFileSync(ghostPath, '{"session":"Ghost"}');
  const doctorArgs = ["-e", "Ghost", "doctor"];
  const problem = "no Rex session named 'Ghost': rex-effort new, or fix \"session\" in " + ghostPath;
  const doctor = await f.run(doctorArgs);
  assert.equal(doctor.code, 1);
  assert.equal(doctor.signal, null);
  assert.equal(doctor.stderr, "");
  assert.ok(doctor.stdout.endsWith(problem + "\n"));
  const report = await f.run([...doctorArgs, "--json"]);
  assert.equal(report.code, 0);
  assert.equal(report.signal, null);
  assert.equal(report.stderr, "");
  assert.deepEqual(JSON.parse(report.stdout).problems, doctor.stdout.trimEnd().split("\n"));
  assert.equal(existsSync(join(f.state, "serve.sock")), false, "doctor did not start an owner");

  const args = ["-e", "Fixture"];
  assert.deepEqual(await f.run([...args, ...hold]), denied);
  assert.deepEqual(await f.run([...args, ...wait]), timedOut);
  const progress = f.start([...args, ...hold, "--wait"]);
  assert.deepEqual(await interruptAfter(progress, /^waiting: db:fixture \(held by Holder\)\n$/), {
    code: null, signal: "SIGINT", stdout: "", stderr: "waiting: db:fixture (held by Holder)\n",
  });
  assert.deepEqual(JSON.parse(readFileSync(state, "utf8")).holds, { "block:holder": ["db:fixture"] },
    "neither denial nor interruption acquired the hold");
});

test("shell baseline reports a cooperative wait interruption as exit 130", async t => {
  const f = shellHome(t);
  seed(f);
  const pending = f.start(["-e", "Fixture", "wait", "Worker", "--until", "done", "--timeout", "60"]);
  assert.deepEqual(await interruptAfter(pending, join(f.home, "direct-observed")), failed("Cancelled.\n", 130));
});

test("shell baseline preserves supported hosted wait and explicit-file direct scope", { timeout: 30_000 }, async t => {
  const f = shellHome(t);
  const { external } = seed(f);
  const trace = join(f.home, "host.jsonl");
  const owner = f.start(["serve", "--daemon"], { env: { REX_EFFORT_TRACE_FILE: trace }, timeoutMs: 28_000 });
  await observed(() => existsSync(join(f.home, "host-observed")), "the real owner to list sessions over its Rex FIFO");
  assert.deepEqual(await f.run(["-e", "Fixture", ...wait]), timedOut);
  assert.deepEqual(await f.run(["-e", external, ...wait]), timedOut);
  owner.child.kill("SIGTERM");
  assert.deepEqual(await owner.done, ok());
  const spans = readFileSync(trace, "utf8").trim().split("\n").map(line => JSON.parse(line));
  assert.equal(spans.filter(span => span.name === "effort.host.signal.wait").length, 1,
    "the canonical effort used the real owner and the explicitly selected config did not");
});

test("doctor for a name with no effort file says there is no such effort, never 'fix session in undefined' (EFT-303)", async t => {
  const f = shellHome(t);
  const doctor = await f.run(["-e", "NoSuch", "doctor"]);
  assert.doesNotMatch(doctor.stdout, /undefined/);
  assert.ok(doctor.stdout.includes("no effort or Rex session named 'NoSuch': rex-effort new \"NoSuch\" starts one\n"), doctor.stdout);
});

test("config set refuses an unknown key, a wrong type and a range, writes nothing, and settings and doctor flag a stored one (EFT-301)", async t => {
  const f = shellHome(t);
  const path = join(f.config, "efforts", "Ghost.json");
  const saved = '{"session":"Ghost"}';
  writeFileSync(path, saved);
  const set = (...argv: string[]) => f.run(["-e", "Ghost", "config", "set", ...argv]);
  for (const [argv, message] of [
    [["nudge_after", "-5"], "nudge_after: expected a whole number from 1 to 604800 (got -5)"],
    [["nudge_after", '"abc"'], 'nudge_after: expected a whole number from 1 to 604800 (got "abc")'],
    [["nudge_after", "1e20"], "nudge_after: expected a whole number from 1 to 604800 (got 100000000000000000000)"],
    [["nudges", '"lots"'], "no setting named nudges; did you mean burst.nudges, nudge_max or nudge_after?"],
    [["session", '"nope"'], "session is managed by Effort: the Rex session is the effort's identity: start a new effort with rex-effort new"],
  ] as const) assert.deepEqual(await set(...argv), failed(message + "\n"), argv.join(" "));
  assert.equal(readFileSync(path, "utf8"), saved, "nothing was written");
  assert.equal((await set("nudge_after", "90")).code, 0);
  assert.equal(JSON.parse(readFileSync(path, "utf8")).nudge_after, 90);

  // Values written by hand (or by an older version) are reported, not hidden.
  writeFileSync(path, JSON.stringify({ session: "Ghost", nudge_after: "abc", nudges: "lots", burst: { profiles: { ui: { shared: "yes" } } } }));
  const settings = await f.run(["-e", "Ghost", "settings"]);
  assert.match(settings.stdout, /nudge_after\s+effort\s+abc\n\s+!! expected a whole number from 1 to 604800/);
  assert.match(settings.stdout, /nudges\s+effort\s+lots\n\s+!! not a setting; did you mean burst.nudges, nudge_max or nudge_after\?/);
  assert.match(settings.stdout, /burst.profiles.ui.shared\s+effort\s+yes\n\s+!! expected true or false/);
  assert.match(settings.stdout, /settings, 3 with a problem/);
  const doctor = await f.run(["-e", "Ghost", "doctor"]);
  for (const line of ["setting nudge_after: expected a whole number from 1 to 604800", "setting burst.profiles.ui.shared: expected true or false"])
    assert.ok(doctor.stdout.includes(line), doctor.stdout);
  // A stray key can be removed; a key the engine owns cannot.
  assert.equal((await f.run(["-e", "Ghost", "config", "unset", "nudges"])).code, 0);
  assert.equal(Object.hasOwn(JSON.parse(readFileSync(path, "utf8")), "nudges"), false);
  assert.match((await f.run(["-e", "Ghost", "config", "unset", "session"])).stderr, /managed by Effort/);
});
