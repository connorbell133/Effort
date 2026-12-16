import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

// One effort's state file left half-written (as a crash or a test can leave it) must stay that effort's problem (EFT-314,
// EFT-313): it is named with a way to repair it, and nothing that reads every effort fails for the others.
const scratch = mkdtempSync(join(tmpdir(), "effort-damaged-"));
process.env.REX_EFFORT_HOME = join(scratch, "config");
process.env.REX_EFFORT_STATE = join(scratch, "state");
const core = await import("./core.ts");
const { DamagedStateError, loadConfig, loadState, repairState, updateState, initConfig, previousState } = core;
const { doctor, summary } = await import("./model.ts");
const { resolveDesktopTranscript } = await import("./desktopTranscript.ts");
test.after(() => rmSync(scratch, { recursive: true, force: true }));

const truncated = '{"spawned":{"block:x":{"name":"q';
function effort(name: string, state?: string) {
  const configs = join(scratch, "config", "efforts");
  mkdirSync(configs, { recursive: true });
  writeFileSync(join(configs, name + ".json"), JSON.stringify({ session: name + " session" }));
  const cfg = loadConfig(name);
  if (state !== undefined) {
    mkdirSync(join(scratch, "state", name), { recursive: true });
    writeFileSync(cfg.state, state);
  }
  return cfg;
}

test("a damaged state file is named, with its effort and the command that repairs it", () => {
  const cfg = effort("named", truncated);
  assert.throws(() => loadState(cfg), (e: unknown) => {
    assert.ok(e instanceof DamagedStateError);
    assert.equal(e.effort, "named");
    assert.equal(e.path, cfg.state);
    assert.match(e.message, /^effort named: its state file .*named\/state\.json is damaged \(Unterminated string/);
    assert.match(e.message, /rex-effort -e named doctor --repair$/);
    return true;
  });
  writeFileSync(cfg.state, "[1]");
  assert.throws(() => loadState(cfg), /state file .* is damaged \(it holds a list, not an object\)/);
});

test("repair restores the last good state and keeps the damaged file beside it", () => {
  const cfg = effort("restore", "{}");
  updateState(cfg, st => { st.spawned["block:a"] = { name: "first" }; });
  updateState(cfg, st => { st.spawned["block:b"] = { name: "second" }; });
  // The copy kept is the state before the last write.
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(previousState(cfg), "utf8")).spawned), ["block:a"]);
  writeFileSync(cfg.state, truncated);
  const said = repairState(cfg);
  assert.match(said!, /restored .*restore\/state\.json from the last good copy; the damaged file is now .*state\.json\.damaged-/);
  assert.deepEqual(Object.keys(loadState(cfg).spawned), ["block:a"]);
  const aside = readdirSync(join(scratch, "state", "restore")).filter(f => f.startsWith("state.json.damaged-"));
  assert.equal(aside.length, 1);
  assert.equal(readFileSync(join(scratch, "state", "restore", aside[0]!), "utf8"), truncated);
  assert.equal(repairState(cfg), null, "a readable state is left alone");
});

test("repair with no good copy starts empty and says what that loses", () => {
  const cfg = effort("fresh", truncated);
  assert.match(repairState(cfg)!, /no good copy .* starts empty \(this effort forgets its bursts, holds and chats\)/);
  assert.deepEqual(loadState(cfg).spawned, {});
});

test("state writes leave no temporary files, and a new effort config is created whole or not at all", () => {
  const cfg = effort("tidy", "{}");
  updateState(cfg, st => { st.notes.push("x"); });
  assert.deepEqual(readdirSync(join(scratch, "state", "tidy")).filter(f => f.startsWith(".")), []);
  const path = initConfig("Tidy label", "tidy-new");
  assert.equal(JSON.parse(readFileSync(path, "utf8")).session, "Tidy label");
  assert.throws(() => initConfig("Other", "tidy-new"), (e: NodeJS.ErrnoException) => e.code === "EEXIST");
  assert.equal(JSON.parse(readFileSync(path, "utf8")).session, "Tidy label");
  assert.deepEqual(readdirSync(join(scratch, "config", "efforts")).filter(f => f.startsWith(".")), []);
});

test("the portfolio row of a damaged effort carries the problem instead of failing", () => {
  const cfg = effort("row", truncated);
  const row = summary(cfg, false);
  assert.equal(row.name, "row");
  assert.match(row.problems[0], /effort row: its state file .* is damaged/);
});

test("doctor names the damaged effort, from that effort and from any other", () => {
  const broken = effort("doc-broken", truncated);
  const other = effort("doc-other", "{}");
  const live = [broken, other].map((cfg, n) => ({ session_id: "session:doc-" + n, label: cfg.session }));
  assert.match(doctor(broken, live, [])[0]!, /effort doc-broken: its state file .* is damaged .* doctor --repair/);
  assert.ok(doctor(other, live, []).some(line => /effort doc-broken: its state file .* is damaged/.test(line)));
  // With no blocks given, doctor reads the live session's blocks, which needs state: the damage is reported before that
  // read, so no Rex is needed to see it.
  assert.match(doctor(broken, live)[0]!, /effort doc-broken: its state file .* is damaged/);
});

test("an effort's session is still found while another effort's config is damaged", () => {
  effort("label-ok", "{}");
  const configs = join(scratch, "config", "efforts");
  writeFileSync(join(configs, "label-bad.json"), '{"session": "Lab');
  assert.equal(loadConfig("label-ok session").name, "label-ok");
  // When nothing readable matches, the damaged config might be the one: say so, naming it.
  assert.throws(() => loadConfig("nobody"), /cannot tell whether an effort runs in nobody: the effort config .*label-bad\.json is damaged/);
  rmSync(join(configs, "label-bad.json"));
});

test("a block's transcript is found while another effort's state file is damaged", async () => {
  for (const name of readdirSync(join(scratch, "config", "efforts"))) rmSync(join(scratch, "config", "efforts", name));
  const transcript = join(scratch, "chat.jsonl");
  writeFileSync(transcript, "");
  effort("chat-broken", truncated);
  effort("chat-good", JSON.stringify({ transcripts: { "block:plain": { kind: "claude", transcript_path: transcript, session_id: "s" } } }));
  assert.deepEqual(await resolveDesktopTranscript("block:plain"), { effort: "chat-good" });
  assert.equal(await resolveDesktopTranscript("block:unknown"), null);
  assert.ok(existsSync(join(scratch, "state", "chat-broken", "state.json")), "a reader never touches the damaged file");
});
